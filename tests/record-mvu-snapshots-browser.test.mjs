import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(html.slice(start + 10));
    return html.slice(start, start + 10 + end.index);
}
const functions = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines',
    'getMvuRuntimeState', 'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name) + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-mvu', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const initial = { stat_data: { score: 1, nested: { x: 2 }, arr: [1, 2] }, display_data: {}, schema: {}, initialized_lorebooks: {}, custom: 'preserved' };
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        const patch = ops => '<JSONPatch>' + JSON.stringify(ops) + '</JSONPatch>';
        function conversation() { return { id: 'chat', mvu: { version: 1, initial: structuredClone(initial), current: { stat_data: { score: 999 } } }, messages: [
            { id: 'a', role: 'assistant', content: delta(2) }, { id: 'u', role: 'user', content: delta(50) },
            { id: 'b', role: 'assistant', content: "<UpdateVariable>_.set('nested.x', 2, 8);</UpdateVariable>" },
            { id: 'c', role: 'assistant', content: patch([{ op: 'add', path: '/arr/-', value: 3 }, { op: 'test', path: '/score', value: 3 }]) }
        ] }; }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } },
            { op: 'set', path: ['conversationOrder'], value: ['chat'] }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function open() { const view = await app.acquireConversationView();
            const row = (await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 1 })).items[0]; return { view, row }; }
        const scenarios = [];
        function add(name, edit = () => {}) { const conv = conversation(); edit(conv); scenarios.push({ name, conv }); }
        add('patch-and-set');
        add('initvar', c => c.messages[0].content = '<initvar>{"stat_data":{"score":7},"schema":{"score":"number"}}</initvar>' + delta(2));
        add('selected-swipe', c => Object.assign(c.messages[0], { swipes: [delta(10), delta(20)], swipe_id: '1' }));
        for (const invalid of [-1, 99, 'bad', 0.5, null]) add('swipe-' + invalid, c => Object.assign(c.messages[0], { swipes: [delta(10)], swipe_id: invalid }));
        add('empty-swipes', c => c.messages[0].swipes = []);
        add('non-array-swipes', c => c.messages[0].swipes = { zero: delta(100) });
        add('manual-user', c => c.messages[1].mvuManualData = { stat_data: { score: 30 } });
        add('manual-tagged-match', c => Object.assign(c.messages[0], { swipes: [delta(10), delta(20)], swipe_id: 1, mvuManualSwipeId: 1, mvuManualData: { stat_data: { score: 40 } } }));
        add('manual-other-swipe', c => Object.assign(c.messages[0], { swipes: [delta(10), delta(20)], swipe_id: 1, mvuManualSwipeId: 0, mvuManualData: { stat_data: { score: 40 } } }));
        add('manual-legacy-owner', c => Object.assign(c.messages[0], { swipes: [delta(10)], mvuManualSwipeId: '0', mvuManualData: { stat_data: { score: 40 } } }));
        add('false-manual', c => c.messages[0].mvuManualData = false);
        add('nonobject-manual', c => c.messages[0].mvuManualData = 'legacy');
        add('system-manual', c => c.messages[1] = { role: 'system', content: delta(100), mvuManualData: { stat_data: { score: 12 } } });
        add('bad-patch', c => c.messages[0].content = patch([{ op: 'remove', path: '/missing' }, { op: 'delta', path: '/score', value: 2 }]));
        add('unicode', c => c.messages[0].content = '<initvar>' + JSON.stringify({ text: 'a'.repeat(4095) + '😀\ud800\n' }) + '</initvar>');
        add('checkpoint-boundary', c => c.messages = Array.from({ length: 205 }, (_, i) => ({ id: 'm' + i, role: 'assistant', content: delta(1) })));
        let comparisons = 0;
        for (const { name, conv } of scenarios) {
            await install(conv); const { view, row } = await open();
            const indices = conv.messages.length > 200 ? [0, 99, 100, 199, 204] : conv.messages.map((_, i) => i);
            const expected = indices.map(index => ({ index, data: calculateMvuSnapshotAt(conv, index) }));
            const actual = await prepareRecordMvuSnapshots(view, row, indices.toReversed().concat(indices[0]));
            check(JSON.stringify(actual.states) === JSON.stringify(expected), 'Legacy MVU mismatch: ' + name + JSON.stringify({ actual, expected }));
            check(actual.scanned === conv.messages.length, 'Wrong replay bound');
            check(actual.revision === view.revision && actual.conversationKey === 'chat', 'Missing snapshot identity');
            check(actual.states[0].data !== actual.states.at(-1).data, 'Selected states share mutable data');
            check(actual.outputBytes === new TextEncoder().encode(JSON.stringify(expected.map(s => s.data)).slice(1, -1)).length - (expected.length - 1), 'Output accounting');
            await view.release(); comparisons += expected.length;
        }
        await install(conversation()); const { view, row } = await open();
        const options = { indices: [0], normalizeData: normalizeMvuData, applyContent: applyMvuContent };
        const captured = view.readMvuSnapshots(row, options); options.indices.push(3); options.normalizeData = () => { throw Error('mutated'); };
        check((await captured).scanned === 1, 'Request changed during await');
        row.metadata.data.role = 'user';
        const baseline = await prepareRecordMvuSnapshots(view, row, [0, 3]);
        const exact = await prepareRecordMvuSnapshots(view, row, [0, 3], { maxReadBytes: baseline.bytesRead, maxOutputBytes: baseline.outputBytes });
        check(JSON.stringify(exact.states) === JSON.stringify(baseline.states), 'Exact budgets rejected');
        await rejects(() => prepareRecordMvuSnapshots(view, row, [0, 3], { maxReadBytes: baseline.bytesRead - 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordMvuSnapshots(view, row, [0, 3], { maxOutputBytes: baseline.outputBytes - 1 }), 'RECORD_READ_BUDGET');
        for (const opts of [{ maxScan: 3 }, { maxFieldBytes: 2 }, { maxStateBytes: 10 }]) await rejects(() => prepareRecordMvuSnapshots(view, row, [3], opts), 'RECORD_READ_BUDGET');
        for (const opts of [{ maxScan: 0 }, { maxReadBytes: Infinity }, { maxStateBytes: -1 }]) await rejects(() => prepareRecordMvuSnapshots(view, row, [0], opts), 'RangeError');
        await rejects(() => prepareRecordMvuSnapshots(view, row, [4]), 'RangeError');
        await rejects(() => prepareRecordMvuSnapshots(view, row, [0.5]), 'TypeError');
        await rejects(() => prepareRecordMvuSnapshots(view, row, Array(201).fill(0)), 'TypeError');
        await rejects(() => view.readMvuSnapshots(row, { indices: [0] }), 'TypeError');
        await rejects(() => view.readMvuSnapshots(row, { indices: [0], normalizeData: async () => initial, applyContent: applyMvuContent }), 'TypeError');
        await rejects(() => view.readMvuSnapshots(row, { indices: [0], normalizeData: normalizeMvuData, applyContent: async () => ({ data: initial }) }), 'TypeError');
        check((await prepareRecordMvuSnapshots(view, row, [])).scanned === 0, 'Empty request replayed');
        const abort = new AbortController(); abort.abort(); await rejects(() => prepareRecordMvuSnapshots(view, row, [0], { signal: abort.signal }), 'AbortError');
        const during = new AbortController(); await rejects(() => view.readMvuSnapshots(row, { indices: [0], signal: during.signal, normalizeData: normalizeMvuData,
            applyContent: (data, text) => { during.abort(); return applyMvuContent(data, text); } }), 'AbortError');
        const pending = prepareRecordMvuSnapshots(view, row, [0]); await rejects(() => view.release(), 'RECORD_BUSY'); await pending;
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 0, 'content'], value: delta(100) }], { expectedRevision: app.status().revision }); await app.flush();
        const fresh = await open();
        check((await prepareRecordMvuSnapshots(view, row, [0])).states[0].data.stat_data.score === 3, 'Old snapshot drifted');
        check((await prepareRecordMvuSnapshots(fresh.view, fresh.row, [0])).states[0].data.stat_data.score === 101, 'New snapshot stale');
        await rejects(() => prepareRecordMvuSnapshots(fresh.view, row, [0]), 'RECORD_FOREIGN_HANDLE');
        await fresh.view.release(); await view.release(); await rejects(() => prepareRecordMvuSnapshots(view, row, [0]), 'RECORD_CLOSED');
        for (const mvu of [undefined, null, { version: 2, initial: {}, current: {} }, { version: 1, initial: {}, current: null }]) {
            const conv = conversation(); if (mvu === undefined) delete conv.mvu; else conv.mvu = mvu;
            await install(conv); const opened = await open();
            await rejects(() => prepareRecordMvuSnapshots(opened.view, opened.row, [0]), 'RECORD_NORMALIZATION_REQUIRED'); await opened.view.release();
        }
        // Even a later small manual override must not hide an oversized
        // intermediate state produced by the actual interpreter.
        const expanding = conversation();
        expanding.messages[0].content = '<initvar>' + JSON.stringify({ giant: 'x'.repeat(3000) }) + '</initvar>';
        expanding.messages[0].mvuManualData = { stat_data: { score: 5 } };
        await install(expanding); const expansionView = await open();
        await rejects(() => prepareRecordMvuSnapshots(expansionView.view, expansionView.row, [0], { maxStateBytes: 1000 }), 'RECORD_READ_BUDGET');
        await expansionView.view.release();
        const independent = conversation(); independent.messages[1].mvuManualData = { stat_data: { score: 5 } };
        await install(independent); const independenceView = await open();
        window.state = new Proxy({}, { get() { throw Error('Implicit legacy state'); } });
        for (const name of ['ensureMvuConversation', 'initializeMvuConversation', 'persistState', 'emitMvuUpdateEvents']) {
            window[name] = () => { throw Error('Implicit MVU initialization/write: ' + name); };
        }
        const immutable = await prepareRecordMvuSnapshots(independenceView.view, independenceView.row, [0, 1]);
        immutable.states[0].data.stat_data.score = 999;
        check(immutable.states[1].data.stat_data.score === 5, 'Mutation leaked between selected states');
        check((await prepareRecordMvuSnapshots(independenceView.view, independenceView.row, [0])).states[0].data.stat_data.score === 3, 'Returned mutation leaked into records');
        await independenceView.view.release();
        const giant = 'unrequested'.repeat(60000), large = conversation();
        large.character = { description: giant }; large.mvu.current = { stat_data: { giant } };
        large.messages = [
            { id: 'u', role: 'user', content: giant, cot: giant, attachments: [{ data: giant }] },
            { id: 'a', role: 'assistant', content: giant, swipes: [giant, delta(2)], swipe_id: 1,
                mvuManualData: { stat_data: { giant } }, mvuManualSwipeId: 0, responseVersions: [{ content: giant }] },
            { id: 'late', role: 'assistant', content: giant }
        ];
        await install(large);
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await request(indexedDB.open('record-mvu'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const bigIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && bigIds.has(key[0])) { largeReads++; throw Error('Unrequested MVU payload'); } return get.call(this, key); };
        try {
            const opened = await open(), replay = await prepareRecordMvuSnapshots(opened.view, opened.row, [0, 1]);
            check(replay.states[1].data.stat_data.score === 3 && replay.scanned === 2, 'Selected swipe replay incorrect');
            await rejects(() => prepareRecordMvuSnapshots(opened.view, opened.row, [2], { maxFieldBytes: 65536 }), 'RECORD_READ_BUDGET');
            await opened.view.release();
        } finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0, 'Unrequested big fields read');
        check(app.status().activeLeases === 0, 'Leaked view');
        await app.close(); return { scenarios: scenarios.length, comparisons, largeReads, historicalState: true };
    });
    console.log('Record MVU snapshots: actual interpreter parity, selected swipes/manual data, budgets, pinned views and selective reads passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

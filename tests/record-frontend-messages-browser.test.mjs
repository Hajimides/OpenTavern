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
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'getMvuDataForMessage', 'ensureMvuConversation',
    'getFrontendRpcContext', 'getFrontendRpcMessages', 'readRecordFrontendRpcMessages'].map(extract).join('\n');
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
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-rpc-messages', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        const initial = { stat_data: { score: 1 }, display_data: {}, schema: {}, initialized_lorebooks: {} };
        function conversation() { return { id: 'chat', character: { name: 'Card' }, mvu: { version: 1, initial: structuredClone(initial), current: { stat_data: { score: 999 } } }, messages: [
            { id: 'system', role: 'system', content: 'hidden', mvuManualData: { stat_data: { score: 5 } } },
            { id: 'a', role: 'assistant', content: delta(2), name: 'Named', createdAt: 123 },
            { id: 'u', messageId: 'legacy-u', role: 'user', content: 'hello' },
            { id: 'b', role: 'assistant', content: delta(3), createdAt: 0 },
            { id: 'c', role: 'assistant', content: delta(4) }
        ] }; }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } },
            { op: 'set', path: ['conversationOrder'], value: ['chat'] }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function open() { const view = await app.acquireConversationView();
            const row = (await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 1 })).items[0]; return { view, row }; }
        const cases = [];
        function add(name, edit = () => {}) { const conv = conversation(); edit(conv); cases.push({ name, conv }); }
        add('base');
        add('duplicate-id', c => c.messages[4].id = 'a');
        add('system-duplicate-id', c => c.messages[4].id = 'system');
        add('messageId-duplicate', c => { delete c.messages[4].id; c.messages[4].messageId = 'legacy-u'; });
        add('string-index-priority', c => c.messages[4].id = '1');
        add('numeric-id-position', c => c.messages[4].id = 2);
        add('numeric-id-fallback-current', c => c.messages[4].id = 99);
        add('fractional-id-fallback-current', c => c.messages[4].id = 1.5);
        add('zero-id-fallback-legacy', c => { c.messages[4].id = 0; c.messages[4].messageId = 'a'; });
        add('boolean-id', c => { c.messages[4].id = true; c.messages[2].messageId = true; });
        add('no-id', c => { c.messages.forEach(m => { delete m.id; delete m.messageId; }); });
        add('legacy-display-fields', c => { c.messages[4].role = ''; c.messages[4].content = 123; c.messages[4].name = false; c.messages[4].createdAt = ''; c.messages[2].content = null; });
        add('selected-swipe-but-original-display-content', c => { c.messages[4].swipes = [delta(100)]; });
        add('nonstring-body', c => { c.messages[2].content = { a: 1 }; c.messages[2].name = { text: 'name' }; });
        add('long-history', c => { c.messages = Array.from({ length: 205 }, (_, i) => ({ id: 'm' + i, role: i % 4 === 0 ? 'system' : 'user', content: String(i) })); });
        const queries = [undefined, null, {}, 1, 2.8, 0, -4, 300, Infinity, -Infinity, { limit: '2' }, { limit: 0 }, { limit: 'bad' },
            { before: 'b', limit: 1 }, { after: 'a' }, { before: 'missing' }, { after: 'missing' }, { before: 'legacy-u' },
            { before: 'system' }, { before: 'a', after: 'b' }, { after: true }, [0, 2], [1, -2], [-3, 1], [3, 1], [0.9, 2.8], [0, 'bad'], [100, 999], [0, null]];
        let comparisons = 0;
        for (const { name, conv } of cases) {
            await install(conv); const { view, row } = await open(); window.state = { conversations: { chat: structuredClone(conv) } };
            // Range coercions need the full matrix once; identity variants need
            // both whole/tail results and before/after/range selections. Avoid
            // repeatedly replaying 205 rows for unrelated coercion variants.
            const caseQueries = name === 'base' ? queries : name === 'long-history'
                ? [undefined, 300, [0, -2], [100, 999], { limit: '2' }]
                : [undefined, 1, { after: 'a' }, { before: 'b' }, [0, 2]];
            for (const query of caseQueries) {
                const expected = getFrontendRpcMessages({ convId: 'chat' }, query);
                const actual = await readRecordFrontendRpcMessages(view, row, query);
                check(JSON.stringify(actual.messages) === JSON.stringify(expected), 'RPC message mismatch: ' + name + ' ' + JSON.stringify(query) + '\n' + JSON.stringify({ expected, actual: actual.messages }));
                check(actual.revision === view.revision && actual.conversationKey === 'chat', 'Snapshot identity lost');
                check(actual.outputBytes === new TextEncoder().encode(JSON.stringify(expected)).length, 'Payload budget accounting'); comparisons++;
            }
            await view.release();
        }
        await install(conversation()); const { view, row } = await open();
        window.state = new Proxy({}, { get() { throw Error('Implicit legacy state'); } });
        for (const name of ['ensureMvuConversation', 'initializeMvuConversation', 'persistState', 'emitMvuUpdateEvents']) window[name] = () => { throw Error('Implicit MVU write'); };
        const baseline = await readRecordFrontendRpcMessages(view, row, {});
        const exact = await readRecordFrontendRpcMessages(view, row, {}, { maxMetadataBytes: baseline.metadataBytes, maxBodyBytes: baseline.bodyBytes, maxOutputBytes: baseline.outputBytes });
        check(JSON.stringify(exact.messages) === JSON.stringify(baseline.messages), 'Exact boundary rejected');
        for (const opts of [{ maxMetadataBytes: baseline.metadataBytes - 1 }, { maxBodyBytes: baseline.bodyBytes - 1 },
            { maxOutputBytes: baseline.outputBytes - 1 }, { maxScan: 4 }, { mvu: { maxScan: 1 } }, { mvu: { maxStateBytes: 5 } }]) {
            await rejects(() => readRecordFrontendRpcMessages(view, row, {}, opts), 'RECORD_READ_BUDGET');
        }
        await rejects(() => readRecordFrontendRpcMessages(view, row, NaN), 'RangeError');
        await rejects(() => readRecordFrontendRpcMessages(view, row, { before: {} }), 'TypeError');
        await rejects(() => readRecordFrontendRpcMessages(view, row, [{}, 2]), 'TypeError');
        await rejects(() => readRecordFrontendRpcMessages(view, row, {}, { maxScan: 0 }), 'RangeError');
        const query = { limit: 1 }, options = { mvu: { maxScan: 100 } };
        const pending = readRecordFrontendRpcMessages(view, row, query, options); query.limit = 200; options.mvu.maxScan = 1;
        await rejects(() => view.release(), 'RECORD_BUSY'); check((await pending).messages.length === 1, 'Caller request mutation leaked');
        const abort = new AbortController(); abort.abort(); await rejects(() => readRecordFrontendRpcMessages(view, row, {}, { signal: abort.signal }), 'AbortError');
        const during = new AbortController(); await rejects(() => view.readFrontendMessages(row, { query: {}, signal: during.signal,
            normalizeData: normalizeMvuData, applyContent: (data, text) => { during.abort(); return applyMvuContent(data, text); } }), 'AbortError');
        row.metadata.data.id = 'tampered';
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 4, 'content'], value: 'changed' }], { expectedRevision: app.status().revision }); await app.flush();
        const fresh = await open();
        check((await readRecordFrontendRpcMessages(view, row, 1)).messages[0].content === delta(4), 'Old snapshot drifted');
        check((await readRecordFrontendRpcMessages(fresh.view, fresh.row, 1)).messages[0].content === 'changed', 'Fresh snapshot stale');
        await rejects(() => readRecordFrontendRpcMessages(fresh.view, row, 1), 'RECORD_FOREIGN_HANDLE');
        await fresh.view.release(); await view.release(); await rejects(() => readRecordFrontendRpcMessages(view, row, 1), 'RECORD_CLOSED');
        const duplicate = conversation(); duplicate.messages[4].id = 'a'; await install(duplicate); const dupView = await open();
        const dup = await readRecordFrontendRpcMessages(dupView.view, dupView.row, {});
        dup.messages[0].data.stat_data.score = 1234;
        check(dup.messages[3].data.stat_data.score === 7, 'Repeated MVU refs share objects'); await dupView.view.release();
        const fallback = conversation(); fallback.messages[4].id = 99; await install(fallback); const fallbackView = await open();
        const current = await readRecordFrontendRpcMessages(fallbackView.view, fallbackView.row, 1);
        check(current.messages[0].data.stat_data.score === 999 && current.mvuScanned === 0, 'Current fallback unnecessarily replayed');
        await rejects(() => readRecordFrontendRpcMessages(fallbackView.view, fallbackView.row, 1, { mvu: { maxOutputBytes: 1 } }), 'RECORD_READ_BUDGET'); await fallbackView.view.release();
        const noMvu = conversation(); delete noMvu.mvu; await install(noMvu); const noMvuView = await open();
        await rejects(() => readRecordFrontendRpcMessages(noMvuView.view, noMvuView.row, 1), 'RECORD_NORMALIZATION_REQUIRED');
        check((await readRecordFrontendRpcMessages(noMvuView.view, noMvuView.row, [100, 100])).messages.length === 0, 'Empty range initialized MVU'); await noMvuView.view.release();
        const giant = 'unrequested'.repeat(60000), large = conversation();
        large.mvu.current = { stat_data: { giant } }; large.character.description = giant;
        large.messages[0].content = giant; large.messages[2].content = giant;
        large.messages[1].cot = giant; large.messages[1].attachments = [{ data: giant }]; large.messages[1].responseVersions = [{ content: giant }];
        large.messages[4].content = giant;
        await install(large);
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await request(indexedDB.open('record-rpc-messages'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const bigIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && bigIds.has(key[0])) { largeReads++; throw Error('Unrequested RPC payload'); } return get.call(this, key); };
        try {
            const opened = await open(), result = await readRecordFrontendRpcMessages(opened.view, opened.row, [0, 0]);
            check(result.messages[0].id === 'a' && result.messages[0].data.stat_data.score === 7, 'Early range incorrect');
            await rejects(() => readRecordFrontendRpcMessages(opened.view, opened.row, [1, 1], { maxBodyBytes: 65536 }), 'RECORD_READ_BUDGET');
            await opened.view.release();
        } finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0, 'Unrequested large payload read'); check(app.status().activeLeases === 0, 'Leaked view');
        await app.close(); return { cases: cases.length, queries: queries.length, comparisons, largeReads };
    });
    console.log('Record frontend messages: actual RPC parity, historical/current MVU identity, budgets, pinned views and selective reads passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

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
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'ensureMvuConversation', 'replaceMvuDataForMessage', 'rebuildMvuSnapshots', 'invalidateMvuRuntime', 'emitMvuUpdateEvents'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-mvu-replace', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        const seed = { stat_data: { score: 7 }, display_data: { label: 'manual' }, custom: { kept: true } };
        function conversation() { return { id: 'chat', mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 999 } } }, messages: [
            { id: 'a', role: 'assistant', content: delta(1) }, { id: 'u', role: 'user', content: delta(100) },
            { id: 'b', role: 'assistant', content: delta(2) }, { id: 'c', role: 'assistant', content: delta(3) }
        ] }; }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function persisted() { const lease = await app.acquireRead(); try { return (await lease.snapshot.readFields(lease.snapshot.root, ['conversations'], { maxBytes: 8 * 1024 * 1024 })).data.conversations.chat; } finally { await lease.release(); } }
        const options = index => ({ conversationKey: 'chat', messageIndex: index, value: seed, normalizeData: normalizeMvuData, applyContent: applyMvuContent, expectedRevision: app.status().revision });
        const scenarios = [];
        function add(name, edit = () => {}, index = 0) { const conv = conversation(); edit(conv); scenarios.push({ name, conv, index }); }
        add('first'); add('middle', () => {}, 2); add('last', () => {}, 3);
        add('target-swipe', c => Object.assign(c.messages[0], { swipes: [delta(20), delta(30)], swipe_id: '1', mvuManualSwipeId: 0 }));
        add('target-invalid-swipe', c => Object.assign(c.messages[0], { swipes: [delta(20)], swipe_id: 'bad' }));
        add('clear-old-owner', c => c.messages[0].mvuManualSwipeId = 12);
        add('later-user-manual', c => c.messages[1].mvuManualData = { stat_data: { score: 50 } });
        add('later-system-manual', c => Object.assign(c.messages[1], { role: 'system', mvuManualData: { stat_data: { score: 60 } } }));
        add('later-selected-swipe', c => Object.assign(c.messages[2], { swipes: [delta(20), delta(30)], swipe_id: 1 }));
        add('later-inactive-manual', c => Object.assign(c.messages[2], { swipes: [delta(20), delta(30)], swipe_id: 1, mvuManualSwipeId: 0, mvuManualData: { stat_data: { score: 80 } } }));
        add('later-legacy-manual', c => Object.assign(c.messages[2], { swipes: [delta(20)], mvuManualSwipeId: '0', mvuManualData: { stat_data: { score: 80 } } }));
        add('no-id', c => delete c.messages[0].id);
        add('checkpoint', c => c.messages.push(...Array.from({ length: 210 }, (_, i) => ({ id: 'tail' + i, role: 'assistant', content: delta(1) }))));
        let events = []; window.emitTavernEvent = (name, detail) => events.push({ name, detail }); window.persistState = () => {};
        for (const { name, conv, index } of scenarios) {
            const expected = structuredClone(conv); events = [];
            check(replaceMvuDataForMessage(expected, index, seed), 'Legacy replacement rejected fixture');
            const expectedEvents = structuredClone(events); events = [];
            await install(conv); const change = await app.enqueueMvuReplace(options(index));
            check(change.changed && events.length === 0, 'Planner emitted events before commit'); await app.flush();
            const actual = await persisted();
            check(JSON.stringify(actual.messages) === JSON.stringify(expected.messages), 'Manual checkpoint mismatch: ' + name);
            check(JSON.stringify(actual.mvu) === JSON.stringify(expected.mvu), 'Suffix replay mismatch: ' + name);
            const effect = change.effects.mvuUpdate;
            emitMvuUpdateEvents(effect.commands, effect.variables, { messageId: effect.messageId, manual: effect.manual });
            check(JSON.stringify(events) === JSON.stringify(expectedEvents), 'Effect payload mismatch: ' + name);
        }
        await install(conversation());
        const mutable = structuredClone(seed), request = options(0); request.value = mutable;
        const captured = app.enqueueMvuReplace(request); mutable.stat_data.score = 1000; request.messageIndex = 3;
        const capturedChange = await captured; capturedChange.effects.mvuUpdate.variables.stat_data.score = 2000;
        await app.flush(); check((await persisted()).mvu.current.stat_data.score === 12, 'Request or effect mutated pending operations');
        const before = app.status().revision;
        await rejects(() => app.enqueueMvuReplace({ ...options(1) }), 'TypeError');
        await rejects(() => app.enqueueMvuReplace({ ...options(0), value: { value: 'x'.repeat(1024 * 1024) } }), 'RECORD_READ_BUDGET');
        await rejects(() => app.enqueueMvuReplace({ ...options(0), replay: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        const cycle = {}; cycle.self = cycle;
        await rejects(() => app.enqueueMvuReplace({ ...options(0), value: cycle }), 'TypeError');
        const getter = {}; Object.defineProperty(getter, 'x', { enumerable: true, get() { throw Error('getter executed'); } });
        await rejects(() => app.enqueueMvuReplace({ ...options(0), value: getter }), 'TypeError');
        const abort = new AbortController(); abort.abort();
        await rejects(() => app.enqueueMvuReplace({ ...options(0), signal: abort.signal }), 'AbortError');
        check(app.status().revision.revision === before.revision, 'Rejected plan changed session');
        const oldOptions = options(0);
        app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision });
        await rejects(() => app.enqueueMvuReplace(oldOptions), 'RECORD_STALE_VIEW'); await app.flush();
        const pinned = await app.acquireRead();
        const faultDb = await idb(indexedDB.open('record-mvu-replace'));
        const oldHead = await idb(faultDb.transaction('control').objectStore('control').get('active'));
        await app.enqueueMvuReplace({ ...options(3), value: { stat_data: { score: 45 } } });
        const addChunk = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return addChunk.apply(this, args); };
        try { await rejects(() => app.flush(), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.add = addChunk; }
        const failedHead = await idb(faultDb.transaction('control').objectStore('control').get('active'));
        check(JSON.stringify(oldHead) === JSON.stringify(failedHead) && app.status().pendingBatches === 1, 'Failed save published partial MVU or lost pending change');
        await app.flush(); check((await persisted()).mvu.current.stat_data.score === 45 && app.status().pendingBatches === 0, 'Save retry did not commit replacement');
        check((await pinned.snapshot.readFields(pinned.snapshot.root, ['conversations'], { maxBytes: 65536 })).data.conversations.chat.mvu.current.stat_data.score === 12, 'Pinned reader observed new replacement');
        await pinned.release(); faultDb.close();
        const missing = conversation(); delete missing.mvu; await install(missing);
        await rejects(() => app.enqueueMvuReplace(options(0)), 'RECORD_NORMALIZATION_REQUIRED');
        // A complete replacement makes earlier bodies and the old current/manual data irrelevant.
        const large = conversation(); large.messages[0].content = 'e'.repeat(700000);
        large.messages[2].content = 't'.repeat(700000); large.messages[2].mvuManualData = { large: 'm'.repeat(700000) };
        large.messages[2].attachments = [{ type: 'image', dataUrl: 'a'.repeat(700000) }];
        large.mvu.current = { large: 'c'.repeat(700000) }; await install(large);
        const raw = await idb(indexedDB.open('record-mvu-replace'));
        const payloads = await idb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) { largeReads++; throw Error('Unneeded old MVU payload read'); } return get.call(this, key); };
        try { await app.enqueueMvuReplace(options(2)); await app.flush(); }
        finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0 && (await persisted()).mvu.current.stat_data.score === 10, 'Large-history replacement failed');
        // Release failure must remain retryable without accepting a partial write.
        const remove = IDBObjectStore.prototype.delete, revision = app.status().revision;
        IDBObjectStore.prototype.delete = function(...args) { if (this.name === 'readers') throw new DOMException('release fault', 'QuotaExceededError'); return remove.apply(this, args); };
        try { await rejects(() => app.enqueueMvuReplace(options(3)), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.delete = remove; }
        check(app.status().revision.revision === revision.revision && app.status().pendingLeaseReleases === 1, 'Release failure accepted a write or lost lease');
        await app.retryCleanup(); check(app.status().activeLeases === 0, 'Cleanup retry leaked lease');
        await app.close();
        const reopened = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-mvu-replace' });
        const lease = await reopened.acquireRead();
        const root = await lease.snapshot.field(lease.snapshot.root, 'conversations'), chat = await lease.snapshot.field(root, 'chat'), mvu = await lease.snapshot.field(chat, 'mvu');
        check((await lease.snapshot.readFields(mvu, ['current'], { maxBytes: 4096 })).data.current.stat_data.score === 10, 'Replacement not durable after reopen');
        await lease.release(); await reopened.close();
        return { cases: scenarios.length, largeReads, durable: true, effects: true };
    });
    console.log('Record MVU replacement: actual legacy parity, suffix replay, bounded capture, atomic planning, release failure and reopen passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

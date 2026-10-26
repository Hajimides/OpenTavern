import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; } check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const big = 'M'.repeat(400000);
        const conv = (id, extra) => ({ id, title: 'Title ' + id, created: 1, updated: 2, character: { name: 'Alpha', avatar: 'data:small' }, authorsNote: { text: 'n' },
            messages: [{ id: id + '-1', role: 'user', content: big }, { id: id + '-2', role: 'assistant', content: big }], summaries: [{ id: 's', text: big }],
            mvu: { version: 1, initial: { big }, current: { big } }, stLocalVars: { a: big }, _wiTimedEffects: { x: { big } },
            _pendingResponseRegeneration: { messages: [{ content: big }] }, _wiCache: { key: big }, ...extra });
        const data = { stateSchemaVersion: 2, messageHistoryVersion: 1, activeConvId: 'a', conversationOrder: ['a', 'b'], worldBookOrder: ['w'], charactersMigrated: true,
            settings: { lang: 'en', userName: 'Reader' }, characters: { alpha: { name: 'Alpha' } }, worldBooks: { w: { name: 'W', entries: {} } },
            conversations: { a: conv('a'), b: conv('b', { group: { name: 'G', members: [] } }) } };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-startup-state', confirmedEmpty: true, createInitialSnapshot: () => empty });
        app.enqueue(Object.entries(data).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush();
        const raw = await request(indexedDB.open('record-startup-state'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys()); raw.close();
        const largeIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)); let largeReads = 0;
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && largeIds.has(key[0])) largeReads++; return get.call(this, key); };
        let session;
        try { session = await OpenTavernRecords.openRecordStateSession(app); } finally { IDBObjectStore.prototype.get = get; }
        check(largeReads === 0 && largeIds.size > 0, 'Startup read planner-owned bulk data: ' + largeReads);
        const expected = structuredClone(data);
        for (const item of Object.values(expected.conversations)) for (const field of session.plannerFields) delete item[field];
        const sorted = value => JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])));
        check(sorted(session.state) === sorted(expected), 'Startup state mismatch\n' + sorted(session.state).slice(0, 1500) + '\n' + sorted(expected).slice(0, 1500));
        const state = session.state;
        check(session.sync.plan(state).operations.length === 0, 'Unchanged startup state produced writes');
        state.conversations.a.title = 'Edited'; state.settings.userName = 'Writer'; state.activeConvId = 'b';
        const plan = session.sync.plan(state);
        check(plan.operations.length === 3 && plan.operations.every(op => op.op === 'set'), 'Edit plan ' + JSON.stringify(plan.operations.map(op => op.path)));
        app.enqueue(plan.operations, { expectedRevision: app.status().revision }); await app.flush(); plan.commit();
        const lease = await app.acquireRead(), snap = lease.snapshot;
        const a = await snap.field(await snap.field(snap.root, 'conversations'), 'a');
        const stored = (await snap.readFields(a, ['title', 'messages', 'mvu'], { maxBytes: 16 * 1024 * 1024 })).data; await lease.release();
        check(stored.title === 'Edited' && stored.messages.length === 2 && stored.messages[1].content === big && stored.mvu.current.big === big, 'Shell save lost planner data');
        await rejects(() => OpenTavernRecords.openRecordStateSession(app, { maxBytes: 64 }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => OpenTavernRecords.openRecordStateSession(app, { signal: cancelled.signal }), 'AbortError');
        check(app.status().activeLeases === 0, 'Startup leaked leases'); await app.close();
        return { largeIds: largeIds.size, largeReads, bytesRead: session.bytesRead };
    });
    console.log('record startup state:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

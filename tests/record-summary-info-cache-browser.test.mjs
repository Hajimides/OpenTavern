/** The summary overview reuses per-message text results by message record identity, so each chat open's autoSummarize check does not read the whole history again, also after unrelated commits; a changed message or another conversation is read. */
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
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-summary-cache', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const history = id => Array.from({ length: 16 }, (_, i) => ({ id: id + i, role: i % 2 ? 'assistant' : 'user', content: (i === 1 ? 'long '.repeat(150000) : 'turn ') + id + i }));
        app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: { id: 'chat', messages: history('c') }, other: { id: 'other', messages: history('o') } } }],
            { expectedRevision: app.status().revision }); await app.flush();
        const raw = await idb(indexedDB.open('record-summary-cache'));
        const payloads = await idb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        async function findLarge() {
            const tx = raw.transaction('payloads'), store = tx.objectStore('payloads');
            const [values, ids] = await Promise.all([idb(store.getAll()), idb(store.getAllKeys())]);
            ids.forEach((id, i) => { if (values[i].bytes > 65536) huge.add(id); });
        }
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) largeReads++; return get.call(this, key); };
        // Each call uses its own view, as each chat open does.
        async function overview(key = 'chat') {
            const before = largeReads, view = await app.acquireConversationView();
            try { return { value: JSON.stringify(await view.readSummaryOverview(key, { threshold: 4 })), read: largeReads > before }; }
            finally { await view.release(); }
        }
        const steps = {};
        try {
            const first = await overview(); steps.first = first.read;
            const again = await overview(); steps.again = again.read;
            check(again.value === first.value, 'Cached overview differs');
            const parsed = JSON.parse(first.value); check(parsed.autoIndices && parsed.candidates.length === 16, 'Overview lost candidates');
            async function request() {
                const view = await app.acquireConversationView(), before = largeReads;
                try { const value = await view.prepareSummaryRequest('chat', { indices: [2, 3, 4, 5, 6] }); return { sources: value.sources, read: largeReads > before }; }
                finally { await view.release(); }
            }
            const sources = await request(); steps.request = sources.read; check(sources.sources.length === 5, 'Request lost sources');
            steps.other = (await overview('other')).read;
            app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 3, 'content'], value: 'changed turn' }], { expectedRevision: app.status().revision }); await app.flush();
            // Another message changed: only its own text is read again.
            steps.otherMessage = (await overview()).read;
            const revised = await request();
            check(revised.sources[1].revision !== sources.sources[1].revision && revised.sources[0].revision === sources.sources[0].revision, 'Changed message reused the old revision');
            // Switching chats publishes a new head without touching the history.
            app.enqueue([{ op: 'set', path: ['activeConvId'], value: 'other' }], { expectedRevision: app.status().revision }); await app.flush();
            steps.unrelated = (await overview()).read;
            app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 1, 'content'], value: 'long '.repeat(150001) }], { expectedRevision: app.status().revision }); await app.flush();
            await findLarge(); steps.longChanged = (await overview()).read;
        } finally { IDBObjectStore.prototype.get = get; raw.close(); await app.close(); }
        return steps;
    });
    assert.deepEqual(result, { first: true, again: false, request: false, other: true, otherMessage: false, unrelated: false, longChanged: true });
    console.log('record summary info cache:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

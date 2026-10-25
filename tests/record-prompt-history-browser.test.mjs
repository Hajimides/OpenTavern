import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = ['ot-record-application', 'ot-phase2-core'].map(id => html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'))[1]).join('\n');
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(html.slice(start + 10));
    return html.slice(start, start + 10 + end.index);
}
const functions = ['getMessagePlainText', 'getSummaryMessageImages', 'getValidSummaryCoverage', 'getSummaryHistoryMessages', 'prepareRecordPromptHistory'].map(extract).join('\n');
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + functions + '</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + JSON.stringify(a).slice(0, 2000) + '\n' + JSON.stringify(b).slice(0, 2000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        let app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-history', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(conv, settings = { lang: 'en', contextLength: 2 }) {
            app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: conv }, { op: 'set', path: ['settings'], value: settings }], { expectedRevision: app.status().revision }); await app.flush();
        }
        function summary(conv, indices, extra = {}) { conv.summaries.push({ id: 's-' + conv.summaries.length, status: 'valid', summaryVersion: 2, text: 'summary😀',
            sourceMessages: indices.map(i => ({ id: conv.messages[i].id, revision: OpenTavernPromptPhase2.summaryMessageRevision(conv.messages[i]) })), ...extra }); }
        function oracle(conv, lang, limit) {
            window.state = { settings: { lang } };
            const messages = OpenTavernPromptPhase2.selectSummarizedHistoryWindow(getSummaryHistoryMessages(conv), limit);
            window.state = new Proxy({}, { get() { throw Error('Legacy state accessed'); } });
            return messages;
        }
        const conv = { id: 'chat', messages: [
            { id: 'u', role: 'user', content: 'question' }, { id: 'a', role: 'assistant', content: 'answer' },
            { id: 'second', role: 'assistant', stage: 'second', content: 'hidden second' },
            { id: 'system', role: 'system', content: 'hidden system' },
            { id: 'parts', role: 'user', content: ['joined', null, { text: ' text😀' }, { text: 1 }, { type: 'image_url', image_url: { url: 'inline-object' } }, { type: 'image_url', image_url: 'inline-string' }],
                attachments: [{ type: 'image', source: 'generated', dataUrl: 'attached', custom: { preserved: true } }, { type: 'note', url: 'ignore' }] },
            { id: 'image-only', role: 'assistant', content: '', attachments: [{ type: 'image', url: 'assistant image' }] },
            { id: 'empty', role: 'user', content: '  \n' }, { id: 'other', role: 'tool', content: { arbitrary: true } },
            { id: 'number', role: 'assistant', content: 42 }, { id: 'tail', role: 'user', content: 'latest' }
        ], summaries: [{ id: 'legacy', text: 'old memory' }, { id: 'unverified', status: 'unverified', text: ['a', 'b'] },
            { id: 'empty', text: false }, { id: 'invalid', status: 'invalid', text: 'ignore' }] };
        summary(conv, [0, 1]); summary(conv, [0]); summary(conv, [8], { sourceMessages: [{ id: 'number', revision: 'stale' }] });
        summary(conv, [8], { status: 'unverified' });
        await install(conv); let view = await app.acquireConversationView(), cases = 0;
        for (const lang of ['en', 'zh-TW', 'zh-CN']) for (const limit of [1, 2, 20, 0, -1, 1.5, '3', 'invalid']) {
            const expected = oracle(conv, lang, limit), actual = await prepareRecordPromptHistory(view, 'chat', { lang, limit });
            equal(actual.historyMessages, expected, 'Legacy projection mismatch ' + lang + '/' + limit);
            equal(actual.macroHistoryMessages, expected.filter(m => m.role === 'user' || m.role === 'assistant'), 'Macro history mismatch');
            check(actual.outputBytes >= new TextEncoder().encode(JSON.stringify(expected)).length, 'Output budget undercounted'); cases++;
        }
        equal((await view.readPromptHistory('chat')).messages, oracle(conv, 'en', 2), 'Pinned settings defaults differ');
        const before = app.status().revision.revision;
        for (const options of [{ maxScan: 1 }, { maxMetadataBytes: 1 }, { maxSourceBytes: 1 }, { maxSourceNodes: 1 }, { maxOutputBytes: 16 }, { coverage: { maxSourceBytes: 1 } }]) {
            await rejects(() => view.readPromptHistory('chat', options), 'RECORD_READ_BUDGET');
            check(app.status().revision.revision === before && !app.status().pendingBatches, 'Failed read wrote state');
        }
        for (const limit of [Infinity, 10001]) await rejects(() => view.readPromptHistory('chat', { limit }), 'RangeError');
        await rejects(() => view.readPromptHistory('chat', { limit: {} }), 'TypeError');
        const abort = new AbortController(); abort.abort(); await rejects(() => view.readPromptHistory('chat', { signal: abort.signal }), 'AbortError');
        const duringRead = new AbortController(), pending = view.readPromptHistory('chat', { signal: duringRead.signal });
        await rejects(() => view.release(), 'RECORD_BUSY'); duringRead.abort(); await rejects(() => pending, 'AbortError');
        const mutable = { limit: -1, coverage: { maxScan: 10000 } }, captured = view.readPromptHistory('chat', mutable);
        mutable.limit = 1; mutable.coverage.maxScan = 1;
        equal((await captured).messages, oracle(conv, 'en', -1), 'Read options changed in flight');
        const changed = structuredClone(conv); changed.messages.at(-1).content = 'new publication';
        await install(changed, { lang: 'zh-TW', contextLength: 1 });
        equal((await view.readPromptHistory('chat')).messages, oracle(conv, 'en', 2), 'Pinned history/settings moved'); await view.release();
        view = await app.acquireConversationView(); equal((await view.readPromptHistory('chat')).messages, oracle(changed, 'zh-TW', 1), 'Fresh view missed publication'); await view.release();
        // Mixed histories include duplicate IDs, overlap, skipped stages and image
        // gaps. The oracle is the real host helper plus real phase2 selector.
        let seed = 19; const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
        for (let round = 0; round < 16; round++) {
            const mixed = { id: 'chat', messages: [], summaries: [] };
            for (let i = 0; i < 12; i++) mixed.messages.push({ id: random(4) === 0 ? 'duplicate' : 'm-' + i,
                role: ['user', 'assistant', 'system'][random(3)], stage: random(5) === 0 ? 'second' : 'main',
                content: random(5) === 0 ? '' : 'body-' + i, ...(random(6) === 0 ? { attachments: [{ type: 'image', url: 'image' }] } : {}) });
            for (let i = 0; i < 4; i++) summary(mixed, Array.from({ length: 1 + random(3) }, () => random(12)).sort((a, b) => a - b));
            mixed.summaries.push({ text: round % 2 ? 'legacy' : ['legacy', null, 3] });
            await install(mixed); view = await app.acquireConversationView();
            const limit = 1 + random(5); equal((await view.readPromptHistory('chat', { limit })).messages, oracle(mixed, 'en', limit), 'Mixed history mismatch ' + round);
            await view.release(); cases++;
        }
        const paged = { id: 'chat', messages: Array.from({ length: 205 }, (_, i) => ({ id: 'm-' + i, role: 'system', content: 'hidden' })), summaries: [] };
        paged.messages[0] = { id: 'source', role: 'assistant', content: 'summary source' };
        paged.messages[1] = { id: 'old-user', role: 'user', content: ['a'.repeat(4095) + '\ud83d', '\ude00', { text: '\n"\\\ud800'.repeat(1500) }] };
        paged.messages[204] = { id: 'recent', role: 'assistant', content: 'recent' };
        summary(paged, [0]); await install(paged); view = await app.acquireConversationView();
        equal((await view.readPromptHistory('chat', { limit: 2 })).messages, oracle(paged, 'en', 2), 'Backward paging or split surrogate text changed');
        await view.release(); cases++;
        const lease = await app.acquireRead(), snapshot = lease.snapshot;
        const message = await snapshot.field(await snapshot.field(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat'), 'messages'), 1);
        const expectedText = getMessagePlainText(paged.messages[1].content), exactBytes = new TextEncoder().encode(expectedText).length;
        const decoded = await snapshot.summaryText(message, { message: true, maxOutputBytes: exactBytes });
        check(decoded.text === expectedText && decoded.textBytes === exactBytes, 'Split surrogate output byte budget was not exact');
        await rejects(() => snapshot.summaryText(message, { message: true, maxOutputBytes: exactBytes - 1 }), 'RECORD_READ_BUDGET');
        await lease.release();
        const huge = 'unused😀'.repeat(40000), largeUrl = 'data:image/png;base64,' + 'x'.repeat(70000);
        const sparse = { id: 'chat', messages: [{ id: 'old', role: 'user', content: huge }, { id: 'covered', role: 'assistant', content: 'small summary source' },
            { id: 'latest', role: 'user', content: [{ type: 'text', text: 'recent' }, { type: 'image_url', image_url: { url: largeUrl } }],
                attachments: [{ type: 'note', text: huge }, { type: 'image', dataUrl: largeUrl, metadata: { retain: true } }],
                cot: huge, userVersions: [{ content: huge }], responseVersions: [{ message: { content: huge } }] }], summaries: [] };
        summary(sparse, [1]); await install(sparse);
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const db = await request(indexedDB.open('record-prompt-history'));
        const payloads = await request(db.transaction('payloads').objectStore('payloads').getAll()), keys = await request(db.transaction('payloads').objectStore('payloads').getAllKeys());
        const blocked = new Set(keys.filter((_, i) => payloads[i].bytes > 100000)), get = IDBObjectStore.prototype.get; let unusedReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && blocked.has(key[0])) { unusedReads++; throw Error('Unused history/version/note loaded'); } return get.call(this, key); };
        try {
            view = await app.acquireConversationView();
            equal((await view.readPromptHistory('chat', { limit: 1 })).messages, oracle(sparse, 'en', 1), 'Sparse images/history mismatch');
            await rejects(() => view.readPromptHistory('chat', { limit: 1, maxOutputBytes: 100000 }), 'RECORD_READ_BUDGET');
            await view.release();
        } finally { IDBObjectStore.prototype.get = get; db.close(); }
        check(!unusedReads, 'Unused large fields read');
        check(app.status().activeLeases === 0, 'Read leases leaked'); await app.close();
        app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-history' });
        view = await app.acquireConversationView(); equal((await view.readPromptHistory('chat', { limit: 1 })).messages, oracle(sparse, 'en', 1), 'Reopen history mismatch');
        await view.release(); await app.close();
        return { differentialCases: cases, languages: 3, pinnedSettingsAndMessages: true, budgetsAndCancellation: true, capturedOptions: true,
            pageBoundaryAndSurrogates: true, largeUserImagesPreserved: true, unusedLargeReads: unusedReads, reopened: true, leases: 0 };
    });
    console.log('record prompt history:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

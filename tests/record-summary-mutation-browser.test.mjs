import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = ['ot-record-application', 'ot-phase2-core'].map(id => html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'))[1]).join('\n');
const names = ['record-value', 'record-summary', 'record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-snapshot-reader', 'record-snapshot-patch', 'record-array-draft', 'record-snapshot-preview', 'record-summary-coverage'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html; charset=utf-8');
    res.end(sources.get(req.url) || '<!doctype html><script>' + bundle + '</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { createRecordSnapshotPreview } = await import('/record-snapshot-preview.mjs');
        const { readRecordSummaryCoverage } = await import('/record-summary-coverage.mjs');
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-summary-mutation', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const revision = message => OpenTavernPromptPhase2.summaryMessageRevision(message);
        function fixture() {
            const messages = [{ id: 'u', role: 'user', content: 'question' }, { id: 'a', role: 'assistant', stage: 'main', content: 'answer' },
                { id: 's', role: 'assistant', stage: 'second', parentId: 'a', content: 'second' }, { id: 'u2', role: 'user', content: 'later question' },
                { id: 'a2', role: 'assistant', stage: 'main', content: 'later answer' }];
            for (const msg of messages) {
                if (msg.role === 'user') { msg.userVersions = [{ id: msg.id + '-v', content: msg.content, createdAt: 1 }]; msg.activeUserVersion = 0; }
                else { msg.responseVersions = [{ id: msg.id + '-v', message: { ...msg }, linkedMessages: [], createdAt: 1 }]; msg.activeResponseVersion = 0; }
            }
            messages[2].responseVersions.push({ id: 's-alt', message: { id: 's', role: 'assistant', stage: 'second', parentId: 'a', content: 'alternate second' }, linkedMessages: [], createdAt: 2 });
            return { id: 'chat', messages, summaries: [] };
        }
        function addSummary(conv, indices, extra = {}) { conv.summaries.push({ id: 'summary-' + conv.summaries.length, text: 'summary', status: 'valid', summaryVersion: 2,
            sourceMessages: indices.map(index => ({ id: conv.messages[index].id, revision: revision(conv.messages[index]) })), ...extra }); }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: conv }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function saved() { const lease = await app.acquireRead(); try {
            return await lease.snapshot.read(await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat'), { maxBytes: 32 * 1024 * 1024 });
        } finally { await lease.release(); } }
        const scenarios = [];
        function add(name, kind, index, configure = () => {}) { const conv = fixture(); addSummary(conv, [1, 3]); addSummary(conv, [4]); configure(conv); scenarios.push({ name, kind, index, conv }); }
        add('unrelated-edit', 'edit', 0);
        add('source-edit', 'edit', 1);
        add('second-text-edit', 'edit', 2);
        add('second-text-switch', 'switch', 2);
        add('restored-image-gap', 'switch', 2, conv => conv.messages[2].responseVersions[1].message.attachments = [{ type: 'image', url: 'image' }]);
        add('restored-inline-image-gap', 'switch', 2, conv => conv.messages[2].responseVersions[1].message.content = [{ type: 'image_url', image_url: { url: 'image' } }]);
        add('new-candidate-gap', 'switch', 2, conv => conv.messages[2].responseVersions[1].message.stage = 'main');
        add('regenerate', 'regenerate', 3, conv => { addSummary(conv, [0, 1]); });
        add('unrelated-stale', 'edit', 0, conv => { conv.summaries[1].sourceMessages[0].revision = 'stale'; });
        add('overlap', 'edit', 0, conv => { addSummary(conv, [1]); });
        add('duplicate-id', 'edit', 0, conv => { conv.messages[4].id = 'a'; });
        add('unverified', 'edit', 0, conv => { conv.summaries[1].status = 'unverified'; });
        for (const { name, kind, index, conv } of scenarios) {
            await install(conv); const request = { conversationKey: 'chat', messageIndex: index, expectedRevision: app.status().revision };
            const result = kind === 'switch' ? await app.enqueueResponseSwitch({ ...request, versionIndex: 1 }) : await app.enqueueMessageEdit({ ...request, content: 'changed', mode: kind === 'regenerate' ? 'regenerate' : 'save-only', confirmTruncate: true });
            check(result.effects.summariesRevalidated, 'Missing summary completion: ' + name);
            await app.flush(); const actual = await saved();
            for (let i = 0; i < conv.summaries.length; i++) {
                const old = conv.summaries[i];
                const expected = old.status !== 'valid' ? old.status : OpenTavernPromptPhase2.validSummaryCoverage({ messages: actual.messages, summaries: [old] }).summaries.length ? 'valid' : 'invalid';
                check(actual.summaries[i].status === expected, 'Summary mismatch: ' + name + '/' + i + ' got ' + actual.summaries[i].status + ' expected ' + expected);
            }
        }
        // Deterministic mixed histories exercise sparse interval selection against
        // the actual legacy oracle, including last-ID positions and hidden rows.
        let seed = 7; const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
        for (let round = 0; round < 32; round++) {
            const mixed = { id: 'chat', messages: [], summaries: [] };
            for (let i = 0; i < 10; i++) mixed.messages.push({ id: random(5) === 0 ? 'duplicate' : 'id-' + i,
                role: ['user', 'assistant', 'system'][random(3)], stage: random(4) === 0 ? 'second' : 'main',
                content: random(5) === 0 ? ' ' : 'body-' + i,
                ...(random(6) === 0 ? { attachments: [{ type: 'image', url: 'image' }] } : {}) });
            for (let i = 0; i < 8; i++) {
                const indexes = Array.from({ length: 1 + random(3) }, () => random(10)).sort((a, b) => a - b);
                addSummary(mixed, indexes, { ...(random(8) === 0 ? { text: ' ' } : {}) });
            }
            await install(mixed); const lease = await app.acquireRead();
            try {
                const changed = structuredClone(mixed), index = random(10), operations = [];
                if (round % 2) {
                    changed.messages[index].content = 'edited'; operations.push({ op: 'set', path: ['conversations', 'chat', 'messages', index, 'content'], value: 'edited' });
                } else {
                    const inserted = { id: 'inserted', role: 'assistant', content: 'inserted' };
                    changed.messages.splice(2, 2, inserted); operations.push({ op: 'splice', path: ['conversations', 'chat', 'messages'], index: 2, deleteCount: 2, items: [inserted] });
                }
                const preview = await createRecordSnapshotPreview(lease.snapshot, operations);
                const conv = await preview.field(await preview.field(preview.root, 'conversations'), 'chat');
                const exclusions = round % 3 === 0 ? [3] : [];
                const actual = await readRecordSummaryCoverage(preview, conv, { excludedIndices: exclusions });
                const messages = changed.messages.filter((_, i) => !exclusions.includes(i));
                const expected = OpenTavernPromptPhase2.validSummaryCoverage({ messages, summaries: changed.summaries });
                const expectedValid = changed.summaries.flatMap((summary, i) => OpenTavernPromptPhase2.validSummaryCoverage({ messages, summaries: [summary] }).summaries.length ? [i] : []);
                check(JSON.stringify(actual.valid.map(item => item.index)) === JSON.stringify(expectedValid), 'Sparse validity mismatch: ' + round);
                check(JSON.stringify(actual.selected.map(item => item.index)) === JSON.stringify(expected.summaries.map(item => changed.summaries.indexOf(item.summary))), 'Sparse selection mismatch: ' + round);
            } finally { await lease.release(); }
        }
        // Direct preview hashing covers changed literal values AND unchanged large
        // record references, preserving exact UTF-16 escaping and content parts.
        const long = fixture(); long.messages[1].attachments = [{ type: 'note', text: 'quoted"\\😀\ud800\n'.repeat(70000) }]; await install(long);
        const pin = await app.acquireRead(), body = [{ type: 'text', text: 'new"\\😀\ud800\n'.repeat(70000) }, ' tail'];
        const operations = [{ op: 'set', path: ['conversations', 'chat', 'messages', 1, 'content'], value: body },
            { op: 'set', path: ['conversations', 'chat', 'messages', 1, 'summaryRevision'], value: 7 }, { op: 'set', path: ['conversations', 'chat', 'messages', 1, 'attachments', 0, '1'], value: 'numeric key' }];
        const preview = await createRecordSnapshotPreview(pin.snapshot, operations);
        const convHandle = await preview.field(await preview.field(preview.root, 'conversations'), 'chat');
        const target = await preview.field(await preview.field(convHandle, 'messages'), 1);
        const info = await preview.summaryMessageInfo(target, { includeRevision: true });
        const expectedMessage = { ...long.messages[1], content: body, summaryRevision: 7, attachments: [{ ...long.messages[1].attachments[0], 1: 'numeric key' }] };
        check(info.revision === revision(expectedMessage) && info.hasText && !info.hasImages, 'Preview streaming hash differs');
        await rejects(() => preview.summaryMessageInfo(target, { includeRevision: true, maxBytes: 16 }), 'RECORD_READ_BUDGET');
        await rejects(() => preview.summaryMessageInfo(target, { maxNodes: 1 }), 'RECORD_READ_BUDGET');
        const abort = new AbortController(); abort.abort(); await rejects(() => preview.summaryMessageInfo(target, { signal: abort.signal }), 'AbortError');
        await pin.release();
        // A summary-only interval must not decode unrelated huge history bodies.
        const sparse = fixture(); sparse.messages[0].content = 'unrelated user'.repeat(100000); sparse.messages[1].content = 'unrelated assistant'.repeat(100000);
        sparse.messages[1].attachments = [{ type: 'note', text: 'unrelated attachment'.repeat(100000) }]; addSummary(sparse, [4]);
        addSummary(sparse, [4], { sourceMessages: [{ id: 'missing', revision: 'old' }] }); await install(sparse);
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const db = await idb(indexedDB.open('record-summary-mutation'));
        const payloads = await idb(db.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(db.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) { largeReads++; throw Error('Unrelated summary source read'); } return get.call(this, key); };
        try { await app.enqueueMessageEdit({ conversationKey: 'chat', messageIndex: 2, content: 'changed second', expectedRevision: app.status().revision }); await app.flush(); }
        finally { IDBObjectStore.prototype.get = get; }
        check(largeReads === 0 && (await saved()).summaries[0].status === 'valid' && (await saved()).summaries[1].status === 'invalid', 'Unrelated large history affected summary');
        const imageCase = scenarios.find(row => row.name === 'restored-image-gap').conv; await install(imageCase);
        const request = () => ({ conversationKey: 'chat', messageIndex: 2, versionIndex: 1, expectedRevision: app.status().revision });
        const unchanged = app.status().revision.revision;
        for (const summaries of [{ maxSourceBytes: 1 }, { maxSourceNodes: 1 }, { maxMetadataBytes: 1 }, { maxScan: 1 }]) {
            await rejects(() => app.enqueueResponseSwitch({ ...request(), summaries }), 'RECORD_READ_BUDGET');
            check(app.status().revision.revision === unchanged && !app.status().pendingBatches, 'Failed summary verification admitted mutation');
        }
        const old = await app.acquireRead(), oldHead = JSON.stringify(await idb(db.transaction('control').objectStore('control').get('active')));
        await app.enqueueResponseSwitch(request()); const addChunk = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return addChunk.apply(this, args); };
        try { await rejects(() => app.flush(), 'QuotaExceededError'); } finally { IDBObjectStore.prototype.add = addChunk; }
        check(JSON.stringify(await idb(db.transaction('control').objectStore('control').get('active'))) === oldHead, 'Partial summary invalidation published');
        await app.flush(); check((await saved()).summaries[0].status === 'invalid', 'Retry lost summary invalidation');
        const oldConv = await old.snapshot.field(await old.snapshot.field(old.snapshot.root, 'conversations'), 'chat');
        check((await old.snapshot.readFields(oldConv, ['summaries'])).data.summaries[0].status === 'valid', 'Pinned summary mutated'); await old.release(); db.close();
        await app.close();
        const reopen = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-summary-mutation' }), lease = await reopen.acquireRead();
        const finalConv = await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat');
        check((await lease.snapshot.readFields(finalConv, ['summaries'])).data.summaries[0].status === 'invalid', 'Reopen lost invalidation'); await lease.release(); await reopen.close();
        return { cases: scenarios.length, mixedCoverageCases: 32, streamingPreviewHash: true, sourceBudgets: true, largeReads, atomicRetry: true, pinnedSummary: true, reopen: true };
    });
    console.log('record summary mutations:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

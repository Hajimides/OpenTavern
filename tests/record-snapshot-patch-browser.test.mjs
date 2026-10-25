import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-value', 'record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-summary', 'record-snapshot-reader', 'record-snapshot-patch', 'record-array-draft', 'record-snapshot-preview'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Snapshot explicit changes</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const actual = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { createJsonRecordTreeWriter, createJsonRecordTreeReader } = await import('/json-record-tree.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const { createRecordSnapshotPreview } = await import('/record-snapshot-preview.mjs');
        const { stageRecordSnapshotPatch: patch } = await import('/record-snapshot-patch.mjs');
        const check = (v, m) => { if (!v) throw Error(m); };
        async function rejects(fn, code) { let got; try { await fn(); } catch (e) { got = typeof e.code === 'string' ? e.code : e.name; } check(got === code, 'Expected ' + code + ', got ' + got); }
        const store = await openRecordGenerationStore({ databaseName: 'snapshot-patch' });
        const body = '大'.repeat(1024 * 1024) + '😀';
        const original = { conversations: {
            a: { id: 'a', title: 'old', untouched: { body }, messages: [
                { id: 'u', role: 'user', content: body, userVersions: [{ id: 'uv', content: body }] },
                { id: 'a', role: 'assistant', content: body, responseVersions: [{ id: 'av', message: { content: body } }] }
            ] }, b: { id: 'b', messages: [{ id: 'b-u', content: body }] }
        }, conversationOrder: ['a', 'b'], settings: { keep: true }, storageCommit: { old: true } };
        const base = await store.createStaging({ expectedHead: null }), writer = createJsonRecordTreeWriter(base);
        await writer.finish(await writer.value(original)); const oldHead = await base.publish();
        let largeReads = 0;
        const guarded = { async openReader(head) {
            const reader = await store.openReader(head);
            return { ...reader, async *readRecord(key, options) {
                if ((await reader.recordInfo(key)).bytes > 64 * 1024) { largeReads++; throw Error('Patch decoded an unloaded body'); }
                yield* reader.readRecord(key, options);
            } };
        } };
        const view = await openRecordSnapshot(guarded);
        check((await patch(store, view, [])).unchanged, 'empty patch created a write');
        const update = { name: 'captured', extra: { value: 1 } };
        const operations = [
            { op: 'set', path: ['conversations', 'a', 'title'], value: 'new' },
            { op: 'copy', from: ['conversations', 'a', 'messages', 1], path: ['conversations', 'a', 'savedResponse'] },
            { op: 'set', path: ['conversations', 'a', 'messages', 1, 'content'], value: 'edited' },
            { op: 'splice', path: ['conversations', 'a', 'messages'], index: 1, deleteCount: 0, items: [{ id: 'inserted', role: 'user', content: 'inserted' }] },
            { op: 'set', path: ['conversations', 'a', 'messages', 2, 'editedAt'], value: 99 },
            { op: 'remove', path: ['settings', 'keep'] },
            { op: 'set', path: ['settings', 'profile'], value: update },
            { op: 'splice', path: ['conversationOrder'], index: 0, deleteCount: 2, items: ['b', 'a'] }
        ];
        const preview = await createRecordSnapshotPreview(view, operations);
        const previewConv = await preview.field(await preview.field(preview.root, 'conversations'), 'a');
        const previewMessages = await preview.field(previewConv, 'messages');
        check(await preview.arrayLength(previewMessages) === 3, 'Preview splice length differs');
        const previewRow = await preview.field(previewMessages, 2);
        check((await preview.readFields(previewRow, ['content', 'editedAt'])).data.content === 'edited', 'Preview did not apply sequential copy/edit');
        const copiedBody = await preview.field(await preview.field(previewConv, 'savedResponse'), 'content');
        check(await preview.scalarBytes(copiedBody) > 1024 * 1024, 'Copy source was mutated by later edit');
        await rejects(() => preview.readFields(previewRow, ['content'], { maxBytes: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => preview.field(view.root, 'conversations'), 'RECORD_FOREIGN_HANDLE');
        await rejects(() => createRecordSnapshotPreview(view, operations, { maxNodes: 2 }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => createRecordSnapshotPreview(view, operations, { signal: cancelled.signal }), 'AbortError');
        const pending = patch(store, view, operations, { now: 123, inherit: false }); update.extra.value = 2; operations.length = 0;
        const staged = await pending;
        const previewProfile = await preview.field(await preview.field(preview.root, 'settings'), 'profile');
        check((await preview.read(previewProfile)).extra.value === 1, 'Preview retained mutable caller containers');
        check(largeReads === 0 && (await store.readHead()).generationId === oldHead.generationId, 'patch read body or published prematurely');
        const newHead = await staged.stage.publish();
        await rejects(() => patch(store, view, [{ op: 'set', path: ['settings', 'stale'], value: true }]), 'STORAGE_CONFLICT');
        const reader = await store.openReader(), tree = createJsonRecordTreeReader(reader);
        // Bounded test oracle, outside the guarded patch phase.
        const result = await tree.materialize(await tree.root(), { maxBytes: 64 * 1024 * 1024 });
        const expected = structuredClone(original);
        expected.conversations.a.title = 'new'; expected.conversations.a.savedResponse = structuredClone(expected.conversations.a.messages[1]);
        expected.conversations.a.messages[1].content = 'edited';
        expected.conversations.a.messages.splice(1, 0, { id: 'inserted', role: 'user', content: 'inserted' });
        expected.conversations.a.messages[2].editedAt = 99;
        expected.settings = { profile: { name: 'captured', extra: { value: 1 } } };
        expected.conversationOrder = ['b', 'a']; expected.lastSaved = 123; delete expected.storageCommit;
        check(JSON.stringify(result) === JSON.stringify(expected), 'sequential patch or preserved history differs');
        await reader.close(); await view.close(); await store.collectGeneration(oldHead.generationId);
        const current = await openRecordSnapshot(store);
        const invalid = [
            { op: 'set', path: ['conversations'], value: [] }, { op: 'set', path: [], value: {} },
            { op: 'remove', path: ['conversations', 'a', 'messages', 0] },
            { op: 'set', path: ['conversations', 'a', 'messages', 99], value: {} },
            { op: 'set', path: ['missing', 'field'], value: 1 }, { op: 'set', path: ['settings', '__proto__'], value: {} },
            { op: 'splice', path: ['conversationOrder'], index: 4, deleteCount: 0, items: [] }
        ];
        for (const edit of invalid) await rejects(() => patch(store, current, [edit]), 'RECORD_PATCH_INVALID');
        let getterCalled = false; const accessor = Object.defineProperty({}, 'unsafe', { enumerable: true, get() { getterCalled = true; return 1; } });
        await rejects(() => patch(store, current, [{ op: 'set', path: ['settings', 'accessor'], value: accessor }]), 'RECORD_PATCH_INVALID');
        check(!getterCalled, 'value capture executed accessor');
        const controller = new AbortController(); controller.abort();
        await rejects(() => patch(store, current, [{ op: 'set', path: ['settings', 'cancel'], value: true }], { signal: controller.signal }), 'AbortError');
        const failedStore = { async createStaging(options) {
            const stage = await store.createStaging(options);
            return { ...stage, async putRecord() { throw new DOMException('disk full', 'QuotaExceededError'); } };
        } };
        await rejects(() => patch(failedStore, current, [{ op: 'set', path: ['settings', 'failed'], value: true }]), 'QuotaExceededError');
        check((await store.readHead()).generationId === newHead.generationId, 'failed patch changed active head');
        const midWrite = new AbortController();
        const cancellingStore = { async createStaging(options) {
            const stage = await store.createStaging(options);
            return { ...stage, async putRecord(...args) { const info = await stage.putRecord(...args); midWrite.abort(); return info; } };
        } };
        await rejects(() => patch(cancellingStore, current, [{ op: 'set', path: ['settings', 'midCancel'], value: true }], { signal: midWrite.signal }), 'AbortError');
        check((await store.readHead()).generationId === newHead.generationId, 'mid-write cancel published');
        const raw = await new Promise((resolve, reject) => { const request = indexedDB.open('snapshot-patch'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        const generations = await new Promise((resolve, reject) => { const request = raw.transaction('generations').objectStore('generations').getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        raw.close();
        check(generations.length === 1 && generations[0].status === 'published', 'failed or cancelled patch left owned staging');
        const left = await patch(store, current, [{ op: 'set', path: ['settings', 'winner'], value: 'left' }]);
        const right = await patch(store, current, [{ op: 'set', path: ['settings', 'winner'], value: 'right' }]);
        await left.stage.publish(); await rejects(() => right.stage.publish(), 'STORAGE_CONFLICT'); await right.stage.discard();
        await current.close();
        const final = await openRecordSnapshot(store), convs = await final.field(final.root, 'conversations'), a = await final.field(convs, 'a');
        check(await final.read(await final.field(await final.field(a, 'savedResponse'), 'content')) === body, 'copied history disappeared after source collection');
        await final.close(); store.close();
        return { largeReads, sequentialOperations: 8, rejectedInvalid: invalid.length, concurrentWinners: 1 };
    });
    assert.deepEqual(actual, { largeReads: 0, sequentialOperations: 8, rejectedInvalid: 7, concurrentWinners: 1 });
    console.log('Explicit snapshot patches: sequential fields/copies/splices, captured inputs, unloaded text/version preservation, invalid edits, quota/cancel and CAS races passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

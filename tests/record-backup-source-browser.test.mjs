import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
const names = ['record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-value',
    'record-backup-source', 'record-startup-state', 'full-backup-view', 'native-backup-task', 'record-summary', 'record-snapshot-reader', 'record-snapshot-patch', 'record-array-draft'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Pinned backup export</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext(), hashes = new Map(), sizes = new Map();
const origin = `http://127.0.0.1:${server.address().port}`;
await context.exposeFunction('consume', (name, base64) => {
    if (!hashes.has(name)) hashes.set(name, createHash('sha256'));
    const bytes = Buffer.from(base64, 'base64'); hashes.get(name).update(bytes); sizes.set(name, (sizes.get(name) || 0) + bytes.length);
});
try {
    let page = await context.newPage(); await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/record-generation-store.mjs');
        const { createJsonRecordTreeWriter } = await import('/json-record-tree.mjs');
        const { createFullBackupByteStream } = await import('/full-backup-stream.mjs');
        const { createFullBackupReadView } = await import('/full-backup-view.mjs');
        const { acquireRecordBackupSource } = await import('/record-backup-source.mjs');
        const { createNativeBackupTask } = await import('/native-backup-task.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const { stageRecordSnapshotPatch: patch } = await import('/record-snapshot-patch.mjs');
        const check = (value, message) => { if (!value) throw Error(message); };
        const base64 = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
        const body = '汉字😀\\\n'.repeat(700000);
        const state = { settings: { userName: 'before', saveApiKey: true, apiKey: 'must-not-export', summarizeApiKey: 'also-secret',
            ttsApiKey: 'tts-secret', saveTtsApiKey: true, globalWorldBookIds: ['book', 'book'],
            sillyTavernPresetLibrary: { version: 999, opaque: body }, sillyTavernPreset: { legacy: true } },
            conversations: { a: { id: 'a', title: 'before', messages: [{ id: 'm', content: body, responseVersions: [{ content: body }] }] } },
            conversationOrder: ['a'], worldBooks: { book: { entries: {} } }, characters: {}, _charactersMigrated: true };
        const store = await open({ databaseName: 'record-export' });
        const base = await store.createStaging({ expectedHead: null }), writer = createJsonRecordTreeWriter(base);
        await writer.finish(await writer.value(state)); const baseHead = await base.publish();
        const initial = await openRecordSnapshot(store);
        const edited = await patch(store, initial, [{ op: 'splice', path: ['conversations', 'a', 'messages'], index: 1, deleteCount: 0, items: [{ id: 'tail', content: 'tail' }] }]);
        const head = await edited.stage.publish(); await initial.close(); state.conversations.a.messages.push({ id: 'tail', content: 'tail' });
        const policies = { head, stateSchemaVersion: 5, messageHistoryVersion: 3, exportedAt: 'fixed-time', presetLibraryReadOnly: true };
        const expected = createFullBackupReadView(state, { ...policies, globalWorldBookIds: ['book'], isPlaceholderConversation: () => false });
        for await (const bytes of createFullBackupByteStream(expected)) await consume('expected', base64(bytes));
        for await (const bytes of createFullBackupByteStream(body)) await consume('body', base64(bytes));
        let largeReads = 0, chunksRead = 0;
        const guarded = { async openReader(head) {
            const reader = await store.openReader(head);
            return { ...reader, async *readRecord(key, options) {
                if ((await reader.recordInfo(key)).bytes > 65536) largeReads++;
                for await (const chunk of reader.readRecord(key, options)) { chunksRead++; yield chunk; }
            } };
        } };
        const stringify = JSON.stringify, parse = JSON.parse;
        JSON.stringify = function(value, ...args) { if (typeof value === 'string' && value.length > 65536) throw Error('Serialized a whole body'); return stringify(value, ...args); };
        JSON.parse = function(text, ...args) { if (text.length > 65536) throw Error('Materialized a whole body'); return parse(text, ...args); };
        let source, first = true, written = 0, maxChunk = 0, pending = false, releasedBeforeFinish = false;
        const raw = await new Promise((resolve, reject) => { const r = indexedDB.open('record-export'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        const pins = () => new Promise((resolve, reject) => { const r = raw.transaction('readers').objectStore('readers').count(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        try {
            source = await acquireRecordBackupSource(guarded, policies);
            check(largeReads === 0, 'preparing export read a large preset or message');
            const native = {
                async beginStreamExport() { return { success: true, exportId: 'test' }; },
                async appendExportChunk(id, text, offset) {
                    check(offset === written, 'noncontiguous append');
                    const length = atob(text).length; maxChunk = Math.max(maxChunk, length);
                    if (first) {
                        first = false; const before = chunksRead;
                        await new Promise(resolve => setTimeout(resolve, 20)); check(chunksRead === before, 'export read ahead of acknowledgement');
                        const current = await openRecordSnapshot(store);
                        const change = await patch(store, current, [{ op: 'set', path: ['settings', 'userName'], value: 'after' },
                            { op: 'set', path: ['conversations', 'a', 'title'], value: 'after' }], { inherit: false });
                        await change.stage.publish(); await current.close();
                        let blocked = false; try { await store.collectGeneration(head.generationId); } catch (e) { blocked = e.code === 'RECORD_BUSY'; }
                        check(blocked, 'export pin did not protect its source');
                    }
                    await consume('actual', text); written += length; return { success: true, writtenBytes: written };
                },
                async finishStreamExport(id, total) { check(pending && total === written, 'unsealed total'); releasedBeforeFinish = await pins() === 0; return { success: true }; },
                async cancelExport() { return { success: true }; }
            };
            const task = createNativeBackupTask({ native, acquireSource: async () => source,
                rememberPending: async () => { pending = true; }, forgetPending: async () => { pending = false; },
                waitForSave: async () => ({ success: true, where: 'test' }) });
            check((await task.run('record.json', { chunkBytes: 65537 })).success, 'native task failed');
            check(releasedBeforeFinish && !pending && maxChunk === 65537, 'lease/chunk/pending lifecycle changed');
        } finally { JSON.stringify = stringify; JSON.parse = parse; if (source) await source.release(); raw.close(); }
        // A cancelled transfer and a storage read failure must close the real
        // source iterator/pin without sealing a partial native file.
        let failureCases = 0;
        for (const mode of ['cancel', 'read-error']) {
            let cancelled = false, failedWritten = 0, finished = false, task;
            const failingStore = mode === 'cancel' ? store : { async openReader(head) {
                const reader = await store.openReader(head);
                return { ...reader, async *readRecord(key, options) {
                    const large = (await reader.recordInfo(key)).bytes > 65536; let chunks = 0;
                    for await (const chunk of reader.readRecord(key, options)) { if (large && chunks++ === 1) throw Error('injected record read failure'); yield chunk; }
                } };
            } };
            const callbacks = {
                acquireSource: signal => acquireRecordBackupSource(failingStore, { ...policies, head: currentHead, signal }),
                rememberPending: async () => { throw Error('partial stream remembered'); }, forgetPending: async () => {}, waitForSave: async () => { throw Error('partial stream saved'); },
                native: {
                    beginStreamExport: async () => ({ success: true, exportId: 'failure' }),
                    async appendExportChunk(id, text) { failedWritten += atob(text).length; if (mode === 'cancel') await task.cancel(); return { success: true, writtenBytes: failedWritten }; },
                    async cancelExport() { cancelled = true; return { success: true }; },
                    async finishStreamExport() { finished = true; return { success: true }; }
                }
            };
            const currentHead = await store.readHead(); task = createNativeBackupTask(callbacks);
            let error; try { await task.run('failed.json', { chunkBytes: 65537 }); } catch (e) { error = e; }
            check(error && cancelled && !finished && failedWritten > 0, 'partial stream lifecycle failed');
            if (mode === 'cancel') check(error.exportCode === 'EXPORT_CANCELLED', 'cancellation changed error');
            const inspect = await new Promise(resolve => { const r = indexedDB.open('record-export'); r.onsuccess = () => resolve(r.result); });
            const remaining = await new Promise(resolve => { const r = inspect.transaction('readers').objectStore('readers').count(); r.onsuccess = () => resolve(r.result); });
            inspect.close(); check(remaining === 0, 'failed transfer leaked read pin'); failureCases++;
        }
        await store.collectGeneration(head.generationId); await store.collectGeneration(baseHead.generationId);
        store.close(); return { written, largeReads, maxChunk, releasedBeforeFinish, failureCases };
    });
    assert.equal(result.written, sizes.get('actual')); assert.equal(sizes.get('actual'), sizes.get('expected'));
    assert.equal(hashes.get('actual').digest('hex'), hashes.get('expected').digest('hex'));
    assert.equal(result.largeReads, 3); assert.equal(result.releasedBeforeFinish, true); assert.equal(result.failureCases, 2);
    await page.close(); page = await context.newPage(); await page.goto(origin);
    const restarted = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const store = await openRecordGenerationStore({ databaseName: 'record-export' }), view = await openRecordSnapshot(store);
        const settings = await view.field(view.root, 'settings'), a = (await view.collection('conversations')).items[0].handle;
        const list = await view.field(a, 'messages'), message = await view.field(list, 0), body = await view.field(message, 'content');
        for await (const bytes of view.scalarChunks(body)) {
            let text = ''; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
            await consume('restarted', btoa(text));
        }
        const result = { userName: await view.read(await view.field(settings, 'userName')), count: await view.arrayLength(list) };
        await view.close(); store.close(); return result;
    });
    assert.deepEqual(restarted, { userName: 'after', count: 2 });
    assert.equal(hashes.get('body').digest('hex'), hashes.get('restarted').digest('hex'));
    console.log('Pinned record export: v4 stream hash, no body materialization, concurrent publication, pin-protected GC, native backpressure/release and restart passed', JSON.stringify(result));
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

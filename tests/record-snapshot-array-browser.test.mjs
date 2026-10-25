import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-value', 'record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-summary', 'record-snapshot-reader', 'record-snapshot-patch', 'record-array-draft'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Array range persistence</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    let page = await context.newPage(); await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/record-generation-store.mjs');
        const { createJsonRecordTreeWriter: writerFor, createJsonRecordTreeReader: treeFor } = await import('/json-record-tree.mjs');
        const { openRecordSnapshot: snapshotFor } = await import('/record-snapshot-reader.mjs');
        const { stageRecordSnapshotPatch: patch } = await import('/record-snapshot-patch.mjs');
        const check = (v, m) => { if (!v) throw Error(m); };
        const store = await open({ databaseName: 'snapshot-arrays' });
        const body = '大正文😀'.repeat(20000), count = 1000;
        const expected = { conversations: { a: { id: 'a', messages: Array.from({ length: count }, (_, i) => ({ id: String(i), content: i === 998 ? body : 'text-' + i })) } }, empty: [] };
        const base = await store.createStaging({ expectedHead: null }), writer = writerFor(base);
        await writer.finish(await writer.value(expected)); const heads = [await base.publish()];
        const sourceReader = await store.openReader(), sourceTree = treeFor(sourceReader);
        const originalMessages = await sourceTree.get(await sourceTree.get(await sourceTree.get(await sourceTree.root(), 'conversations'), 'a'), 'messages');
        await sourceReader.close();
        let originalEdges = 0, largeReads = 0;
        const guarded = { async openReader(head) {
            const reader = await store.openReader(head);
            return { ...reader, async *readRecord(key, options) {
                if (key.startsWith(originalMessages.node + '/edge:')) originalEdges++;
                if ((await reader.recordInfo(key)).bytes > 64 * 1024) { largeReads++; throw Error('Array save decoded body'); }
                yield* reader.readRecord(key, options);
            } };
        } };
        let view = await snapshotFor(guarded);
        const path = ['conversations', 'a', 'messages'];
        const edits = [
            { op: 'splice', path, index: 1000, deleteCount: 0, items: [{ id: 'tail', content: 'tail' }] },
            { op: 'set', path: [...path, 500, 'content'], value: 'edited' },
            { op: 'copy', from: path, path: ['conversations', 'a', 'saved'] },
            { op: 'splice', path, index: 499, deleteCount: 3, items: [{ id: 'replacement', content: 'replacement' }] },
            { op: 'set', path: [...path, 500, 'id'], value: 'after-shift' },
            { op: 'splice', path: ['empty'], index: 0, deleteCount: 0, items: [1, 2, 3] },
            { op: 'splice', path: ['empty'], index: 0, deleteCount: 3, items: [] },
            { op: 'splice', path: ['empty'], index: 0, deleteCount: 0, items: [4] }
        ];
        expected.conversations.a.messages.push({ id: 'tail', content: 'tail' });
        expected.conversations.a.messages[500].content = 'edited';
        expected.conversations.a.saved = structuredClone(expected.conversations.a.messages);
        expected.conversations.a.messages.splice(499, 3, { id: 'replacement', content: 'replacement' });
        expected.conversations.a.messages[500].id = 'after-shift'; expected.empty = [4]; expected.lastSaved = 1;
        const first = await patch(store, view, edits, { now: 1 });
        check(first.records < 100 && originalEdges <= 3 && largeReads === 0, 'edit expanded or copied unloaded history');
        const sparse = { records: first.records, originalEdges, largeReads };
        heads.push(await first.stage.publish()); await view.close(); view = await snapshotFor(guarded);
        const oracle = await snapshotFor(store);
        check(JSON.stringify(await oracle.read(oracle.root, { maxBytes: 8 * 1024 * 1024 })) === JSON.stringify(expected), 'range splice/copy differs from native array');
        await oracle.close();
        let maxAppendRecords = 0;
        for (let depth = 2; depth <= 16; depth++) {
            const item = { id: 'tail-' + depth, content: 'tail-' + depth };
            const appended = await patch(store, view, [{ op: 'splice', path, index: expected.conversations.a.messages.length, deleteCount: 0, items: [item] }], { now: depth });
            maxAppendRecords = Math.max(maxAppendRecords, appended.records);
            check(appended.records < 30 && appended.stage.inheritanceDepth === depth, 'append copied the old array index');
            expected.conversations.a.messages.push(item); expected.lastSaved = depth;
            heads.push(await appended.stage.publish()); await view.close(); view = await snapshotFor(guarded);
            const a = (await view.collection('conversations')).items[0].handle, list = await view.field(a, 'messages');
            const last = await view.arrayPage(list, { offset: expected.conversations.a.messages.length - 1, limit: 1 });
            check((await view.readFields(last.items[0], ['id'])).data.id === item.id, 'range tail lookup failed');
        }
        check(largeReads === 0 && originalEdges === sparse.originalEdges, 'append/paging traversed original history');
        const compactionStarted = performance.now();
        const compact = await patch(store, view, [{ op: 'set', path: ['compacted'], value: true }], { now: 17 });
        const compactionMs = Math.round(performance.now() - compactionStarted);
        check(compact.stage.baseGenerationId === null && largeReads === 0, 'compaction failed');
        await compact.stage.publish(); expected.compacted = true; expected.lastSaved = 17;
        await view.close();
        for (const head of heads.slice().reverse()) await store.collectGeneration(head.generationId);
        // Compare logical member iteration and materialization after all source
        // ranges and source generations have been reclaimed.
        const final = await snapshotFor(store);
        const actual = await final.read(final.root, { maxBytes: 8 * 1024 * 1024 });
        check(JSON.stringify(actual) === JSON.stringify(expected), 'range compaction/GC lost content or copy isolation');
        await final.close(); store.close();
        return { sparse, maxAppendRecords, count: expected.conversations.a.messages.length, compactionMs };
    });
    assert.equal(result.sparse.largeReads, 0); assert.equal(result.count, 1014);
    await page.close(); page = await context.newPage(); await page.goto(origin);
    const restarted = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const store = await openRecordGenerationStore({ databaseName: 'snapshot-arrays' }), view = await openRecordSnapshot(store);
        const a = (await view.collection('conversations')).items[0].handle;
        const saved = await view.field(a, 'saved'), messages = await view.field(a, 'messages');
        const original = await view.read(await view.field(await view.field(saved, 998), 'content'));
        const changed = await view.read(await view.field(await view.field(messages, 996), 'content'));
        const result = { saved: await view.arrayLength(saved), messages: await view.arrayLength(messages), body: original === changed && original === '大正文😀'.repeat(20000) };
        await view.close(); store.close(); return result;
    });
    assert.deepEqual(restarted, { saved: 1001, messages: 1014, body: true });
    console.log('Range array saves: sparse middle edits, captured copies, crossing splices, empty arrays, 16 append generations, compaction and restart passed', JSON.stringify(result));
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

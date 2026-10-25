import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-value', 'record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-summary', 'record-snapshot-reader', 'record-snapshot-patch', 'record-array-draft'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Snapshot sparse saves</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    let page = await context.newPage(); await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open, MAX_RECORD_BASE_DEPTH: limit } = await import('/record-generation-store.mjs');
        const { createJsonRecordTreeWriter: writerFor, createJsonRecordTreeReader: treeFor, stageJsonRecordTree } = await import('/json-record-tree.mjs');
        const { openRecordSnapshot: snapshotFor } = await import('/record-snapshot-reader.mjs');
        const { stageRecordSnapshotPatch: patch } = await import('/record-snapshot-patch.mjs');
        const check = (v, m) => { if (!v) throw Error(m); };
        async function rejects(fn, code) { let got; try { await fn(); } catch (e) { got = typeof e.code === 'string' ? e.code : e.name; } check(got === code, 'Expected ' + code + ', got ' + got); }
        const store = await open({ databaseName: 'snapshot-inheritance' });
        const body = '保留正文😀'.repeat(20000), count = 500;
        const base = await store.createStaging({ expectedHead: null }), writer = writerFor(base);
        await writer.finish(await writer.value({ conversations: { a: { id: 'a', messages: Array.from({ length: count }, (_, i) => ({ id: String(i), content: i === count - 1 ? body : 'text-' + i })) } }, settings: { counter: 0 }, removed: 'obsolete secret' }));
        const heads = [await base.publish()];
        const rawReader = await store.openReader(), tree = treeFor(rawReader), root = await tree.root();
        const removedRef = await tree.get(root, 'removed');
        const convs = await tree.get(root, 'conversations');
        const messages = await tree.get(await tree.get(convs, 'a'), 'messages');
        await rawReader.close();
        let reads = 0, messageReads = 0, largeReads = 0;
        const guarded = { async openReader(head) {
            const reader = await store.openReader(head);
            return { ...reader, async *readRecord(key, options) {
                reads++;
                if (key === messages.node || key.startsWith(messages.node + '/')) messageReads++;
                if ((await reader.recordInfo(key)).bytes > 64 * 1024) { largeReads++; throw Error('Unloaded body decoded'); }
                yield* reader.readRecord(key, options);
            } };
        } };
        let view = await snapshotFor(guarded), largestWrite = 0, largestRead = 0;
        for (let depth = 1; depth <= limit; depth++) {
            reads = 0;
            const edits = [{ op: 'set', path: ['settings', 'counter'], value: depth }];
            if (depth === 1) edits.push({ op: 'remove', path: ['removed'] });
            const staged = await patch(store, view, edits, { now: depth });
            check(staged.stage.inheritanceDepth === depth && staged.records < 20, 'ordinary save copied history indexes');
            largestWrite = Math.max(largestWrite, staged.records); largestRead = Math.max(largestRead, reads);
            check(reads < 100 && messageReads === 0 && largeReads === 0, 'settings save traversed message history');
            heads.push(await staged.stage.publish());
            check(await view.read(await view.field(await view.field(view.root, 'settings'), 'counter')) === depth - 1, 'old snapshot changed');
            await view.close(); view = await snapshotFor(guarded);
            check(!await view.field(view.root, 'removed'), 'removed field revived through inheritance');
        }
        await rejects(() => store.collectGeneration(heads[0].generationId), 'RECORD_BUSY');
        // The next save rewrites the reachable index graph, while scalar payloads
        // stay shared. Deleted data is excluded; physical cleanup waits for pins.
        const compact = await patch(store, view, [{ op: 'set', path: ['settings', 'counter'], value: 17 }], { now: 17 });
        check(compact.stage.baseGenerationId === null && compact.records > count && largeReads === 0, 'depth cap failed to compact without decoding bodies');
        const finalHead = await compact.stage.publish();
        await rejects(() => store.collectGeneration(heads.at(-1).generationId), 'RECORD_BUSY');
        await view.close();
        for (const old of heads.slice().reverse()) await store.collectGeneration(old.generationId);
        const finalReader = await store.openReader();
        await rejects(() => finalReader.recordInfo(removedRef.node), 'RECORD_MISSING');
        await finalReader.close();
        const raw = await new Promise((resolve, reject) => { const r = indexedDB.open('snapshot-inheritance'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        const all = name => new Promise((resolve, reject) => { const r = raw.transaction(name).objectStore(name).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        const generations = await all('generations'), payloads = await all('payloads');
        check(generations.length === 1 && generations[0].generationId === finalHead.generationId && payloads.every(p => p.refs === 1), 'compaction leaked generations or references');
        // Cancellation after creation must release the newly acquired dependency.
        const controller = new AbortController(), cancellable = await snapshotFor(store, { signal: controller.signal });
        await rejects(() => cancellable.fork({ async createStaging(options) { const stage = await store.createStaging(options); controller.abort(); return stage; } }), 'AbortError');
        await cancellable.close();
        const afterCancellation = await all('generations');
        check(afterCancellation.length === 1 && afterCancellation[0].dependents === 0, 'cancelled fork leaked a stage or base dependency');
        raw.close();
        // Raw imported trees lack the sanitation proof. First save fully projects
        // them and filters unsafe/derived fields before inheritance becomes legal.
        const untrusted = await open({ databaseName: 'snapshot-raw' });
        const { stage: rawStage } = await stageJsonRecordTree(untrusted, [new TextEncoder().encode('{"conversations":{},"settings":{"mvuSnapshot":"derived","constructor":{"bad":true},"keep":1}}')], { expectedHead: null });
        const rawHead = await rawStage.publish(), source = await untrusted.openReader(), sourceTree = treeFor(source);
        const inheritedRaw = await untrusted.createStaging({ expectedHead: rawHead, baseReader: source });
        const rawRef = await sourceTree.root();
        await rejects(() => writerFor(inheritedRaw).inherit(source, rawRef), 'RECORD_UNSANITIZED');
        await inheritedRaw.discard();
        const foreignTarget = await store.createStaging({ expectedHead: finalHead });
        await rejects(() => writerFor(foreignTarget).inherit(source, rawRef), 'RECORD_FOREIGN_REFERENCE');
        await foreignTarget.discard(); await source.close();
        const rawView = await snapshotFor(untrusted);
        const sanitized = await patch(untrusted, rawView, [{ op: 'set', path: ['settings', 'new'], value: 2 }]);
        check(sanitized.stage.baseGenerationId === null, 'raw import inherited without sanitation');
        await sanitized.stage.publish(); await rawView.close(); await untrusted.collectGeneration(rawHead.generationId);
        const safe = await snapshotFor(untrusted), settings = await safe.read(await safe.field(safe.root, 'settings'));
        check(JSON.stringify(settings) === '{"keep":1,"new":2}', 'unsafe or derived field survived first projection');
        const small = await patch(untrusted, safe, [{ op: 'set', path: ['settings', 'new'], value: 3 }]);
        check(small.stage.baseGenerationId === safe.head.generationId, 'sanitized save did not enable inheritance');
        await small.stage.discard(); await safe.close(); untrusted.close(); store.close();
        return { count, depth: limit, largestWrite, largestRead, largeReads };
    });
    assert.equal(result.count, 500); assert.equal(result.depth, 16); assert.equal(result.largeReads, 0);
    await page.close(); page = await context.newPage(); await page.goto(origin);
    const restarted = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const store = await openRecordGenerationStore({ databaseName: 'snapshot-inheritance' }), view = await openRecordSnapshot(store);
        const a = (await view.collection('conversations')).items[0].handle;
        const messages = await view.field(a, 'messages'), last = await view.arrayPage(messages, { offset: 499, limit: 1 });
        const body = await view.read(await view.field(last.items[0], 'content'));
        const counter = await view.read(await view.field(await view.field(view.root, 'settings'), 'counter'));
        await view.close(); store.close(); return { body: body === '保留正文😀'.repeat(20000), counter, count: last.total };
    });
    assert.deepEqual(restarted, { body: true, counter: 17, count: 500 });
    console.log('Sparse snapshot saves, sanitized bases, bounded ancestry, automatic compaction, cancellation, deleted-data cleanup and page restart passed', JSON.stringify(result));
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

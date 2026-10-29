import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-generation-store.mjs', 'json-record-reader.mjs', 'json-record-tree.mjs', 'full-backup-stream.mjs'];
const sources = new Map(names.map(name => ['/' + name, fs.readFileSync(new URL('../src/' + name, import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>JSON record tree</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/record-generation-store.mjs');
        const { stageJsonRecordTree: stage, createJsonRecordTreeReader: treeReader } = await import('/json-record-tree.mjs');
        const store = await open({ databaseName: 'tree-test' });
        const check = (v, m) => { if (!v) throw Error(m); };
        const enc = new TextEncoder();
        // Cold small scalar: its sealed size and bytes come from one lookup.
        // This matters at startup, which reads thousands of short fields.
        const coldStore = await open({ databaseName: 'tree-cold-read' });
        const coldStage = await coldStore.createStaging({ expectedHead: null });
        const scalar = { node: 'json:0000000000000001', kind: 'scalar' }, token = enc.encode('"你好😀"');
        await coldStage.putRecord(scalar.node, [token]);
        await coldStage.seal({ records: 1, bytes: token.length }); await coldStage.publish();
        const coldReader = await coldStore.openReader(), coldTree = treeReader(coldReader);
        const transaction = IDBDatabase.prototype.transaction; let coldTransactions = 0;
        IDBDatabase.prototype.transaction = function(...args) { coldTransactions++; return transaction.apply(this, args); };
        check(await coldTree.materialize(scalar, { maxBytes: token.length }) === '你好😀', 'exact byte budget changed Unicode');
        IDBDatabase.prototype.transaction = transaction;
        check(coldTransactions === 1, 'cold scalar used ' + coldTransactions + ' transactions');
        let smallBudgetError;
        try { await coldTree.materialize(scalar, { maxBytes: token.length - 1 }); } catch (error) { smallBudgetError = error; }
        check(smallBudgetError?.code === 'RECORD_READ_BUDGET', 'warm scalar bypassed byte budget');
        // Adapters without store-side budgeting remain bounded by the tree.
        const adapter = treeReader({ async *readRecord() { yield token; } });
        let adapterError;
        try { await adapter.materialize(scalar, { maxBytes: token.length - 1 }); } catch (error) { adapterError = error; }
        check(adapterError?.code === 'RECORD_READ_BUDGET', 'adapter bypassed byte budget');
        await coldReader.close(); coldStore.close();
        async function* pieces(text, width = 7) {
            const bytes = enc.encode(text); for (let n = 0; n < bytes.length; n += width) yield bytes.subarray(n, n + width);
        }
        const original = '{"settings":{"language":"en"},"conversations":[{"id":"old"}],"conversations":[{"id":"new","messages":[{"content":"你好😀","responseVersions":[{"content":"first"},{"content":"second"}]}]}],"__proto__":{"safe":true},"0":null,"items":[null,true,false,1e400,-0,"\\ud800"]}';
        const staged = await stage(store, pieces(original), { expectedHead: null });
        check(await store.readHead() === null, 'parsing published before application validation');
        const head = await staged.stage.publish(); const reader = await store.openReader(); const tree = treeReader(reader);
        check(JSON.stringify(await tree.materialize(await tree.root())) === JSON.stringify(JSON.parse(original)), 'tree changed JSON semantics');
        const convs = await tree.get(await tree.root(), 'conversations');
        check((await tree.metadata(convs)).count === 1, 'duplicate collection did not win');
        const conv = await tree.get(convs, 0);
        check(await tree.materialize(await tree.get(conv, 'id')) === 'new', 'lookup loaded earlier duplicate');
        check(await tree.get(convs, 2) === undefined, 'out of range lookup');
        check(await tree.get(conv, 'absent') === undefined, 'missing member lookup');
        check((await tree.materialize(await tree.root())).__proto__.safe === true && !({}).safe, 'unsafe key altered prototype');
        await reader.close();

        // An invalid suffix after many completed records must discard all staging.
        for (const text of ['{"x":[1,2,3]} trailing', '{"x":"unterminated', '{"x": [1,]}']) {
            let failed = false; try { await stage(store, pieces(text), { expectedHead: head }); } catch (_) { failed = true; }
            check(failed && (await store.readHead()).commitId === head.commitId, 'invalid JSON changed active tree');
        }
        const abort = new AbortController();
        async function* cancelled() { yield enc.encode('{"x":1,'); abort.abort(); yield enc.encode('"y":2}'); }
        let cancelledError;
        try { await stage(store, cancelled(), { expectedHead: head, signal: abort.signal }); } catch (e) { cancelledError = e; }
        check(cancelledError?.name === 'AbortError', 'wrong cancellation result');
        check((await store.readHead()).commitId === head.commitId, 'cancel published tree');

        const body = enc.encode('备'.repeat(80 * 1024)); const repeat = 50;
        async function* large() {
            yield enc.encode('{"conversations":[{"id":"large","messages":[{"role":"assistant","content":"');
            for (let i = 0; i < repeat; i++) yield body;
            yield enc.encode('","responseVersions":[{"content":"');
            for (let i = 0; i < repeat; i++) yield body;
            yield enc.encode('"}]}]}],"settings":{"userName":"small setting"}}');
        }
        const saved = await stage(store, large(), { expectedHead: head }); await saved.stage.publish();
        await store.collectGeneration(head.generationId);
        const largeReader = await store.openReader(); const largeTree = treeReader(largeReader); const root = await largeTree.root();
        const get = IDBObjectStore.prototype.get; let chunkReads = 0;
        IDBObjectStore.prototype.get = function(...args) { if (this.name === 'chunks') chunkReads++; return get.apply(this, args); };
        const settings = await largeTree.get(root, 'settings');
        check((await largeTree.materialize(settings)).userName === 'small setting', 'small settings read failed');
        check(chunkReads < 20, 'settings lookup loaded chat text');
        IDBObjectStore.prototype.get = get;
        let budgetError;
        try { await largeTree.materialize(root); } catch (e) { budgetError = e; }
        check(budgetError?.code === 'RECORD_READ_BUDGET', 'whole-tree reconstruction had no budget');
        const conversations = await largeTree.get(root, 'conversations');
        const conversation = await largeTree.get(conversations, 0);
        const messages = await largeTree.get(conversation, 'messages');
        const message = await largeTree.get(messages, 0);
        const content = await largeTree.get(message, 'content');
        // A rejected large scalar must not load its body just to check length.
        chunkReads = 0;
        IDBObjectStore.prototype.get = function(...args) { if (this.name === 'chunks') chunkReads++; return get.apply(this, args); };
        let limited;
        try { await largeTree.materialize(content, { maxBytes: 16 }); } catch (error) { limited = error; }
        IDBObjectStore.prototype.get = get;
        check(limited?.code === 'RECORD_READ_BUDGET' && chunkReads === 0, 'oversized scalar body read before budget rejection');
        let byteCount = 0, count = 0;
        for await (const chunk of largeTree.scalarChunks(content)) { check(chunk.length <= 240 * 1024, 'unbounded scalar block'); byteCount += chunk.length; count++; }
        check(byteCount === body.length * repeat + 2 && count > 1, 'large scalar truncated');
        const versions = await largeTree.get(message, 'responseVersions');
        check((await largeTree.metadata(versions)).count === 1, 'versions missing');
        const version = await largeTree.get(versions, 0);
        const versionContent = await largeTree.get(version, 'content');
        check(versionContent.node !== content.node, 'version lost independent identity');
        await largeReader.close();
        // Failed stages were discarded, only one published generation remains.
        const raw = await new Promise(resolve => { const req = indexedDB.open('tree-test'); req.onsuccess = () => resolve(req.result); });
        const generations = await new Promise(resolve => { const req = raw.transaction('generations').objectStore('generations').count(); req.onsuccess = () => resolve(req.result); });
        check(generations === 1, 'invalid or cancelled tree leaked staging');
        raw.close(); store.close(); return { byteCount, count, records: saved.records, chunkReads };
    });
    assert.equal(result.byteCount, 12288002);
    console.log('JSON tree IndexedDB: nested versions, duplicate keys, failed staging cleanup, lazy reads and explicit materialization budget passed', result);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

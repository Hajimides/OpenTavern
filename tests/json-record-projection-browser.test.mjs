import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-generation-store.mjs', 'json-record-reader.mjs', 'json-record-tree.mjs', 'full-backup-stream.mjs'];
const sources = new Map(names.map(name => ['/' + name, fs.readFileSync(new URL('../src/' + name, import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Record projection</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/record-generation-store.mjs');
        const { stageJsonRecordTree: stage, createJsonRecordTreeReader: readerFor, createJsonRecordTreeWriter: writerFor } = await import('/json-record-tree.mjs');
        const store = await open({ databaseName: 'projection-test' });
        const enc = new TextEncoder(); const check = (v, msg) => { if (!v) throw Error(msg); };
        async function rejects(fn, code) { try { await fn(); } catch (e) { check(e.code === code, `expected ${code}, got ${e.code}`); return; } throw Error('missing failure'); }
        // Inputs intentionally share local node counters. Copying them must not
        // interpret their refs as belonging to one global tree.
        // Each has a field too long for a pack, so its root is an ordinary
        // record; small subtrees (nested) are packs.
        const long = 'L'.repeat(60000);
        const left = await stage(store, [enc.encode('{"id":"left","text":"old","text":"local","10":"ten","2":"two","__proto__":{"pollute":true},"mvuSnapshot":{"x":1},"nested":{"constructor":1,"streamingDraft":2,"keep":3},"body":"' + long + '"}')], { expectedHead: null });
        const right = await stage(store, [enc.encode('{"id":"right","text":"incoming","prototype":1,"nested":{"mvuSwipeSnapshots":[],"_mvuRuntime":{},"keep":4},"body":"' + long + '"}')], { expectedHead: null });
        const leftReader = await left.stage.openReader(), rightReader = await right.stage.openReader();
        const leftTree = readerFor(leftReader), rightTree = readerFor(rightReader);
        const leftRoot = await leftTree.root(), rightRoot = await rightTree.root();
        check(leftRoot.node === rightRoot.node, 'fixture no longer covers colliding source IDs');
        const canonicalKeys = [];
        for await (const entry of leftTree.properties(leftRoot)) canonicalKeys.push(entry.key);
        check(JSON.stringify(canonicalKeys) === JSON.stringify(['2','10','id','text','__proto__','mvuSnapshot','nested','body']), 'Object.keys ordering differs');
        const destination = await store.createStaging({ expectedHead: null }); const writer = writerFor(destination);
        // Forbid all source scalar reads. Metadata/edge reads remain allowed.
        const raw = await new Promise(resolve => { const req = indexedDB.open('projection-test'); req.onsuccess = () => resolve(req.result); });
        const forbidden = new Set();
        async function markScalars(reader, ref) {
            const tree = readerFor(reader);
            // Packed values are read as a unit when an unsanitized pack is
            // rebuilt; standalone scalar records must be shared unread.
            if (ref.node.includes('~')) return;
            if (ref.kind === 'scalar') {
                const entry = await new Promise(resolve => { const req = raw.transaction('entries').objectStore('entries').get([reader.generationId, ref.node]); req.onsuccess = () => resolve(req.result); });
                forbidden.add(entry.payloadId);
            } else for await (const { child } of tree.members(ref)) await markScalars(reader, child);
        }
        await markScalars(leftReader, leftRoot); await markScalars(rightReader, rightRoot);
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && forbidden.has(key[0])) throw Error('projection read a source scalar payload');
            return get.call(this, key);
        };
        let a, b;
        try { a = await writer.copy(leftReader, leftRoot); b = await writer.copy(rightReader, rightRoot); }
        finally { IDBObjectStore.prototype.get = get; }
        check(a.node !== b.node, 'sources aliased');
        check((await writer.copy(leftReader, leftRoot)).node === a.node, 'repeated copy duplicated the subtree');
        const localName = await writer.value('settings preserved');
        const merged = await writer.object([
            { key: 'local', child: a }, { key: 'imported', child: b },
            { key: 'settings', child: localName }, { key: 'order', child: await writer.array([a, b]) },
            { key: '__proto__', child: a },
            { key: 'new', child: await writer.value(JSON.parse('{"keep":2,"__proto__":{},"nested":{"streamingDraft":1}}')) }
        ]);
        await writer.finish(merged);
        await rejects(() => writer.value('late'), 'RECORD_STATE');
        // Only the projected generation is published. Both sources are removed
        // before reading it, proving scalar sharing survives source collection.
        await destination.publish(); await leftReader.close(); await rightReader.close();
        await left.stage.discard(); await right.stage.discard();
        const reader = await store.openReader(), tree = readerFor(reader);
        const actual = await tree.materialize(await tree.root());
        check(actual.local.text === 'local' && actual.imported.text === 'incoming', 'merge mixed source payloads');
        check(actual.local.nested.keep === 3 && actual.imported.nested.keep === 4, 'nested values changed');
        check(!Object.hasOwn(actual.local, '__proto__') && !Object.hasOwn(actual.local.nested, 'constructor') &&
            !Object.hasOwn(actual.imported, 'prototype') && !Object.hasOwn(actual.local, 'mvuSnapshot') &&
            !Object.hasOwn(actual.local.nested, 'streamingDraft') && !Object.hasOwn(actual.imported.nested, 'mvuSwipeSnapshots') &&
            !Object.hasOwn(actual.imported.nested, '_mvuRuntime'), 'unsafe or derived data retained');
        check(actual.settings === 'settings preserved' && actual.order.length === 2, 'new metadata lost');
        check(!Object.hasOwn(actual, '__proto__') && JSON.stringify(actual.new) === '{"keep":2,"nested":{}}', 'new values bypassed sanitization');
        const head = await store.readHead(); await reader.close();

        const rangesStage = await store.createStaging({ expectedHead: head }), rangesWriter = writerFor(rangesStage);
        const array = await rangesWriter.value([0, 1, 2, 3]);
        const reordered = await rangesWriter.arrayRanges([{ source: array, offset: 2, count: 2 }, { source: array, offset: 0, count: 2 }]);
        await rangesWriter.finish(reordered);
        const rangesReader = await rangesStage.openReader(), rangesTree = readerFor(rangesReader);
        const cold = await rangesTree.materializeWithStats(await rangesTree.root());
        const warm = await rangesTree.materializeWithStats(await rangesTree.root());
        check(JSON.stringify(cold.value) === '[2,3,0,1]' && warm.bytesRead === cold.bytesRead, 'range routing or cached read budget differs');
        await rejects(() => rangesTree.materialize(reordered, { maxBytes: cold.bytesRead - 1 }), 'RECORD_READ_BUDGET');
        await rangesReader.close(); await rangesStage.discard();
        const boundsStage = await store.createStaging({ expectedHead: head }), boundsWriter = writerFor(boundsStage);
        const short = await boundsWriter.value([1]);
        await rejects(() => boundsWriter.arrayRanges([{ source: short, offset: 1, count: 1 }]), 'RECORD_ARRAY_RANGE');
        await rejects(() => boundsWriter.finish(short), 'RECORD_STATE'); await boundsStage.discard();
        const aliasStage = await store.createStaging({ expectedHead: head }), aliasWriter = writerFor(aliasStage);
        await rejects(() => aliasWriter.arrayRanges([{ source: array, offset: 0, count: 1 }]), 'RECORD_FOREIGN_REFERENCE');
        await aliasStage.discard();
        // A corrupt route must terminate, not recurse forever or return a wrong
        // element. The raw storage fixture bypasses the validated tree writer.
        const cyclicStage = await store.createStaging({ expectedHead: head });
        const cyclic = { node: 'json:0000000000000001', kind: 'array' }; let cyclicBytes = 0;
        for (const [key, value] of [[cyclic.node, { kind: 'array', count: 1, layout: 'ranges', ranges: 1 }],
            [cyclic.node + '/edge:0000000000000000', { start: 0, count: 1, source: cyclic, offset: 0 }]]) {
            cyclicBytes += (await cyclicStage.putRecord(key, [enc.encode(JSON.stringify(value))])).bytes;
        }
        await cyclicStage.seal({ records: 2, bytes: cyclicBytes }); const cyclicReader = await cyclicStage.openReader();
        await rejects(() => readerFor(cyclicReader).get(cyclic, 0), 'RECORD_READ_DEPTH');
        await cyclicReader.close(); await cyclicStage.discard();

        const foreignStage = await store.createStaging({ expectedHead: head }); const foreignWriter = writerFor(foreignStage);
        await rejects(() => foreignWriter.object([{ key: 'dangling', child: a }]), 'RECORD_FOREIGN_REFERENCE');
        await rejects(() => foreignWriter.value('cannot continue after failure'), 'RECORD_STATE');
        await foreignStage.discard();
        const pausedStage = await store.createStaging({ expectedHead: head }); const pausedWriter = writerFor(pausedStage);
        const known = await pausedWriter.value('known');
        let resume, started;
        const wait = new Promise(resolve => { resume = resolve; });
        const arrived = new Promise(resolve => { started = resolve; });
        async function* delayed() { started(); await wait; yield known; }
        const writing = pausedWriter.array(delayed()); await arrived;
        await rejects(() => pausedWriter.finish(known), 'RECORD_BUSY'); resume();
        const delayedRoot = await writing; await pausedWriter.finish(delayedRoot); await pausedStage.discard();
        raw.close(); store.close(); return { local: actual.local, imported: actual.imported };
    });
    assert.equal(result.local.id, 'left'); assert.equal(result.imported.id, 'right');
    console.log('Record projection: private-source reuse, namespaces, canonical keys, sanitization, dangling-reference and in-flight seal guards passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

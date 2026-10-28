import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';

const moduleSource = fs.readFileSync(new URL('../src/record-generation-store.mjs', import.meta.url));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/store.mjs' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/store.mjs' ? moduleSource : '<!doctype html><title>Record storage test</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    let page = await context.newPage(); await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open, RECORD_CHUNK_BYTES: LIMIT } = await import('/store.mjs');
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(fn, code) {
            try { await fn(); } catch (e) { check(e.code === code || e.name === code, `Expected ${code}, got ${e.code || e.name}: ${e.message}`); return; }
            throw Error('Expected rejection: ' + code);
        }
        const dbName = 'record-tests';
        const store = await open({ databaseName: dbName });
        const other = await open({ databaseName: dbName });
        const raw = await new Promise((resolve, reject) => {
            const req = indexedDB.open(dbName); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
        });
        const count = table => new Promise((resolve, reject) => {
            const req = raw.transaction(table).objectStore(table).count(); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
        });
        const rawValues = table => new Promise((resolve, reject) => {
            const req = raw.transaction(table).objectStore(table).getAll(); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
        });
        const single = text => [new TextEncoder().encode(text)];
        const contents = async (reader, key) => {
            let text = ''; const decoder = new TextDecoder();
            for await (const chunk of reader.readRecord(key)) text += decoder.decode(chunk, { stream: true });
            return text + decoder.decode();
        };
        async function ready(api, expectedHead, text, key = 'message:1') {
            const stage = await api.createStaging({ expectedHead });
            const info = await stage.putRecord(key, single(text));
            await stage.seal({ records: 1, bytes: info.bytes }); return stage;
        }
        check(await store.readHead() === null, 'new store not empty');
        await rejects(() => store.createStaging(), 'TypeError');
        await rejects(() => open({ databaseName: 'OpenTavernSnapshotDB' }), 'TypeError');
        const stage = await store.createStaging({ expectedHead: null, writerId: 'tab-a' });
        let produced = 0; let waiting = false;
        async function* data() {
            for (let n = 0; n < 4; n++) {
                check(!waiting, 'producer pulled concurrently'); waiting = true;
                produced++;
                yield new Uint8Array([n + 1]);
                waiting = false;
            }
        }
        await stage.putRecord('message:1', data());
        check(produced === 4 && await store.readHead() === null, 'unpublished stage became visible');
        await rejects(() => stage.publish(), 'RECORD_STATE');
        await rejects(() => stage.seal({ records: 2, bytes: 4 }), 'RECORD_INCOMPLETE');
        await stage.seal({ records: 1, bytes: 4 });
        const head1 = await stage.publish();
        check((await stage.publish()).commitId === head1.commitId, 'publish retry created a second commit');
        const reader1 = await store.openReader();
        check((await reader1.recordInfo('message:1')).bytes === 4, 'record size changed');
        const list = []; for await (const key of reader1.keys()) list.push(key);
        check(JSON.stringify(list) === '["message:1"]', 'bad key traversal');
        await rejects(() => stage.putRecord('late', single('x')), 'RECORD_STATE');
        await rejects(() => stage.discard(), 'RECORD_STATE');
        await rejects(() => store.collectGeneration(head1.generationId), 'RECORD_BUSY');

        // Sealed input can be inspected and shared without publishing it. Only
        // its writer handle can open this reader; cancellation must respect pins.
        const input = await store.createStaging({ expectedHead: head1 });
        await input.putRecord('incoming', single('private staging'));
        await rejects(() => input.openReader(), 'RECORD_STATE');
        await input.seal({ records: 1, bytes: 15 });
        await rejects(() => store.openReader({ generationId: input.generationId }), 'RECORD_MISSING');
        const inputReader = await input.openReader();
        check(await contents(inputReader, 'incoming') === 'private staging', 'sealed input unreadable');
        check((await store.readHead()).commitId === head1.commitId, 'inspection published staging');
        await rejects(() => input.discard(), 'RECORD_BUSY');
        const projected = await store.createStaging({ expectedHead: head1 });
        await projected.copyRecord(inputReader, 'incoming', 'projected');
        await projected.seal({ records: 1, bytes: 15 });
        await inputReader.close(); await input.discard();
        const projectedReader = await projected.openReader();
        check(await contents(projectedReader, 'projected') === 'private staging', 'discarding input removed shared payload');
        await projectedReader.close(); await projected.discard();

        // Two different connections race for the same observed revision.
        const [a, b] = await Promise.all([ready(store, head1, '甲😀'), ready(other, head1, '乙😀')]);
        const race = await Promise.allSettled([a.publish(), b.publish()]);
        check(race.filter(r => r.status === 'fulfilled').length === 1, 'CAS allowed two writers');
        check(race.find(r => r.status === 'rejected').reason.code === 'STORAGE_CONFLICT', 'CAS did not report conflict');
        const head2 = await store.readHead();
        check(head2.revision === 2, 'revision did not advance');
        await rejects(() => ready(store, head1, 'stale'), 'STORAGE_CONFLICT');
        check((await contents(reader1, 'message:1')).charCodeAt(0) === 1, 'reader changed generation');
        await rejects(() => store.collectGeneration(head1.generationId), 'RECORD_BUSY');
        const iterator = reader1.readRecord('message:1'); await iterator.next();
        await rejects(() => reader1.close(), 'RECORD_BUSY'); await iterator.return();
        await reader1.close(); await store.collectGeneration(head1.generationId);
        await rejects(() => store.openReader(head1), 'RECORD_MISSING');
        await rejects(() => reader1.recordInfo('message:1'), 'RECORD_READER');
        await (race[0].status === 'rejected' ? a : b).discard();

        // Generator failure, cancellation, duplicate keys and invalid chunks poison
        // staging; none may change the active generation, even when earlier chunks committed.
        const originalHead = await store.readHead();
        for (const scenario of ['generator', 'cancel', 'oversize', 'duplicate', 'quota', 'quota-large']) {
            const failed = await store.createStaging({ expectedHead: originalHead });
            let expected = 'Error';
            const abort = new AbortController();
            const add = IDBObjectStore.prototype.add;
            if (scenario.startsWith('quota')) {
                IDBObjectStore.prototype.add = function(...args) {
                    if (this.name === 'chunks') throw new DOMException('simulated disk full', 'QuotaExceededError');
                    return add.apply(this, args);
                };
                expected = 'QuotaExceededError';
            }
            async function* broken() {
                yield new Uint8Array([1, 2]);
                if (scenario === 'quota-large') yield new Uint8Array(LIMIT);
                if (scenario === 'generator') throw Error('bad file');
                if (scenario === 'cancel') { abort.abort(); yield new Uint8Array([3]); }
                if (scenario === 'oversize') yield new Uint8Array(LIMIT + 1);
            }
            if (scenario === 'cancel') expected = 'AbortError';
            if (scenario === 'oversize') expected = 'RECORD_CHUNK';
            if (scenario === 'duplicate') {
                await failed.putRecord('key', single('one'));
                expected = 'ConstraintError';
            }
            // Small records are written in batches, so a fault in writing one
            // surfaces at the batch write (here seal) and fails the stage the same way.
            const batched = scenario === 'duplicate' || scenario === 'quota';
            try {
                if (batched) {
                    await failed.putRecord('key', broken(), { signal: abort.signal });
                    await rejects(() => failed.seal({ records: 2, bytes: 5 }), expected);
                } else await rejects(() => failed.putRecord('key', broken(), { signal: abort.signal }), expected);
            }
            finally { IDBObjectStore.prototype.add = add; }
            await rejects(() => failed.seal({ records: 1, bytes: 2 }), 'RECORD_STATE');
            check((await store.readHead()).commitId === originalHead.commitId, 'failed stage replaced active head');
            await failed.discard();
        }
        // Failure at the actual publication transaction leaves both head and stage
        // unchanged; retry can publish once the fault is removed.
        const atomic = await ready(store, originalHead, 'atomic');
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(...args) {
            const req = put.apply(this, args);
            if (this.name === 'control') this.transaction.abort();
            return req;
        };
        try { await rejects(() => atomic.publish(), 'AbortError'); }
        finally { IDBObjectStore.prototype.put = put; }
        check((await store.readHead()).commitId === originalHead.commitId, 'aborted publish changed head');
        const atomicHead = await atomic.publish();
        await store.collectGeneration(originalHead.generationId);

        // Reuse payloads without re-reading or duplicating any text chunks.
        const pinned = await store.openReader();
        const next = await store.createStaging({ expectedHead: atomicHead });
        const chunkCount = await count('chunks');
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function(...args) {
            if (this.name === 'chunks') throw Error('copy must not read payload');
            return get.apply(this, args);
        };
        try { await next.copyRecord(pinned, 'message:1'); }
        finally { IDBObjectStore.prototype.get = get; }
        check(await count('chunks') === chunkCount, 'copy duplicated chunks');
        await next.seal({ records: 1, bytes: 6 }); const copiedHead = await next.publish();
        await pinned.close(); await store.collectGeneration(atomicHead.generationId);
        check(await count('chunks') === chunkCount, 'collect removed a shared payload');
        const copied = await store.openReader();
        check(await contents(copied, 'message:1') === 'atomic', 'shared payload corrupted');
        check((await rawValues('payloads')).every(p => p.refs === 1), 'reference counts leaked');
        await copied.close();

        // 96 MiB stream, keeping at most one 240 KiB chunk in the producer/reader.
        const large = await store.createStaging({ expectedHead: copiedHead });
        const blocks = 410;
        async function* manyChunks() {
            for (let n = 0; n < blocks; n++) {
                const chunk = new Uint8Array(LIMIT); chunk[0] = n % 251; chunk[LIMIT - 1] = 255;
                yield chunk;
            }
        }
        await large.putRecord('large', manyChunks());
        await large.putRecord('__proto__', []); // keys are opaque, empty record is valid
        await large.seal({ records: 2, bytes: blocks * LIMIT }); const finalHead = await large.publish();
        await store.collectGeneration(copiedHead.generationId);
        const largeReader = await store.openReader(); let n = 0;
        for await (const chunk of largeReader.readRecord('large')) {
            check(chunk.length === LIMIT && chunk[0] === n % 251 && chunk[LIMIT - 1] === 255, 'stream mismatch'); n++;
        }
        check(n === blocks, 'stream truncated');
        check((await largeReader.recordInfo('__proto__')).bytes === 0, 'opaque key changed');
        await largeReader.close();
        // Persist an interrupted writer. No active pointer may reference it after restart.
        // Longer than a chunk, so it is written at once (two chunks) rather
        // than waiting in a batch.
        const interrupted = await store.createStaging({ expectedHead: finalHead });
        await interrupted.putRecord('unfinished', (function* () { yield new Uint8Array(LIMIT).fill(73); yield new Uint8Array(9).fill(73); })());
        const finalCounts = { entries: await count('entries'), chunks: await count('chunks') };
        // Deliberately leave a durable reader behind to model renderer death.
        const crashReader = await store.openReader();
        window.crashReaderId = crashReader.readerId;
        raw.close(); store.close(); other.close();
        return { finalHead, finalCounts, blocks, bytes: blocks * LIMIT, interrupted: interrupted.generationId, crashedReaderId: crashReader.readerId };
    });
    assert.equal(result.blocks, 410);
    await page.close();
    page = await context.newPage(); await page.goto(origin);
    const restarted = await page.evaluate(async previous => {
        const { openRecordGenerationStore: open } = await import('/store.mjs');
        const store = await open({ databaseName: 'record-tests' });
        const check = (v, message) => { if (!v) throw Error(message); };
        check((await store.readHead()).commitId === previous.finalHead.commitId, 'restart exposed interrupted staging');
        const reader = await store.openReader(); let n = 0;
        for await (const chunk of reader.readRecord('large')) { check(chunk[0] === n % 251, 'restart data mismatch'); n++; }
        await reader.close();
        // Mark a retired generation for collection, abort its deletion
        // transaction, then reconnect and resume the persisted deleting state.
        const empty = await store.createStaging({ expectedHead: previous.finalHead });
        await empty.seal({ records: 0, bytes: 0 }); const emptyHead = await empty.publish();
        let pinBlocked = false;
        try { await store.collectGeneration(previous.finalHead.generationId); }
        catch (e) { pinBlocked = e.code === 'RECORD_BUSY'; }
        check(pinBlocked, 'renderer death lost the durable reader pin');
        // Test fixture cleanup only. Product must use an owner-liveness adapter;
        // this raw removal is deliberately not exposed by the store API.
        const pinDb = await new Promise(resolve => { const req = indexedDB.open('record-tests'); req.onsuccess = () => resolve(req.result); });
        await new Promise((resolve, reject) => {
            const tx = pinDb.transaction('readers', 'readwrite');
            tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
            tx.objectStore('readers').delete(previous.crashedReaderId);
        });
        pinDb.close();
        const del = IDBObjectStore.prototype.delete; let deletions = 0;
        IDBObjectStore.prototype.delete = function(...args) {
            // A payload's chunks go in one range delete; fail the first.
            if (this.name === 'chunks' && ++deletions === 1) throw Error('interrupted cleanup');
            return del.apply(this, args);
        };
        let failed = false;
        try { await store.collectGeneration(previous.finalHead.generationId); } catch (_) { failed = true; }
        finally { IDBObjectStore.prototype.delete = del; }
        check(failed, 'cleanup interruption was not injected');
        store.close();
        const resumed = await open({ databaseName: 'record-tests' }); await resumed.sweepDeleting({ batchSize: 7 });
        check((await resumed.readHead()).commitId === emptyHead.commitId, 'cleanup changed active pointer');
        const raw = await new Promise(resolve => { const req = indexedDB.open('record-tests'); req.onsuccess = () => resolve(req.result); });
        const chunks = await new Promise(resolve => { const req = raw.transaction('chunks').objectStore('chunks').count(); req.onsuccess = () => resolve(req.result); });
        // Only the intentionally abandoned writer's two chunks remain.
        check(chunks === 2, 'interrupted cleanup leaked chunks or deleted a live writer: ' + chunks);
        // Corrupt one record in an isolated generation to verify a missing chunk
        // is rejected instead of silently producing an apparently valid export.
        const corrupt = await resumed.createStaging({ expectedHead: emptyHead });
        await corrupt.putRecord('corrupt', [new Uint8Array([1, 2, 3])]);
        await corrupt.seal({ records: 1, bytes: 3 }); await corrupt.publish();
        const corruptReader = await resumed.openReader();
        await new Promise((resolve, reject) => {
            const tx = raw.transaction(['entries', 'chunks'], 'readwrite');
            tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
            const req = tx.objectStore('entries').get([corruptReader.generationId, 'corrupt']);
            req.onsuccess = () => tx.objectStore('chunks').delete([req.result.payloadId, 0]);
        });
        let corruptRejected = false;
        try { for await (const chunk of corruptReader.readRecord('corrupt')) void chunk; }
        catch (e) { corruptRejected = e.code === 'RECORD_CORRUPT'; }
        check(corruptRejected, 'missing chunk silently truncated a record');
        await corruptReader.close();
        raw.close(); resumed.close(); return { blocks: n, chunks };
    }, result);
    assert.deepEqual(restarted, { blocks: 410, chunks: 2 });
    console.log('Record generation IndexedDB: CAS, atomic failure, pins, reuse, bounded stream, restart and resumable cleanup passed', result.bytes);
} finally {
    await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve));
}

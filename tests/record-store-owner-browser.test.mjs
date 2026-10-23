import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';

const names = ['record-store-owner', 'record-generation-store', 'snapshot-record-migration',
    'full-backup-stream', 'json-record-tree', 'json-record-reader'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Record owner recovery</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
async function pageFor(databaseName = 'owner-recovery') {
    const page = await context.newPage(); await page.goto(origin);
    await page.evaluate(async databaseName => {
        const { openOwnedRecordStore } = await import('/record-store-owner.mjs');
        const { recordOwnerLockName } = await import('/record-generation-store.mjs');
        Object.assign(globalThis, { databaseName, openOwnedRecordStore, recordOwnerLockName,
            check: (value, message) => { if (!value) throw Error(message); },
            async rejects(fn, code) {
                let error; try { await fn(); } catch (e) { error = e; }
                if ((typeof error?.code === 'string' ? error.code : error?.name) !== code) throw Error(`Expected ${code}, got ${error}`);
            },
            bytes: text => [new TextEncoder().encode(text)],
            async contents(reader, key) {
                let text = ''; const decoder = new TextDecoder();
                for await (const chunk of reader.readRecord(key)) text += decoder.decode(chunk, { stream: true });
                return text + decoder.decode();
            },
            async ready(store, expectedHead, text) {
                const stage = await store.createStaging({ expectedHead });
                const info = await stage.putRecord('body', bytes(text));
                await stage.seal({ records: 1, bytes: info.bytes }); return stage;
            },
            async rawWork(tables, mode, work) {
                const db = await new Promise((resolve, reject) => {
                    const req = indexedDB.open(databaseName); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
                });
                try { return await new Promise((resolve, reject) => {
                    const tx = db.transaction(tables, mode); let result;
                    tx.oncomplete = () => resolve(result); tx.onabort = tx.onerror = () => reject(tx.error);
                    result = work(tx);
                }); } finally { db.close(); }
            },
            async rows(table) {
                let result;
                await rawWork([table], 'readonly', tx => { tx.objectStore(table).getAll().onsuccess = e => { result = e.target.result; }; });
                return result;
            }
        });
        globalThis.store = await openOwnedRecordStore({ databaseName });
        check(store.ownerRecoverySupported && store.schemaVersion === 3, 'expected owned schema 3 store');
    }, databaseName);
    return page;
}
try {
    const owner = await pageFor(), cleaner = await pageFor(), competitor = await pageFor();
    const fixture = await owner.evaluate(async () => {
        const published = await ready(store, null, 'published😀'); globalThis.head = await published.publish();
        globalThis.pin = await store.openReader(head);
        const inherited = await store.createStaging({ expectedHead: head, baseReader: pin });
        await inherited.putRecord('extra', bytes('extra')); await inherited.seal({ records: 1, bytes: 5 });
        globalThis.privatePin = await inherited.openReader();
        const partial = await store.createStaging({ expectedHead: head });
        let arrived;
        const wait = new Promise(resolve => { arrived = resolve; });
        // The producer stalls after its first durable chunk, as a file read can.
        globalThis.writing = partial.putRecord('partial', (async function* () {
            yield new Uint8Array(1024); arrived(); await new Promise(() => {});
        })());
        await wait;
        await rawWork(['generations'], 'readwrite', tx => {
            const req = tx.objectStore('generations').openCursor();
            req.onsuccess = () => { const c = req.result; if (c) { c.update({ ...c.value, createdAt: 1 }); c.continue(); } };
        });
        return { head, ownerId: store.ownerId, inherited: inherited.generationId, partial: partial.generationId };
    });
    const live = await cleaner.evaluate(() => store.recoverAbandonedOwners());
    assert.deepEqual(live, { supported: true, readers: 0, stages: 0, busyOwners: 1 });
    assert.equal(await owner.evaluate(() => contents(privatePin, 'extra')), 'extra');
    // A second live page also pins the published base.
    await cleaner.evaluate(async head => { globalThis.livePin = await store.openReader(head); }, fixture.head);
    await owner.close(); // Actual document teardown releases its lifetime Web Lock.
    const recovered = await Promise.all([cleaner, competitor].map(page => page.evaluate(() => store.recoverAbandonedOwners())));
    assert.equal(recovered.reduce((n, item) => n + item.readers, 0), 2);
    assert.equal(recovered.reduce((n, item) => n + item.stages, 0), 2);
    await cleaner.evaluate(async expected => {
        check((await store.readHead()).commitId === expected.commitId, 'recovery changed published head');
        check(await contents(livePin, 'body') === 'published😀', 'recovery removed live shared payload');
        const generations = await rows('generations');
        check(generations.length === 1 && generations[0].dependents === 0, 'orphan dependency not released');
        check((await rows('readers')).length === 1, 'live reader was removed');
        check((await rows('payloads')).length === 1 && (await rows('chunks')).length === 1, 'orphan chunks leaked');
        const again = await store.recoverAbandonedOwners(); check(!again.readers && !again.stages, 'recovery not idempotent');
        await livePin.close();
    }, fixture.head);
    console.log('PASS live owners, actual page exit, simultaneous cleanup, shared base and partial chunks');

    // Closing revokes future IO even when an accepted generator is outside IDB.
    const closing = await pageFor('owner-close');
    const closedId = await closing.evaluate(async () => {
        const stage = await store.createStaging({ expectedHead: null });
        let arrived, resume;
        const wait = new Promise(resolve => { arrived = resolve; }), gate = new Promise(resolve => { resume = resolve; });
        const write = stage.putRecord('paused', (async function* () { yield new Uint8Array([1]); arrived(); await gate; yield new Uint8Array([2]); })());
        const outcome = write.then(() => 'unexpected-success', error => error.code); await wait;
        const accepted = store.readHead();
        const close = store.close(); check(store.close() === close, 'close is not idempotent');
        await rejects(() => store.readHead(), 'RECORD_CLOSED');
        await accepted; await close;
        const lockAvailable = await navigator.locks.request(recordOwnerLockName(databaseName, store.ownerId), { ifAvailable: true }, lock => !!lock);
        check(lockAvailable, 'close did not release owner lock');
        resume(); check(await outcome === 'RECORD_CLOSED', 'late producer wrote after owner death');
        await rejects(() => stage.publish(), 'RECORD_CLOSED');
        await rejects(() => store.migrateLegacySnapshot(), 'RECORD_CLOSED');
        return stage.generationId;
    });
    const closedCleaner = await pageFor('owner-close');
    await closedCleaner.evaluate(async id => {
        const result = await store.recoverAbandonedOwners(); check(result.stages === 1, 'closed stage not reclaimed');
        check(!(await rows('generations')).some(g => g.generationId === id), 'closed generation remains');
        check(!(await rows('chunks')).length, 'late IO survived recovery');
    }, closedId);
    console.log('PASS explicit close, accepted IO and producer continuation revocation');

    await closing.evaluate(async () => {
        const { openSnapshotRecordStore } = await import('/snapshot-record-migration.mjs');
        let resume, capability;
        const gate = new Promise(resolve => { resume = resolve; });
        const owned = await openOwnedRecordStore({ databaseName: 'owner-drain', openStore: async options => {
            capability = options.owner; return openSnapshotRecordStore(options);
        } });
        const accepted = capability.run(() => gate), closed = owned.close();
        const name = recordOwnerLockName('owner-drain', owned.ownerId);
        check(!await navigator.locks.request(name, { ifAvailable: true }, lock => !!lock), 'owner released before accepted work drained');
        await rejects(() => capability.run(() => Promise.resolve()), 'RECORD_CLOSED');
        resume(); await accepted; await closed;
        check(await navigator.locks.request(name, { ifAvailable: true }, lock => !!lock), 'drained owner remains locked');
    });
    console.log('PASS owner lock remains held until all accepted work settles');

    // Unknown ownership never authorizes removal. A live foreign reader also
    // protects an orphan's private staging until the reader is explicitly closed.
    const privateOwner = await pageFor('owner-private'), privateCleaner = await pageFor('owner-private');
    const privateFixture = await privateOwner.evaluate(async () => {
        const stage = await ready(store, null, 'private'); await stage.openReader();
        return { id: stage.generationId, ownerId: store.ownerId };
    });
    await privateCleaner.evaluate(async fixture => {
        await rawWork(['readers'], 'readwrite', tx => {
            tx.objectStore('readers').add({ generationId: fixture.id, ownerId: store.ownerId }, 'foreign-live-reader');
        });
        const { openSnapshotRecordStore } = await import('/snapshot-record-migration.mjs');
        const legacy = await openSnapshotRecordStore({ databaseName });
        const stage = await ready(legacy, null, 'unowned'); await stage.openReader();
        globalThis.unownedId = stage.generationId; legacy.close();
    }, privateFixture);
    await privateOwner.close();
    await privateCleaner.evaluate(async fixture => {
        const result = await store.recoverAbandonedOwners();
        check(result.readers === 1 && result.stages === 0, 'live foreign reader ignored');
        check((await rows('generations')).length === 2, 'protected staging disappeared');
        await rawWork(['readers'], 'readwrite', tx => tx.objectStore('readers').delete('foreign-live-reader'));
        const next = await store.recoverAbandonedOwners(); check(next.stages === 1, 'released orphan not recovered');
        const generations = await rows('generations'), readers = await rows('readers');
        check(generations.length === 1 && generations[0].generationId === unownedId && readers.length === 1, 'unowned records deleted');
    }, privateFixture);
    console.log('PASS foreign live reader and conservative unowned record retention');

    const interrupted = await pageFor('owner-interrupted'), retry = await pageFor('owner-interrupted');
    await interrupted.evaluate(async () => {
        const stage = await ready(store, null, 'recover after quota'); await stage.openReader();
    });
    await interrupted.close();
    await retry.evaluate(async () => {
        const remove = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function(...args) {
            if (this.name === 'entries') throw new DOMException('cleanup disk failure', 'QuotaExceededError');
            return remove.apply(this, args);
        };
        try { await rejects(() => store.recoverAbandonedOwners(), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.delete = remove; }
        check((await rows('generations'))[0].status === 'deleting', 'interrupted cleanup lost durable deletion marker');
        check(!(await rows('readers')).length && (await rows('chunks')).length === 1, 'partial cleanup state wrong');
        const result = await store.recoverAbandonedOwners();
        check(!result.stages && !(await rows('generations')).length && !(await rows('chunks')).length, 'marked deletion did not resume');
    });
    console.log('PASS cleanup failure and durable deletion retry');

    // No Web Locks means no owner attribution or abandoned-owner deletion.
    const unsupported = await context.newPage(); await unsupported.goto(origin);
    await unsupported.evaluate(async () => {
        Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
        const { openOwnedRecordStore } = await import('/record-store-owner.mjs');
        const store = await openOwnedRecordStore({ databaseName: 'owner-unsupported' });
        if (store.ownerId !== null || store.ownerRecoverySupported) throw Error('Unsupported lock owner attributed');
        const stage = await store.createStaging({ expectedHead: null });
        const result = await store.recoverAbandonedOwners();
        if (result.supported || result.stages || result.readers) throw Error('Unsupported recovery ran');
        await stage.seal({ records: 0, bytes: 0 }); await stage.discard(); await store.close();
    });
    // Failed opening must also release the already acquired lifetime lock.
    await competitor.evaluate(async () => {
        let failedOwner;
        await rejects(() => openOwnedRecordStore({ databaseName: 'owner-open-failure', openStore: async ({ owner }) => {
            failedOwner = owner.id; throw new Error('injected open error');
        } }), 'Error');
        check(await navigator.locks.request(recordOwnerLockName('owner-open-failure', failedOwner), { ifAvailable: true }, lock => !!lock), 'failed open leaked lock');
        const abort = new AbortController(); abort.abort();
        await rejects(() => store.recoverAbandonedOwners({ signal: abort.signal }), 'AbortError');
    });
    console.log('PASS missing Web Locks, opening failure and recovery cancellation');

    const reopened = await pageFor();
    await reopened.evaluate(async expected => {
        const head = await store.readHead(), reader = await store.openReader(head);
        check(head.commitId === expected.commitId && await contents(reader, 'body') === 'published😀', 'reopened active data changed');
        await reader.close(); await store.close();
    }, fixture.head);
    console.log('record-store-owner-browser: all ownership lifecycle scenarios passed');
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

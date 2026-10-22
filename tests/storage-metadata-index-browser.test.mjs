import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
const start = html.indexOf('const IDBStorage = {');
const end = html.indexOf('\nfunction scrubDisabledSnapshotSecrets', start);
assert.ok(start > 0 && end > start);
const storageCode = ['storageMetaMatches', 'storageConflictError', 'newStorageCommitId'].map(extract).join('\n')
    + html.slice(start, end) + '\nwindow.storageUnderTest = IDBStorage;';
const server = http.createServer((req, res) => { res.end('<!doctype html><title>Storage metadata test</title>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async code => {
        function check(value, message) { if (!value) throw Error(message); }
        const initialMeta = { storageMetaVersion: 1, generationId: 'initial', revision: 7, writerId: 'old', commitId: 'c7' };
        const oldDb = await new Promise((resolve, reject) => {
            const req = indexedDB.open('OpenTavernSnapshotDB', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('snapshots');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        await new Promise((resolve, reject) => {
            const tx = oldDb.transaction('snapshots', 'readwrite');
            tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
            tx.objectStore('snapshots').put({ data: { content: 'x'.repeat(64 * 1024 * 1024) }, storageMeta: initialMeta }, 'main');
        });
        let oldClosed = false;
        oldDb.onversionchange = () => { oldClosed = true; oldDb.close(); };
        (0, eval)(code);
        const api = window.storageUnderTest;
        const db = await api._open();
        check(db.version === 2 && oldClosed, 'upgrade must close the previous connection');
        check(db.transaction('snapshots').objectStore('snapshots').indexNames.contains('storage-meta-v1'), 'index missing');
        check((await api.loadAll({ throwOnError: true })).content.length === 64 * 1024 * 1024, 'upgrade changed the payload');

        const get = IDBObjectStore.prototype.get;
        const keyCursor = IDBIndex.prototype.openKeyCursor;
        let forbidPayload = true, payloadReads = 0, keyReads = 0;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'snapshots' && key === 'main') {
                payloadReads++;
                if (forbidPayload) throw Error('metadata operation read the full snapshot');
            }
            return get.call(this, key);
        };
        IDBIndex.prototype.openKeyCursor = function(...args) { keyReads++; return keyCursor.apply(this, args); };
        const observed = await api.readMeta();
        check(JSON.stringify(observed) === JSON.stringify(initialMeta), 'metadata tuple differs after migration');
        const concurrent = await Promise.allSettled([
            api.saveAll({ content: 'first' }, { expectedMeta: initialMeta, writerId: 'a' }),
            api.saveAll({ content: 'second' }, { expectedMeta: initialMeta, writerId: 'b' })
        ]);
        check(concurrent.filter(item => item.status === 'fulfilled').length === 1, 'CAS admitted two writers');
        check(concurrent.find(item => item.status === 'rejected').reason.code === 'STORAGE_CONFLICT', 'wrong CAS failure');
        check(payloadReads === 0, 'CAS fetched the complete old value');
        const current = await api.readMeta();
        check(current.revision === 8, 'revision did not advance');
        await api.clear({ content: 'cleared' }, current);
        const cleared = await api.readMeta();
        check(cleared.revision === 0 && cleared.generationId !== current.generationId, 'clear did not create a new generation');
        check(payloadReads === 0, 'clear fetched the complete old value');

        const writeRaw = async (value, key = 'main') => {
            const connection = await api._open();
            return new Promise((resolve, reject) => {
                const tx = connection.transaction('snapshots', 'readwrite');
                tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
                if (value === undefined) tx.objectStore('snapshots').delete(key);
                else tx.objectStore('snapshots').put(value, key);
            });
        };
        const externalMeta = { ...initialMeta, revision: 99, commitId: 'external' };
        await writeRaw({ data: { content: 'external' }, storageMeta: externalMeta });
        check((await api.readMeta()).commitId === 'external', 'index stale after an external put');
        // Metadata from another key must never stand in for main.
        await writeRaw({ storageMeta: { ...initialMeta, generationId: '000-other' } }, 'other');
        check((await api.readMeta()).commitId === 'external', 'wrong primary key');

        // Abort index reads on both attempts: no null/empty success and no write.
        IDBIndex.prototype.openKeyCursor = function(...args) {
            const req = keyCursor.apply(this, args);
            this.objectStore.transaction.abort();
            return req;
        };
        let failure;
        try { await api.readMeta(); } catch (error) { failure = error; }
        check(!!failure, 'aborted metadata read looked empty');
        failure = null;
        try { await api.saveAll({ content: 'must not commit' }, { expectedMeta: externalMeta }); } catch (error) { failure = error; }
        check(!!failure, 'aborted revision check allowed a save');
        IDBIndex.prototype.openKeyCursor = keyCursor;
        check((await api.readMeta()).commitId === 'external', 'failed transaction changed data');

        // An unindexed legacy/malformed tuple takes the safe, existing full read.
        forbidPayload = false;
        await writeRaw({ data: { content: 'legacy' } });
        check(await api.readMeta() === null, 'legacy metadata changed');
        const partialMeta = { generationId: 'partial', revision: 4, commitId: 'p4' };
        await writeRaw({ data: {}, storageMeta: partialMeta });
        check(JSON.stringify(await api.readMeta()) === JSON.stringify(partialMeta), 'incomplete tuple was mistaken for empty');
        await writeRaw(undefined);
        check(await api.readMeta() === null, 'deleted main picked another key');
        check(payloadReads === 3, 'unexpected legacy fallback count');
        IDBObjectStore.prototype.get = get;
        api._resetConnection();
        const oldReopen = await new Promise(resolve => {
            const req = indexedDB.open('OpenTavernSnapshotDB', 1);
            req.onerror = () => resolve(req.error.name);
            req.onsuccess = () => { req.result.close(); resolve('unexpected-success'); };
        });
        check(oldReopen === 'VersionError', 'old schema must not reopen a write connection');
        api._dbName = 'OpenTavernBlockedUpgradeTest';
        const blocker = await new Promise((resolve, reject) => {
            const req = indexedDB.open(api._dbName, 1);
            req.onupgradeneeded = () => req.result.createObjectStore('snapshots');
            req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
        });
        // Simulate an older page which does not close on versionchange.
        let blocked;
        try { await api._open(); } catch (error) { blocked = error; }
        check(blocked && /blocked/.test(blocked.message), 'blocked upgrade must fail explicitly');
        blocker.close();
        // Queued after the rejected upgrade: success at v1 proves its late
        // onupgradeneeded was aborted and did not secretly migrate the database.
        const stillOld = await new Promise((resolve, reject) => {
            const req = indexedDB.open(api._dbName, 1);
            req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
        });
        check(api._db === null, 'abandoned request adopted a late connection');
        check(stillOld.version === 1, 'abandoned request upgraded after failure');
        stillOld.close();
        check((await api._open()).version === 2, 'fresh retry must upgrade successfully');
        api._resetConnection();
        return { keyReads, payloadReads, oldReopen, verified: true };
    }, storageCode);
    assert.equal(result.verified, true);
    assert.ok(result.keyReads >= 8);
    console.log('storage metadata index: upgrade, key-only reads, CAS, clear, external writes, abort and legacy fallback passed', result);
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

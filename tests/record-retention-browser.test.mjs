import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-value', 'record-store-owner', 'record-generation-store', 'snapshot-record-migration', 'full-backup-stream',
    'json-record-reader', 'json-record-tree', 'record-summary', 'record-snapshot-reader', 'record-snapshot-patch', 'record-array-draft'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Record retention</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    let page = await context.newPage(); await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { openOwnedRecordStore } = await import('/record-store-owner.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const { stageRecordSnapshotPatch } = await import('/record-snapshot-patch.mjs');
        const check = (value, message) => { if (!value) throw Error(message); };
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        async function rejects(fn, code) {
            let result; try { await fn(); } catch (e) { result = typeof e.code === 'string' ? e.code : e.name; }
            check(result === code, 'Expected ' + code + ', got ' + result);
        }
        const dbName = 'record-retention', secret = 'synthetic-secret-to-retire', body = '正文和版本😀'.repeat(40000);
        const seed = indexedDB.open(dbName, 2); seed.onupgradeneeded = () => seed.result.createObjectStore('snapshots');
        const legacy = await request(seed);
        await new Promise((resolve, reject) => {
            const tx = legacy.transaction('snapshots', 'readwrite'); tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
            tx.objectStore('snapshots').put({ data: { conversations: { c: { id: 'c', messages: [{ id: 'a', content: body,
                responseVersions: [{ message: { id: 'a', content: body } }], activeResponseVersion: 0 }] } },
                conversationOrder: ['c'], settings: { apiKey: secret, saveApiKey: true } } }, 'main');
            tx.objectStore('snapshots').put({ unrelated: true }, 'other');
        }); legacy.close();
        const store = await openOwnedRecordStore({ databaseName: dbName }), raw = await request(indexedDB.open(dbName));
        const count = (table, key) => request(raw.transaction(table).objectStore(table).count(key));
        const values = table => request(raw.transaction(table).objectStore(table).getAll());
        const first = await store.migrateLegacySnapshot();
        check(first.legacyRetained, 'migration prematurely removed main');
        const heads = [first.head];
        async function patch(ops, inherit = true, publish = true) {
            const snapshot = await openRecordSnapshot(store, { head: await store.readHead() });
            try {
                const next = await stageRecordSnapshotPatch(store, snapshot, ops, { inherit });
                if (!publish) return next.stage;
                const head = await next.stage.publish(); heads.push(head); return head;
            } finally { await snapshot.close(); }
        }
        await patch([{ op: 'set', path: ['settings', 'label'], value: 'first safe tree' }]);
        await patch([{ op: 'set', path: ['settings', 'label'], value: 'inherited once' }]);
        const pinnedHead = await patch([{ op: 'set', path: ['settings', 'label'], value: 'inherited twice' }]);
        const oldReader = await store.openReader(pinnedHead);
        let current = await patch([{ op: 'set', path: ['settings', 'saveApiKey'], value: false },
            { op: 'remove', path: ['settings', 'apiKey'] }], false);
        const privateStage = await store.createStaging({ expectedHead: current });
        await privateStage.seal({ records: 0, bytes: 0 });
        const retained = await store.collectObsoleteGenerations({ expectedHead: current });
        // The migrated tree is sanitized, so the first patch inherits it: the
        // pinned head keeps three ancestors, the migrated one included.
        check(retained.collected === 0 && retained.retainedReaders === 1 && retained.retainedDependencies === 3,
            'pinned chain retention incorrect: ' + JSON.stringify(retained));
        check((await values('generations')).some(g => g.generationId === privateStage.generationId), 'published collector removed private staging');
        await rejects(() => store.collectObsoleteGenerations({ expectedHead: heads[0] }), 'STORAGE_CONFLICT');
        await rejects(() => store.collectObsoleteGenerations(), 'TypeError');
        await rejects(() => store.retireLegacySnapshot(), 'TypeError');
        await rejects(() => store.retireLegacySnapshot({ expectedHead: pinnedHead }), 'STORAGE_CONFLICT');
        check(await count('snapshots', 'main') === 1, 'stale head deleted legacy main');
        console.log('PASS pinned ancestry and private staging retained');

        const entry = await request(raw.transaction('entries').objectStore('entries').get([current.generationId, 'json:root']));
        const chunkKey = [entry.payloadId, 0], chunk = await request(raw.transaction('chunks').objectStore('chunks').get(chunkKey));
        async function mutateChunk(restore) {
            return new Promise((resolve, reject) => {
                const tx = raw.transaction('chunks', 'readwrite'); tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
                const chunks = tx.objectStore('chunks'); if (restore) chunks.put(chunk, chunkKey); else chunks.delete(chunkKey);
            });
        }
        await mutateChunk(false);
        await rejects(() => store.retireLegacySnapshot({ expectedHead: current }), 'RECORD_CORRUPT');
        check(await count('snapshots', 'main') === 1, 'missing durable chunk discarded fallback');
        await mutateChunk(true);

        const get = IDBObjectStore.prototype.get, remove = IDBObjectStore.prototype.delete;
        let abort = new AbortController(); abort.abort();
        await rejects(() => store.retireLegacySnapshot({ expectedHead: current, signal: abort.signal }), 'AbortError');
        await rejects(() => store.collectObsoleteGenerations({ expectedHead: current, signal: abort.signal }), 'AbortError');
        IDBObjectStore.prototype.get = function(...args) {
            if (this.name === 'chunks') throw new DOMException('injected unreadable chunk', 'NotReadableError');
            return get.apply(this, args);
        };
        try { await rejects(() => store.retireLegacySnapshot({ expectedHead: current }), 'NotReadableError'); }
        finally { IDBObjectStore.prototype.get = get; }
        check(await count('snapshots', 'main') === 1, 'failed verification deleted main');
        abort = new AbortController();
        IDBObjectStore.prototype.get = function(...args) {
            if (this.name === 'chunks') abort.abort();
            return get.apply(this, args);
        };
        try { await rejects(() => store.retireLegacySnapshot({ expectedHead: current, signal: abort.signal }), 'AbortError'); }
        finally { IDBObjectStore.prototype.get = get; }
        IDBObjectStore.prototype.delete = function(...args) {
            if (this.name === 'snapshots') throw new DOMException('injected delete failure', 'QuotaExceededError');
            return remove.apply(this, args);
        };
        try { await rejects(() => store.retireLegacySnapshot({ expectedHead: current }), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.delete = remove; }
        check(await count('snapshots', 'main') === 1 && await count('readers') === 1, 'retire failure leaked a reader or removed main');
        console.log('PASS failed read, cancellation and atomic deletion failure preserve main');

        const contender = await patch([{ op: 'set', path: ['settings', 'label'], value: 'concurrent save' }], false, false);
        let publication;
        IDBObjectStore.prototype.get = function(...args) {
            if (this.name === 'chunks' && !publication) publication = contender.publish();
            return get.apply(this, args);
        };
        try { await rejects(() => store.retireLegacySnapshot({ expectedHead: current }), 'STORAGE_CONFLICT'); }
        finally { IDBObjectStore.prototype.get = get; }
        current = await publication;
        check(await count('snapshots', 'main') === 1, 'concurrent save bypassed legacy removal CAS');
        // Guard against cloning main, whole tables, or serializing large text.
        const all = IDBObjectStore.prototype.getAll, stringify = JSON.stringify;
        IDBObjectStore.prototype.get = function(...args) {
            if (this.name === 'snapshots') throw Error('maintenance read legacy value');
            return get.apply(this, args);
        };
        IDBObjectStore.prototype.getAll = function() { throw Error('maintenance read whole table'); };
        JSON.stringify = function(value, ...args) {
            if (typeof value === 'string' && value.length > 65536) throw Error('maintenance serialized whole body');
            return stringify.call(this, value, ...args);
        };
        let retirement;
        try {
            retirement = await store.retireLegacySnapshot({ expectedHead: current });
            check(retirement.removed && retirement.verifiedBytes > 1024 * 1024, 'legacy retirement did not verify stored records');
            const repeated = await store.retireLegacySnapshot({ expectedHead: current });
            check(!repeated.removed && repeated.verifiedRecords === 0 && repeated.verifiedBytes === 0, 'retired main triggered another full verification');
            check(!(await store.migrateLegacySnapshot()).legacyRetained, 'migration reports removed legacy as retained');
            await oldReader.close();
            const cleaned = await store.collectObsoleteGenerations({ expectedHead: current });
            // The migrated head goes too, now that nothing inherits it.
            check(cleaned.collected === 5 && !cleaned.retainedReaders && !cleaned.retainedDependencies, 'obsolete chain did not drain: ' + JSON.stringify(cleaned));
        } finally { IDBObjectStore.prototype.get = get; IDBObjectStore.prototype.getAll = all; JSON.stringify = stringify; }
        check(await count('snapshots', 'main') === 0 && await count('snapshots', 'other') === 1, 'retirement touched unrelated snapshot key');
        await privateStage.discard();
        check(await count('generations') === 1 && await count('readers') === 0, 'history collection left garbage');
        for (const chunk of await values('chunks')) check(!new TextDecoder().decode(chunk).includes(secret), 'removed key remains in retained chunks');
        check(!(await store.collectObsoleteGenerations({ expectedHead: current })).collected, 'collector not idempotent');
        raw.close(); await store.close();
        return { retired: retirement.removed, verifiedBytes: retirement.verifiedBytes, commitId: current.commitId };
    });
    assert.equal(result.retired, true); assert.ok(result.verifiedBytes > 1024 * 1024);
    await page.evaluate(async () => {
        const { openOwnedRecordStore } = await import('/record-store-owner.mjs');
        const store = await openOwnedRecordStore({ databaseName: 'retention-gc-races' });
        const base = await store.createStaging({ expectedHead: null }); await base.seal({ records: 0, bytes: 0 });
        const baseHead = await base.publish(), pin = await store.openReader(baseHead);
        const child = await store.createStaging({ expectedHead: baseHead, baseReader: pin });
        await child.seal({ records: 0, bytes: 0 }); const childHead = await child.publish(); await pin.close();
        const held = await store.collectObsoleteGenerations({ expectedHead: childHead });
        if (held.collected || held.retainedDependencies !== 1) throw Error('Active ancestor was collected');
        const fresh = await store.createStaging({ expectedHead: childHead }); await fresh.seal({ records: 0, bytes: 0 });
        const cursor = IDBObjectStore.prototype.openCursor, remove = IDBObjectStore.prototype.delete;
        let publication, conflict;
        IDBObjectStore.prototype.openCursor = function(...args) {
            if (this.name === 'generations' && !publication) publication = fresh.publish();
            return cursor.apply(this, args);
        };
        try { await store.collectObsoleteGenerations({ expectedHead: childHead }); } catch (e) { conflict = e.code; }
        finally { IDBObjectStore.prototype.openCursor = cursor; }
        const current = await publication;
        if (conflict !== 'STORAGE_CONFLICT' || (await store.readHead()).commitId !== current.commitId) throw Error('Maintenance ignored concurrent publication');
        let failed;
        IDBObjectStore.prototype.delete = function(...args) {
            if (this.name === 'generations') throw new DOMException('cleanup failed', 'QuotaExceededError');
            return remove.apply(this, args);
        };
        try { await store.collectObsoleteGenerations({ expectedHead: current }); } catch (e) { failed = e.name; }
        finally { IDBObjectStore.prototype.delete = remove; }
        if (failed !== 'QuotaExceededError') throw Error('Cleanup fault not exercised');
        const retried = await store.collectObsoleteGenerations({ expectedHead: current });
        if (retried.collected !== 1 || retried.retainedDependencies || retried.retainedReaders) throw Error('Interrupted chain cleanup did not resume');
        const reader = await store.openReader(current); await reader.close(); await store.close();
    });
    await page.close(); page = await context.newPage(); await page.goto(origin);
    await page.evaluate(async expected => {
        const { openOwnedRecordStore } = await import('/record-store-owner.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const store = await openOwnedRecordStore({ databaseName: 'record-retention' });
        const migration = await store.migrateLegacySnapshot();
        if (migration.status !== 'current' || migration.legacyRetained || migration.head.commitId !== expected.commitId) throw Error('retired main changed startup');
        const snapshot = await openRecordSnapshot(store), data = await snapshot.read(snapshot.root);
        const message = data.conversations.c.messages[0], body = '正文和版本😀'.repeat(40000);
        if (message.content !== body || message.responseVersions[0].message.content !== body || data.settings.apiKey !== undefined || data.settings.saveApiKey !== false) throw Error('active content changed after collection');
        await snapshot.close(); await store.close();
    }, result);
    console.log('Record retention: legacy verification/CAS/removal, pinned ancestry, secret copies, bounded IO and restart passed', JSON.stringify(result));
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

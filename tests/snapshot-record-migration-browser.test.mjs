import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'snapshot-record-migration'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Snapshot record migration</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    let page = await context.newPage(); await page.goto(origin);
    const first = await page.evaluate(async () => {
        const { openSnapshotRecordStore: open } = await import('/snapshot-record-migration.mjs');
        const { createJsonRecordTreeReader } = await import('/json-record-tree.mjs');
        const check = (value, message) => { if (!value) throw Error(message); };
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        async function raw(name, version) {
            const req = indexedDB.open(name, version);
            req.onupgradeneeded = () => {
                const snapshots = req.result.createObjectStore('snapshots');
                if (version === 2) snapshots.createIndex('storage-meta-v1', ['storageMeta.storageMetaVersion', 'storageMeta.generationId', 'storageMeta.revision', 'storageMeta.writerId', 'storageMeta.commitId']);
            };
            return request(req);
        }
        async function write(db, value) {
            return new Promise((resolve, reject) => {
                const tx = db.transaction('snapshots', 'readwrite'); tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error);
                tx.objectStore('snapshots').put(value, 'main');
            });
        }
        async function rejects(fn, name) { let found; try { await fn(); } catch (error) { found = typeof error.code === 'string' ? error.code : error.name; } check(found === name, 'Expected ' + name + ', got ' + found); }
        const small = { conversations: { c: { id: 'c', messages: [{ id: 'u', role: 'user', content: '你好😀', mvuSnapshot: { discard: true } }] } },
            conversationOrder: ['c'], settings: { apiKey: 'synthetic-key', saveApiKey: true }, characters: {}, worldBooks: {}, lastSaved: 123 };
        const meta = { storageMetaVersion: 1, generationId: 'legacy', revision: 5, writerId: 'tab', commitId: 'old' };
        for (const version of [1, 2]) {
            const name = 'migration-v' + version, db = await raw(name, version);
            const value = version === 1 ? small : { data: small, storageMeta: meta, byteSize: 12 };
            await write(db, value); db.close();
            const store = await open({ databaseName: name });
            check(store.schemaVersion === 3, 'not schema 3');
            const phases = [];
            const result = await store.migrateLegacySnapshot({ onProgress: async info => {
                phases.push(info.phase); check(await store.readHead() === null, 'published before ready');
            } });
            check(result.status === 'migrated' && result.legacyRetained, 'migration status');
            check(phases.join() === 'read-legacy,ready', 'progress ordering');
            const reader = await store.openReader(), tree = createJsonRecordTreeReader(reader);
            const data = await tree.materialize(await tree.root());
            check(data.conversations.c.messages[0].content === '你好😀' && !('mvuSnapshot' in data.conversations.c.messages[0]), 'migration data/sanitization');
            check(data.settings.apiKey === 'synthetic-key', 'migration changed key consent');
            check(version === 1 ? !data.storageCommit : data.storageCommit.commitId === 'old', 'legacy metadata lost');
            const preserved = await raw(name);
            check(JSON.stringify(await request(preserved.transaction('snapshots').objectStore('snapshots').get('main'))) === JSON.stringify(value), 'legacy main modified');
            preserved.close();
            const get = IDBObjectStore.prototype.get;
            IDBObjectStore.prototype.get = function(key) { if (this.name === 'snapshots' && key === 'main') throw Error('Stale main read'); return get.call(this, key); };
            try { check((await store.migrateLegacySnapshot()).status === 'current', 'current head not reused'); }
            finally { IDBObjectStore.prototype.get = get; }
            await reader.close(); store.close();
            await rejects(() => raw(name, version), 'VersionError');
        }
        const blocked = await raw('migration-blocked', 2); await write(blocked, small);
        await rejects(() => open({ databaseName: 'migration-blocked' }), 'RECORD_BLOCKED'); blocked.close();
        const unchanged = await raw('migration-blocked'); check(unchanged.version === 2, 'rejected upgrade ran later'); unchanged.close();
        const empty = await open({ databaseName: 'migration-empty' }); check((await empty.migrateLegacySnapshot()).status === 'empty', 'new DB invented snapshot'); empty.close();
        const invalid = await raw('migration-invalid', 1); await write(invalid, { unrelated: true }); invalid.close();
        const invalidStore = await open({ databaseName: 'migration-invalid' });
        await rejects(() => invalidStore.migrateLegacySnapshot(), 'RECORD_LEGACY_INVALID'); check(await invalidStore.readHead() === null, 'invalid legacy published'); invalidStore.close();
        const arrayDb = await raw('migration-array', 1); await write(arrayDb, { conversations: [{ id: 'array', messages: [] }] }); arrayDb.close();
        const arrayStore = await open({ databaseName: 'migration-array' });
        await rejects(() => arrayStore.migrateLegacySnapshot(), 'RECORD_LEGACY_INVALID'); check(await arrayStore.readHead() === null, 'unsupported array snapshot published'); arrayStore.close();
        const failures = await raw('migration-failures', 2); await write(failures, { data: small, storageMeta: meta }); failures.close();
        const failedStore = await open({ databaseName: 'migration-failures' });
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'payloads') throw new DOMException('Injected disk full', 'QuotaExceededError'); return add.apply(this, args); };
        try { await rejects(() => failedStore.migrateLegacySnapshot(), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.add = add; }
        check(await failedStore.readHead() === null, 'quota failure published');
        const controller = new AbortController();
        await rejects(() => failedStore.migrateLegacySnapshot({ signal: controller.signal, onProgress: ({ phase }) => { if (phase === 'ready') controller.abort(); } }), 'AbortError');
        check(await failedStore.readHead() === null, 'ready cancellation published');
        const inspected = await raw('migration-failures');
        check(await request(inspected.transaction('generations').objectStore('generations').count()) === 0, 'failed migration leaked owned staging'); inspected.close();
        check((await failedStore.migrateLegacySnapshot()).status === 'migrated', 'migration retry failed'); failedStore.close();
        // Both connections can read old main, but only one may publish against null.
        const raceDb = await raw('migration-race', 2); await write(raceDb, small); raceDb.close();
        const a = await open({ databaseName: 'migration-race' }), b = await open({ databaseName: 'migration-race' });
        let arrived = 0, release; const gate = new Promise(resolve => { release = resolve; });
        const ready = async ({ phase }) => { if (phase === 'ready') { if (++arrived === 2) release(); await gate; } };
        const race = await Promise.allSettled([a.migrateLegacySnapshot({ onProgress: ready }), b.migrateLegacySnapshot({ onProgress: ready })]);
        check(race.filter(result => result.status === 'fulfilled').length === 1 && race.some(result => result.reason?.code === 'STORAGE_CONFLICT'), 'concurrent migrations both published'); a.close(); b.close();
        // Leave a real page-owned migration suspended immediately before publish.
        const interrupted = await raw('migration-interrupted', 2); await write(interrupted, small); interrupted.close();
        window.migrationStore = await open({ databaseName: 'migration-interrupted' });
        window.pendingMigration = window.migrationStore.migrateLegacySnapshot({ onProgress: async ({ phase }) => {
            if (phase === 'ready') { window.migrationReady = true; await new Promise(() => {}); }
        } });
        return { versions: 2, failures: true, conflict: true };
    });
    assert.deepEqual(first, { versions: 2, failures: true, conflict: true });
    await page.waitForFunction(() => window.migrationReady === true); await page.close();
    page = await context.newPage(); await page.goto(origin);
    const resumed = await page.evaluate(async () => {
        const { openSnapshotRecordStore } = await import('/snapshot-record-migration.mjs');
        const store = await openSnapshotRecordStore({ databaseName: 'migration-interrupted' });
        if (await store.readHead() !== null) throw Error('Interrupted preparation published');
        const result = await store.migrateLegacySnapshot(); store.close(); return result.status;
    });
    assert.equal(resumed, 'migrated');
    const large = await page.evaluate(async () => {
        const { openSnapshotRecordStore } = await import('/snapshot-record-migration.mjs');
        const { createJsonRecordTreeReader } = await import('/json-record-tree.mjs');
        const body = '备'.repeat(8 * 1024 * 1024) + '😀';
        const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))).map(n => n.toString(16).padStart(2, '0')).join('');
        const expected = await digest(body);
        const database = await new Promise((resolve, reject) => {
            const req = indexedDB.open('migration-large', 2); req.onupgradeneeded = () => req.result.createObjectStore('snapshots');
            req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
        });
        await new Promise((resolve, reject) => {
            const tx = database.transaction('snapshots', 'readwrite'); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
            tx.objectStore('snapshots').put({ data: { conversations: { big: { id: 'big', messages: [{ id: 'a', role: 'assistant', content: body,
                responseVersions: [{ id: 'version', message: { id: 'a', role: 'assistant', content: body } }], activeResponseVersion: 0 }] } },
                conversationOrder: ['big'], settings: {}, lastSaved: 123 } }, 'main');
        });
        database.close();
        const store = await openSnapshotRecordStore({ databaseName: 'migration-large' });
        const migration = await store.migrateLegacySnapshot(); store.close();
        const reopened = await openSnapshotRecordStore({ databaseName: 'migration-large' });
        const reader = await reopened.openReader(), tree = createJsonRecordTreeReader(reader), root = await tree.root();
        let budgetError;
        try { await tree.materialize(root); } catch (error) { budgetError = error.code; }
        if (budgetError !== 'RECORD_READ_BUDGET') throw Error('Whole-snapshot default budget was bypassed');
        const conversations = await tree.get(root, 'conversations'), conv = await tree.get(conversations, 'big');
        const messages = await tree.get(conv, 'messages'), message = await tree.get(messages, 0);
        const versions = await tree.get(message, 'responseVersions'), version = await tree.get(versions, 0), snapshot = await tree.get(version, 'message');
        // Bounded test oracle only: product readers must load the requested field.
        for (const node of [message, snapshot]) {
            const text = await tree.materialize(await tree.get(node, 'content'), { maxBytes: 32 * 1024 * 1024 });
            if (await digest(text) !== expected) throw Error('Migrated body/version hash changed');
        }
        await reader.close(); reopened.close(); return { bytes: migration.bytes, hashes: 2 };
    });
    assert.ok(large.bytes > 48 * 1024 * 1024); assert.equal(large.hashes, 2);
    console.log('Snapshot schema 1/2 -> 3: retained main, sanitized streaming migration, no stale main reads, old-version rejection, blocked upgrade, quota/abort/retry, CAS race and real page interruption passed');
    console.log('Legacy 24 MiB body + 24 MiB version preserved across reopen; whole-snapshot materialization rejected by default budget');
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

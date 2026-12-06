import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve(import.meta.dirname, '..');
const rawHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const initTail = '\r\n});\r\n\r\n})();\r\n</script>\r\n</body>';
assert.ok(rawHtml.includes(initTail), 'Expected init tail marker in index.html');
const html = rawHtml.replace(
    initTail,
    '\r\n}).finally(function() { window.__rollbackInitDone = true; });' +
    '\r\nwindow.__rollbackTest = { state, IDBStorage, OPFSStorage, StorageService, persistState, renderAll, openReplyHistory, shouldRefuseEmptySnapshotWrite, refreshRetainedRollbackUI, updateStorageInfo, getRollbackFlags: function() { return { rollbackReady, rollbackLoadFailed }; } };' +
    '\r\n\r\n})();\r\n</script>\r\n</body>'
);

const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/') {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><title>Storage tests</title>');
        return;
    }
    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end();
        return;
    }
    res.setHeader('Content-Type', /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream');
    res.end(pathname === '/index.html' ? html : fs.readFileSync(file));
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });

function installOverlayObserverScript() {
    window.__sawRollbackOverlay = false;
    const inspectNode = node => {
        if (!node || node.nodeType !== 1) return false;
        if (node.id === 'storageRollbackOverlay') return true;
        return typeof node.querySelector === 'function' && !!node.querySelector('#storageRollbackOverlay');
    };
    const obs = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (inspectNode(node)) {
                    window.__sawRollbackOverlay = true;
                    return;
                }
            }
        }
    });
    obs.observe(document, { childList: true, subtree: true });
}

async function createAppContext(options = {}) {
    const context = await browser.newContext({ acceptDownloads: true, ...options });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.addInitScript(installOverlayObserverScript);
    return { context, page, pageErrors };
}

async function waitForInitDone(page, timeout = 60000) {
    await page.waitForFunction(() => window.__rollbackInitDone === true && !!window.__rollbackTest, null, { timeout });
}

async function waitForAppReady(page, timeout = 60000) {
    await waitForInitDone(page, timeout);
    await page.waitForFunction(() => !document.getElementById('storageRollbackOverlay'), null, { timeout });
}

async function suppressFirstRunPrompts(page) {
    await page.evaluate(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
}

async function seedV3Database(page, data, { dbName = 'OpenTavernSnapshotDB', legacyMain = { data: { conversations: { obsolete: { messages: [] } } } }, generations = null } = {}) {
    await page.goto(origin);
    const result = await page.evaluate(async ({ dbName, data, legacyMain, generations }) => {
        const base = '/src/storage-rollback/';
        const { createRecordGenerationTables, connectRecordGenerationStore } = await import(base + 'record-generation-store.mjs');
        const { stageJsonRecordTree } = await import(base + 'json-record-tree.mjs');
        const { createFullBackupByteStream } = await import(base + 'full-backup-stream.mjs');
        const req = indexedDB.open(dbName, 3);
        req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains('snapshots')) req.result.createObjectStore('snapshots');
            createRecordGenerationTables(req.result);
        };
        const db = await new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        if (legacyMain !== null) {
            await new Promise((resolve, reject) => {
                const tx = db.transaction('snapshots', 'readwrite');
                tx.oncomplete = resolve;
                tx.onerror = tx.onabort = () => reject(tx.error);
                tx.objectStore('snapshots').put(legacyMain, 'main');
            });
        }
        const store = connectRecordGenerationStore(db);
        let expectedHead = null;
        const list = Array.isArray(generations) && generations.length ? generations : [data];
        for (const snap of list) {
            const prepared = await stageJsonRecordTree(store, createFullBackupByteStream(snap), { expectedHead });
            expectedHead = await prepared.stage.publish();
        }
        store.close();
        return expectedHead;
    }, { dbName, data, legacyMain, generations });
    await suppressFirstRunPrompts(page);
    return result;
}

async function inspectAllV3Stores(page, dbName = 'OpenTavernSnapshotDB', secretNeedle = null) {
    return page.evaluate(async ({ dbName, secretNeedle }) => {
        const req = indexedDB.open(dbName);
        const db = await new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        try {
            const storeNames = Array.from(db.objectStoreNames);
            const counts = {};
            let secretMatches = [];
            const decoder = new TextDecoder('utf-8', { fatal: false });
            const tx = db.transaction(storeNames, 'readonly');
            const reads = storeNames.map(name => new Promise((resolve, reject) => {
                const s = tx.objectStore(name);
                const cReq = s.count();
                cReq.onerror = () => reject(cReq.error);
                cReq.onsuccess = () => {
                    counts[name] = cReq.result;
                    if (!secretNeedle) { resolve(); return; }
                    const allReq = s.getAll();
                    allReq.onerror = () => reject(allReq.error);
                    allReq.onsuccess = () => {
                        for (const row of allReq.result) {
                            const text = row instanceof Uint8Array
                                ? decoder.decode(row)
                                : JSON.stringify(row);
                            if (text && text.includes(secretNeedle)) secretMatches.push(name);
                        }
                        resolve();
                    };
                };
            }));
            await Promise.all(reads);
            let main = null;
            if (storeNames.includes('snapshots')) {
                main = await new Promise((resolve, reject) => {
                    const r = db.transaction('snapshots', 'readonly').objectStore('snapshots').get('main');
                    r.onsuccess = () => resolve(r.result || null);
                    r.onerror = () => reject(r.error);
                });
            }
            if (secretNeedle) {
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    const val = localStorage.getItem(key) || '';
                    if (val.includes(secretNeedle)) secretMatches.push('localStorage:' + key);
                }
            }
            return { version: db.version, storeNames, counts, main, secretMatches };
        } finally {
            db.close();
        }
    }, { dbName, secretNeedle });
}

const baseSnapshot = {
    conversations: {
        chat: {
            id: 'chat',
            title: 'Rollback conversation',
            messages: [
                { id: 'user', role: 'user', content: '你好😀' },
                { id: 'reply', role: 'assistant', content: 'Latest reply', history: ['Old reply'], historyIndex: -1, mvu: { stat_data: { hp: 100 } } }
            ],
            variables: { stat_data: { hp: 99 } },
            custom: { preserved: true }
        }
    },
    settings: { lang: 'zh-CN', userName: 'Test', apiKey: 'synthetic-only', saveApiKey: true, presets: [{ name: 'custom', value: 7 }] },
    characters: { char: { id: 'char', name: 'Test card', avatar: 'data:image/png;base64,AA==', extensions: { scripts: [{ code: 'kept' }] } } },
    worldBooks: { book: { id: 'book', entries: [{ content: 'world entry' }] } },
    conversationOrder: ['chat'],
    worldBookOrder: ['book'],
    activeConvId: 'chat',
    lastSaved: 123,
    customRoot: ['keep me']
};

try {
    // =========================================================================
    // Part 1: Rollback core engine & storage-rollback module regression suite
    // =========================================================================
    {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(origin);
        const results = await page.evaluate(async (snapshot) => {
            const base = '/src/storage-rollback/';
            const {
                restoreLegacySnapshot: restore,
                inspectRetainedRecordStorage,
                reclaimObsoleteRecordGenerations,
                clearRetainedRecordStores,
                exportActiveRecordBackup
            } = await import(base + 'restore-legacy-snapshot.mjs');
            const { createRecordGenerationTables, connectRecordGenerationStore } = await import(base + 'record-generation-store.mjs');
            const { stageJsonRecordTree } = await import(base + 'json-record-tree.mjs');
            const { readJsonRecords } = await import(base + 'json-record-reader.mjs');
            const { createFullBackupByteStream } = await import(base + 'full-backup-stream.mjs');

            const check = (value, label) => { if (!value) throw Error(label); };
            const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            const raw = async (name, version) => {
                const req = version === undefined ? indexedDB.open(name) : indexedDB.open(name, version);
                req.onupgradeneeded = () => {
                    if (!req.result.objectStoreNames.contains('snapshots')) req.result.createObjectStore('snapshots');
                    if (version === 3) createRecordGenerationTables(req.result);
                };
                return request(req);
            };
            const write = (db, table, value, key) => new Promise((resolve, reject) => {
                const tx = db.transaction(table, 'readwrite');
                tx.oncomplete = resolve;
                tx.onerror = tx.onabort = () => reject(tx.error);
                tx.objectStore(table).put(value, key);
            });
            const read = (db, table, key) => request(db.transaction(table).objectStore(table).get(key));
            const count = (db, table) => request(db.transaction(table).objectStore(table).count());
            const seed = async (name, data = snapshot, { legacyMain = { data: { conversations: { obsolete: { messages: [] } } } }, expectedHead = null, db = null } = {}) => {
                const ownDb = !db;
                db = db || await raw(name, 3);
                if (legacyMain !== null) await write(db, 'snapshots', legacyMain, 'main');
                const store = connectRecordGenerationStore(db);
                const prepared = await stageJsonRecordTree(store, createFullBackupByteStream(data), { expectedHead });
                const head = await prepared.stage.publish();
                if (ownDb) store.close();
                return head;
            };
            const equal = (a, b, label) => check(JSON.stringify(a) === JSON.stringify(b), `${label}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
            const rejects = async (fn, code) => {
                let found;
                try { await fn(); } catch (e) { found = typeof e.code === 'string' ? e.code : e.name; }
                check(found === code, `Expected ${code}, got ${found}`);
            };
            const results = [];

            // 1. Legacy v1/v2 & fresh install
            for (const version of [1, 2]) {
                const name = 'legacy-' + version, db = await raw(name, version);
                await write(db, 'snapshots', snapshot, 'main'); db.close();
                check((await restore({ databaseName: name })).status === 'legacy', 'legacy status');
                const again = await raw(name); equal(await read(again, 'snapshots', 'main'), snapshot, 'legacy unchanged');
                check(again.version === version, 'legacy schema unchanged'); again.close(); results.push('legacy-v' + version);
            }
            check((await restore({ databaseName: 'fresh' })).status === 'legacy', 'fresh install'); results.push('fresh');

            // 2. Roundtrip + zero reader writes during normal rollback
            const head = await seed('new');
            let readerWrites = 0;
            const origPut = IDBObjectStore.prototype.put;
            const origAdd = IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.put = function(value, key) { if (this.name === 'readers') readerWrites++; return origPut.call(this, value, key); };
            IDBObjectStore.prototype.add = function(value, key) { if (this.name === 'readers') readerWrites++; return origAdd.call(this, value, key); };
            try {
                check((await restore({ databaseName: 'new' })).status === 'migrated', 'first migration');
            } finally {
                IDBObjectStore.prototype.put = origPut;
                IDBObjectStore.prototype.add = origAdd;
            }
            check(readerWrites === 0, 'zero readers writes on normal rollback');
            let db = await raw('new');
            check(await count(db, 'readers') === 0, 'readers store empty after normal rollback');
            const converted = await read(db, 'snapshots', 'main');
            for (const [key, value] of Object.entries(snapshot)) if (key !== 'lastSaved') equal(converted.data[key], value, 'full field preserved: ' + key);
            equal(await read(db, 'control', 'active'), head, 'source head retained');
            check(converted.storageMeta.generationId !== head.generationId, 'separate legacy generation');
            converted.data.conversations.chat.messages.push({ role: 'user', content: 'After rollback' });
            await write(db, 'snapshots', converted, 'main'); db.close();
            check((await restore({ databaseName: 'new' })).status === 'current', 'idempotent restart');
            db = await raw('new'); equal(await read(db, 'snapshots', 'main'), converted, 'post rollback edits preserved'); db.close();
            results.push('roundtrip-restart', 'zero-reader-pins-normal');

            // 3. Interrupted forward migration & abandoned staging cleanup
            const interrupted = await raw('interrupted', 3);
            await write(interrupted, 'snapshots', snapshot, 'main');
            interrupted.close();
            check((await restore({ databaseName: 'interrupted' })).status === 'legacy', 'interrupted forward migration');
            results.push('interrupted-forward');

            const abandonedDb = await raw('abandoned-staging', 3);
            await write(abandonedDb, 'snapshots', snapshot, 'main');
            const abStore = connectRecordGenerationStore(abandonedDb);
            const abStage = await abStore.createStaging({ expectedHead: null });
            await abStage.putRecord('json:root', [new TextEncoder().encode('{"partial":true}')]);
            await write(abandonedDb, 'readers', { generationId: abStage.generationId, ownerId: null }, 'stale-reader');
            await write(abandonedDb, 'control', 1, 'orphanScan');
            abStore.close();
            let abProgressCalls = 0;
            const abRes = await restore({ databaseName: 'abandoned-staging', onProgress() { abProgressCalls++; } });
            check(abRes.status === 'legacy' && abRes.canonical === false, 'abandoned staging returns legacy');
            check(abProgressCalls === 0, 'abandoned staging does not flash progress');
            db = await raw('abandoned-staging');
            for (const tbl of ['generations', 'entries', 'payloads', 'chunks', 'readers']) {
                check(await count(db, tbl) === 0, 'abandoned staging cleared ' + tbl);
            }
            check(await read(db, 'control', 'orphanScan') === undefined, 'abandoned orphanScan deleted');
            equal(await read(db, 'snapshots', 'main'), snapshot, 'abandoned staging preserves snapshots/main');
            db.close();
            results.push('abandoned-staging-cleanup');

            // 4. Cancel during read & publish + zero reader writes
            await seed('cancel');
            readerWrites = 0;
            IDBObjectStore.prototype.put = function(value, key) { if (this.name === 'readers') readerWrites++; return origPut.call(this, value, key); };
            IDBObjectStore.prototype.add = function(value, key) { if (this.name === 'readers') readerWrites++; return origAdd.call(this, value, key); };
            try {
                const readAbort = new AbortController();
                await rejects(() => restore({ databaseName: 'cancel', signal: readAbort.signal, onProgress(info) { if (info.phase === 'read') readAbort.abort(); } }), 'AbortError');
                const publishAbort = new AbortController();
                await rejects(() => restore({ databaseName: 'cancel', signal: publishAbort.signal, onProgress(info) { if (info.phase === 'publish') publishAbort.abort(); } }), 'AbortError');
            } finally {
                IDBObjectStore.prototype.put = origPut;
                IDBObjectStore.prototype.add = origAdd;
            }
            check(readerWrites === 0, 'zero readers writes on canceled rollback');
            db = await raw('cancel');
            check(await count(db, 'readers') === 0, 'readers store empty after cancel');
            check(!(await read(db, 'control', 'legacy-snapshot-rollback-v1')), 'cancel no marker');
            check((await read(db, 'snapshots', 'main')).data.conversations.obsolete, 'cancel keeps original');
            db.close();
            check((await restore({ databaseName: 'cancel' })).status === 'migrated', 'cancel restart');
            results.push('cancel-retry', 'zero-reader-pins-cancel');

            // 5. Atomic persistent QuotaExceededError (sets isQuotaError, no marker) + retry
            await seed('quota');
            IDBObjectStore.prototype.put = function(value, key) {
                if (this.name === 'control' && key === 'legacy-snapshot-rollback-v1') throw new DOMException('Synthetic quota failure after snapshot put', 'QuotaExceededError');
                return origPut.call(this, value, key);
            };
            let quotaErr = null;
            try {
                await restore({ databaseName: 'quota' });
            } catch (e) { quotaErr = e; } finally { IDBObjectStore.prototype.put = origPut; }
            check(quotaErr && quotaErr.name === 'QuotaExceededError' && quotaErr.isQuotaError === true, 'persistent quota error flagged isQuotaError');
            db = await raw('quota');
            check(!(await read(db, 'control', 'legacy-snapshot-rollback-v1')), 'quota no marker');
            check((await read(db, 'snapshots', 'main')).data.conversations.obsolete, 'atomic snapshot rollback');
            db.close();
            check((await restore({ databaseName: 'quota' })).status === 'migrated', 'quota retry');
            results.push('atomic-quota-retry');

            // 6. QuotaExceededError auto-reclaims obsolete non-active generations and succeeds on retry
            const qDb = await raw('quota-reclaim', 3);
            const gen1Head = await seed('quota-reclaim', {
                ...snapshot,
                conversations: { oldGen: { id: 'oldGen', title: 'Old gen', messages: [{ id: 'm0', role: 'user', content: 'OBSOLETE_GEN_PAYLOAD_' + 'x'.repeat(2048) }] } }
            }, { db: qDb });
            const gen2Head = await seed('quota-reclaim', snapshot, { expectedHead: gen1Head, legacyMain: null, db: qDb });
            // Also inject a stale unowned reader and an unowned failed staging generation
            await write(qDb, 'readers', { generationId: gen1Head.generationId, ownerId: null }, 'stale-unowned-reader');
            const staleGenId = '00000000-0000-4000-8000-000000000001';
            await write(qDb, 'generations', { generationId: staleGenId, status: 'failed', ownerId: null, dependents: 0 }, staleGenId);
            const beforeGens = await count(qDb, 'generations');
            const beforePayloads = await count(qDb, 'payloads');
            qDb.close();
            check(beforeGens === 3, 'quota-reclaim starts with 3 generations');

            let quotaHits = 0;
            const phases = [];
            IDBObjectStore.prototype.put = function(value, key) {
                if (this.name === 'control' && key === 'legacy-snapshot-rollback-v1' && quotaHits === 0) {
                    quotaHits++;
                    throw new DOMException('First publish hits quota', 'QuotaExceededError');
                }
                return origPut.call(this, value, key);
            };
            try {
                const qr = await restore({ databaseName: 'quota-reclaim', onProgress(info) { phases.push(info.phase); } });
                check(qr.status === 'migrated' && qr.canonical === true, 'quota auto-reclaim succeeds on retry');
            } finally { IDBObjectStore.prototype.put = origPut; }
            check(quotaHits === 1 && phases.includes('reclaim'), 'reclaim phase executed once after quota error');
            db = await raw('quota-reclaim');
            check(await count(db, 'generations') === 1, 'obsolete and failed generations reclaimed');
            check(await count(db, 'payloads') < beforePayloads, 'obsolete payloads swept');
            check(await count(db, 'readers') === 0, 'stale unowned reader cleared');
            equal(await read(db, 'control', 'active'), gen2Head, 'active head preserved after reclaim');
            equal((await read(db, 'snapshots', 'main')).data.conversations, snapshot.conversations, 'gen2 snapshot published after reclaim');
            db.close();
            results.push('quota-auto-reclaim');

            // 7. Corrupt payload & strict vs relaxed ROLLBACK_INVALID validation
            await seed('corrupt');
            db = await raw('corrupt');
            const tx = db.transaction('chunks', 'readwrite'); tx.objectStore('chunks').clear();
            await new Promise(resolve => { tx.oncomplete = resolve; }); db.close();
            await rejects(() => restore({ databaseName: 'corrupt' }), 'RECORD_CORRUPT');
            db = await raw('corrupt');
            check(!(await read(db, 'control', 'legacy-snapshot-rollback-v1')), 'corrupt no marker');
            check((await read(db, 'snapshots', 'main')).data.conversations.obsolete, 'corrupt keeps original');
            db.close();
            results.push('corrupt');

            await seed('invalid', { ...snapshot, conversations: { bad: { messages: 'bad' } } });
            await rejects(() => restore({ databaseName: 'invalid' }), 'ROLLBACK_INVALID');
            await seed('invalid-obj-msgs', { ...snapshot, conversations: { bad: { messages: { not: 'array' } } } });
            await rejects(() => restore({ databaseName: 'invalid-obj-msgs' }), 'ROLLBACK_INVALID');
            await seed('invalid-array-root', [1, 2, 3]);
            await rejects(() => restore({ databaseName: 'invalid-array-root' }), 'ROLLBACK_INVALID');
            await seed('invalid-scalar-root', 'plain-string-root');
            await rejects(() => restore({ databaseName: 'invalid-scalar-root' }), 'ROLLBACK_INVALID');
            await seed('invalid-settings', { conversations: {}, settings: ['bad'] });
            await rejects(() => restore({ databaseName: 'invalid-settings' }), 'ROLLBACK_INVALID');
            await seed('invalid-characters', { conversations: {}, characters: 'bad' });
            await rejects(() => restore({ databaseName: 'invalid-characters' }), 'ROLLBACK_INVALID');
            await seed('invalid-worldbooks', { conversations: {}, worldBooks: 42 });
            await rejects(() => restore({ databaseName: 'invalid-worldbooks' }), 'ROLLBACK_INVALID');
            await seed('invalid-convs-missing', { settings: {} });
            await rejects(() => restore({ databaseName: 'invalid-convs-missing' }), 'ROLLBACK_INVALID');
            results.push('invalid');

            // Relaxed valid v3 DB: missing settings, characters & worldBooks, non-normalized conversation keys & missing/null messages
            const relaxedInput = {
                conversations: {
                    'Weird Key / 中文 & 123!': { title: 'Non-normalized key' },
                    'null-msgs': { id: 'null-msgs', title: 'Null messages', messages: null },
                    'real-chat': { id: 'real-chat', messages: [{ role: 'user', content: 'ok' }] }
                }
            };
            await seed('relaxed-valid', relaxedInput);
            const relRes = await restore({ databaseName: 'relaxed-valid' });
            check(relRes.status === 'migrated' && relRes.conversations === 3, 'relaxed valid v3 migrates');
            db = await raw('relaxed-valid');
            const relMain = (await read(db, 'snapshots', 'main')).data;
            equal(relMain.settings, {}, 'missing settings defaulted to {}');
            equal(relMain.characters, {}, 'missing characters defaulted to {}');
            equal(relMain.worldBooks, {}, 'missing worldBooks defaulted to {}');
            equal(relMain.conversations, relaxedInput.conversations, 'non-normalized conversation keys preserved');
            db.close();
            await seed('relaxed-null-sections', { conversations: {}, settings: null, characters: null, worldBooks: null });
            check((await restore({ databaseName: 'relaxed-null-sections' })).status === 'migrated', 'null sections defaulted');
            db = await raw('relaxed-null-sections');
            const relNullMain = (await read(db, 'snapshots', 'main')).data;
            equal(relNullMain.settings, {}, 'null settings defaulted to {}');
            equal(relNullMain.characters, {}, 'null characters defaulted to {}');
            equal(relNullMain.worldBooks, {}, 'null worldBooks defaulted to {}');
            db.close();
            results.push('relaxed-validation');

            // 8. Race, two-tabs, changed-after-rollback
            await seed('race');
            await rejects(() => restore({ databaseName: 'race', async onProgress(info) {
                if (info.phase !== 'publish') return;
                const d = await raw('race'); const current = await read(d, 'control', 'active'); current.revision++;
                await write(d, 'control', current, 'active'); d.close();
            } }), 'ROLLBACK_CONFLICT');
            results.push('head-race');

            await seed('concurrent');
            const pair = await Promise.all([restore({ databaseName: 'concurrent' }), restore({ databaseName: 'concurrent' })]);
            check(pair.filter(x => x.status === 'migrated').length === 1, 'only one publisher');
            results.push('two-tabs');

            db = await raw('new'); const changed = { ...head, revision: head.revision + 1 }; await write(db, 'control', changed, 'active'); db.close();
            await rejects(() => restore({ databaseName: 'new' }), 'ROLLBACK_CONFLICT');
            results.push('changed-after-rollback');

            // 9. Over-8MiB scalar
            const large = structuredClone(snapshot); large.characters.char.avatar = 'x'.repeat(9 * 1024 * 1024);
            await seed('large', large);
            check((await restore({ databaseName: 'large' })).status === 'migrated', 'large restore');
            db = await raw('large'); check((await read(db, 'snapshots', 'main')).data.characters.char.avatar === large.characters.char.avatar, 'large scalar preserved'); db.close();
            results.push('over-8MiB');

            // 10. Real 1.2.8 / 1.2.9 / 1.2.10 release fixtures
            for (const version of ['1.2.8', '1.2.9', '1.2.10']) {
                const fixture = await (await fetch('/tests/fixtures/storage-rollback-' + version + '.json')).json();
                const name = 'release-' + version, d = await raw(name, 3);
                const decode = value => value && value.$base64 ? Uint8Array.from(atob(value.$base64), char => char.charCodeAt(0)) :
                    value && value.$words ? new Uint32Array(value.$words) : Array.isArray(value) ? value.map(decode) :
                    value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v)])) : value;
                for (const [table, rows] of Object.entries(fixture.tables)) for (const [key, value] of rows) await write(d, table, decode(value), key);
                d.close();
                check((await restore({ databaseName: name })).status === 'migrated', 'release migration ' + version);
                const after = await raw(name), conv = (await read(after, 'snapshots', 'main')).data;
                for (const [key, value] of Object.entries(fixture.expected)) if (key !== 'lastSaved') equal(conv[key], value, version + ' retained ' + key);
                after.close(); results.push('actual-' + version + '-inherited-range');
            }

            // 11. Unpacked 1.2.8 multi-record DB (with inherited generation + shadowing, no packs) verifies fast prefetch bounded IDB tx count
            const unpackedSnap1 = {
                conversations: {
                    chatA: {
                        id: 'chatA',
                        title: 'Unpacked 1.2.8 Chat',
                        messages: Array.from({ length: 160 }, (_, idx) => ({
                            id: 'm' + idx,
                            role: idx % 2 === 0 ? 'user' : 'assistant',
                            content: `Unpacked message #${idx} 你好`
                        }))
                    }
                },
                settings: { lang: 'zh-CN', userName: 'UnpackedUser' },
                characters: { c1: { id: 'c1', name: 'Card 1' } },
                worldBooks: { wb1: { id: 'wb1', entries: [{ content: 'WB entry' }] } },
                conversationOrder: ['chatA'],
                activeConvId: 'chatA'
            };
            const stageUnpacked = async (store, data, expectedHead = null) => {
                const enc = new TextEncoder();
                const stage = await store.createStaging({ expectedHead });
                let seq = 0, records = 0, bytes = 0;
                const nextNode = () => `json:${String(++seq).padStart(16, '0')}`;
                const edgeKey = (node, n) => `${node}/edge:${String(n).padStart(16, '0')}`;
                const put = async (key, chunks) => {
                    const info = await stage.putRecord(key, chunks);
                    records++; bytes += info.bytes;
                };
                const sink = {
                    beginContainer(kind) { return { kind, node: nextNode(), count: 0 }; },
                    async append(handle, key, child) {
                        await put(edgeKey(handle.node, handle.count++), [enc.encode(JSON.stringify({ key, child }))]);
                    },
                    async endContainer(handle, cnt) {
                        await put(handle.node, [enc.encode(JSON.stringify({ kind: handle.kind, count: cnt }))]);
                        return { node: handle.node, kind: handle.kind };
                    },
                    async scalar(chunks) {
                        const node = nextNode();
                        await put(node, chunks);
                        return { node, kind: 'scalar' };
                    }
                };
                const root = await readJsonRecords(createFullBackupByteStream(data), sink);
                await put('json:root', [enc.encode(JSON.stringify({ format: 1, root }))]);
                await stage.seal({ records, bytes });
                const h = await stage.publish();
                return { head: h, records };
            };
            const uDb = await raw('unpacked-128', 3);
            const uStore = connectRecordGenerationStore(uDb);
            const uGen1 = await stageUnpacked(uStore, unpackedSnap1, null);
            // Inherit Gen 1 into Gen 2 and overwrite one scalar record so prefetch ancestor-shadowing is exercised
            const uBaseReader = await uStore.openReader(uGen1.head);
            const { createJsonRecordTreeReader } = await import(base + 'json-record-tree.mjs');
            const uTree = createJsonRecordTreeReader(uBaseReader);
            const uRoot = await uTree.root();
            const uSettingsRef = await uTree.get(uRoot, 'settings');
            const uUserNameRef = await uTree.get(uSettingsRef, 'userName');
            const uStage2 = await uStore.createStaging({ expectedHead: uGen1.head, baseReader: uBaseReader });
            const enc = new TextEncoder();
            const shadowInfo = await uStage2.putRecord(uUserNameRef.node, [enc.encode(JSON.stringify('ShadowedUser'))]);
            await uStage2.seal({ records: 1, bytes: shadowInfo.bytes });
            const uStage2Head = await uStage2.publish();
            await uBaseReader.close();
            // Also strip keyBloom on Gen 2 to confirm prefetch shadowing works without a bloom filter
            const gen2Row = await read(uDb, 'generations', uStage2Head.generationId);
            await write(uDb, 'generations', { ...gen2Row, keyBloom: null }, uStage2Head.generationId);
            uStore.close();
            check(uGen1.records > 1000, 'unpacked 1.2.8 fixture has > 1000 individual records');

            let txCount = 0;
            const origTx = IDBDatabase.prototype.transaction;
            IDBDatabase.prototype.transaction = function(...args) { txCount++; return origTx.apply(this, args); };
            try {
                const uRes = await restore({ databaseName: 'unpacked-128' });
                check(uRes.status === 'migrated', 'unpacked 1.2.8 restores');
            } finally {
                IDBDatabase.prototype.transaction = origTx;
            }
            check(txCount < 40, `expected bounded IDB tx count < 40 for ${uGen1.records} unpacked records, got ${txCount}`);
            db = await raw('unpacked-128');
            const uConverted = (await read(db, 'snapshots', 'main')).data;
            check(uConverted.settings.userName === 'ShadowedUser', 'prefetch ancestor shadowing respected');
            equal(uConverted.conversations, unpackedSnap1.conversations, 'all 160 unpacked messages preserved');
            db.close();
            results.push(`unpacked-128-prefetch(${uGen1.records}rec/${txCount}tx)`);

            // 12. clearRetainedRecordStores safety guard (allowWithoutMain: false fails without snapshots/main)
            await seed('no-main-guard', snapshot, { legacyMain: null });
            await rejects(() => clearRetainedRecordStores({ databaseName: 'no-main-guard', allowWithoutMain: false }), 'ROLLBACK_NO_LEGACY_MAIN');
            const beforeGuard = await inspectRetainedRecordStorage({ databaseName: 'no-main-guard' });
            check(beforeGuard.hasRetainedRecords === true && beforeGuard.hasLegacyMain === false, 'failed clearRetainedRecordStores kept v3 data intact');
            const allowClear = await clearRetainedRecordStores({ databaseName: 'no-main-guard', allowWithoutMain: true });
            check(allowClear.cleared === true, 'allowWithoutMain: true clears v3 data');
            const afterGuard = await inspectRetainedRecordStorage({ databaseName: 'no-main-guard' });
            check(afterGuard.hasRetainedRecords === false && afterGuard.generationCount === 0 && afterGuard.chunkCount === 0, 'retained records cleared');
            results.push('clear-retained-guard');

            // 13. exportActiveRecordBackup 2-pass byte-identical streaming + zero reader pins
            await seed('export-stream', snapshot);
            readerWrites = 0;
            IDBObjectStore.prototype.put = function(value, key) { if (this.name === 'readers') readerWrites++; return origPut.call(this, value, key); };
            IDBObjectStore.prototype.add = function(value, key) { if (this.name === 'readers') readerWrites++; return origAdd.call(this, value, key); };
            let measured, exported, offsets = [], chunks = [];
            try {
                measured = await exportActiveRecordBackup({ databaseName: 'export-stream', measureOnly: true, chunkBytes: 128 });
                exported = await exportActiveRecordBackup({
                    databaseName: 'export-stream',
                    measureOnly: false,
                    chunkBytes: 128,
                    writeChunk(chunk, offset) {
                        offsets.push(offset);
                        chunks.push(chunk.slice());
                    }
                });
            } finally {
                IDBObjectStore.prototype.put = origPut;
                IDBObjectStore.prototype.add = origAdd;
            }
            check(readerWrites === 0, 'exportActiveRecordBackup writes zero reader rows');
            check(measured.totalBytes === exported.totalBytes && measured.totalBytes > 128, '2-pass export exact totalBytes');
            check(chunks.length >= 2, 'export streamed multiple chunks');
            let expectedOff = 0;
            const joined = new Uint8Array(exported.totalBytes);
            for (let i = 0; i < chunks.length; i++) {
                check(offsets[i] === expectedOff, 'contiguous export offsets');
                joined.set(chunks[i], expectedOff);
                expectedOff += chunks[i].byteLength;
            }
            const exportedText = new TextDecoder().decode(joined);
            check(exportedText.startsWith('{"type":"opentavern-full-export",'), 'streamed emergency export starts with opentavern-full-export header for >50 MiB low-peak re-import');
            const parsedExport = JSON.parse(exportedText);
            equal(parsedExport, { type: 'opentavern-full-export', ...snapshot }, 'streamed export JSON matches original snapshot with full-export header');
            results.push('export-stream-2pass');

            // 14. indexedDB undefined & indexedDB.open failure
            const idbDesc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB') || Object.getOwnPropertyDescriptor(Window.prototype, 'indexedDB');
            Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
            try {
                const noIdb = await restore({ databaseName: 'any' });
                check(noIdb.status === 'legacy' && noIdb.canonical === false && noIdb.reason === 'indexeddb-unavailable', 'indexedDB undefined degrades cleanly');
                const noIdbInspect = await inspectRetainedRecordStorage({ databaseName: 'any' });
                check(noIdbInspect.available === false && noIdbInspect.hasRetainedRecords === false, 'inspect handles undefined indexedDB');
                const noIdbReclaim = await reclaimObsoleteRecordGenerations({ databaseName: 'any' });
                check(noIdbReclaim.reclaimedGenerations === 0 && noIdbReclaim.sweptPayloads === 0, 'reclaim handles undefined indexedDB');
                const noIdbClear = await clearRetainedRecordStores({ databaseName: 'any' });
                check(noIdbClear.cleared === false, 'clear handles undefined indexedDB');
            } finally {
                if (idbDesc) Object.defineProperty(globalThis, 'indexedDB', idbDesc);
            }
            const origOpen = indexedDB.open;
            indexedDB.open = function() { throw new DOMException('IDB disabled', 'SecurityError'); };
            try {
                await rejects(() => restore({ databaseName: 'any' }), 'ROLLBACK_IDB_OPEN_FAILED');
            } finally {
                indexedDB.open = origOpen;
            }
            indexedDB.open = function() {
                const fake = {};
                queueMicrotask(() => {
                    fake.error = new DOMException('Open async failure', 'UnknownError');
                    if (typeof fake.onerror === 'function') fake.onerror({ preventDefault() {} });
                });
                return fake;
            };
            try {
                await rejects(() => restore({ databaseName: 'any' }), 'ROLLBACK_IDB_OPEN_FAILED');
            } finally {
                indexedDB.open = origOpen;
            }
            results.push('idb-unavailable-and-open-failed');

            return results;
        }, baseSnapshot);
        console.log('Migration cases:', results.join(', '));
        await context.close();
    }

    // =========================================================================
    // Part 2: Clean 1.2.7 & fresh cold starts do NOT flash #storageRollbackOverlay
    //         and StorageService._lastInspection.backends does not retain .data
    // =========================================================================
    {
        // 2a. Fresh install
        const { context, page, pageErrors } = await createAppContext();
        await page.goto(origin);
        await suppressFirstRunPrompts(page);
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const freshInfo = await page.evaluate(() => ({
            sawOverlay: window.__sawRollbackOverlay,
            armed: __rollbackTest.StorageService._savesArmed,
            backends: __rollbackTest.StorageService._lastInspection?.backends || [],
            hasAnyDataProp: (__rollbackTest.StorageService._lastInspection?.backends || []).some(b => b && Object.prototype.hasOwnProperty.call(b, 'data'))
        }));
        assert.equal(freshInfo.sawOverlay, false, 'Fresh cold start must not flash rollback overlay');
        assert.equal(freshInfo.armed, true, 'Fresh install saves armed');
        assert.ok(freshInfo.backends.length > 0, 'Inspection recorded backends');
        assert.equal(freshInfo.hasAnyDataProp, false, '_lastInspection.backends must not retain .data');
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    {
        // 2b. Clean 1.2.7 (v1) install
        const { context, page, pageErrors } = await createAppContext();
        await page.goto(origin);
        await suppressFirstRunPrompts(page);
        await page.evaluate(async (snap) => {
            const req = indexedDB.open('OpenTavernSnapshotDB', 1);
            req.onupgradeneeded = () => { req.result.createObjectStore('snapshots'); };
            const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            await new Promise((resolve, reject) => {
                const tx = db.transaction('snapshots', 'readwrite');
                tx.oncomplete = resolve;
                tx.onerror = tx.onabort = () => reject(tx.error);
                tx.objectStore('snapshots').put({ data: snap, lastSaved: Date.now() }, 'main');
            });
            db.close();
        }, baseSnapshot);
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const legacyInfo = await page.evaluate(() => ({
            sawOverlay: window.__sawRollbackOverlay,
            keys: Object.keys(__rollbackTest.state.conversations),
            armed: __rollbackTest.StorageService._savesArmed,
            hasAnyDataProp: (__rollbackTest.StorageService._lastInspection?.backends || []).some(b => b && Object.prototype.hasOwnProperty.call(b, 'data'))
        }));
        assert.equal(legacyInfo.sawOverlay, false, 'Clean 1.2.7 cold start must not flash rollback overlay');
        assert.deepEqual(legacyInfo.keys, ['chat']);
        assert.equal(legacyInfo.armed, true);
        assert.equal(legacyInfo.hasAnyDataProp, false, '_lastInspection.backends must not retain .data');
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    // =========================================================================
    // Part 3: Full app rollback, stale mirror, save/restart, no cold flash on
    //         already-rolled-back restart, routine first boot keeps v3 backup,
    //         canonical read failure, and _lastInspection.backends omits .data
    // =========================================================================
    {
        const { context, page, pageErrors } = await createAppContext();
        await seedV3Database(page, baseSnapshot);
        await page.evaluate((snap) => {
            localStorage.setItem('opentavern-data-v1', JSON.stringify({
                ...snap,
                lastSaved: Date.now() + 999999,
                conversations: { staleMirror: { id: 'staleMirror', messages: [] } }
            }));
        }, baseSnapshot);

        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const boot = await page.evaluate(async () => ({
            sawOverlayDuringMigration: window.__sawRollbackOverlay,
            keys: Object.keys(__rollbackTest.state.conversations),
            text: __rollbackTest.state.conversations.chat.messages[1].content,
            image: __rollbackTest.state.characters.char.avatar,
            armed: __rollbackTest.StorageService._savesArmed,
            saveTtsApiKey: __rollbackTest.state.settings.saveTtsApiKey,
            hasAnyDataProp: (__rollbackTest.StorageService._lastInspection?.backends || []).some(b => b && Object.prototype.hasOwnProperty.call(b, 'data')),
            retained: await window.OpenTavernRollback.inspectRetainedRecordStorage({ databaseName: 'OpenTavernSnapshotDB' })
        }));
        assert.equal(boot.sawOverlayDuringMigration, true, 'First-time v3 migration shows progress overlay then hides it');
        assert.deepEqual(boot.keys, ['chat']);
        assert.equal(boot.text, 'Latest reply');
        assert.equal(boot.armed, true);
        assert.equal(boot.image, 'data:image/png;base64,AA==');
        assert.equal(boot.hasAnyDataProp, false, '_lastInspection.backends must not retain .data');
        assert.equal(boot.saveTtsApiKey, false, 'saveTtsApiKey defaults to false');
        assert.equal(boot.retained.hasRetainedRecords, true, 'Routine first boot with default saveTtsApiKey:false must NOT delete retained v3 backup');
        assert.equal(boot.retained.hasActiveHead, true);
        assert.equal(boot.retained.hasMarker, true);

        assert.equal(await page.evaluate(async () => {
            __rollbackTest.state.conversations.chat.messages.push({ id: 'later', role: 'user', content: 'Saved after rollback' });
            return __rollbackTest.persistState(true);
        }), true);
        const retainedAfterSave = await page.evaluate(() => window.OpenTavernRollback.inspectRetainedRecordStorage({ databaseName: 'OpenTavernSnapshotDB' }));
        assert.equal(retainedAfterSave.hasRetainedRecords, true, 'Routine save with saveApiKey:true keeps retained v3 backup');

        // Already-rolled-back reload must NOT flash #storageRollbackOverlay
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const reloaded = await page.evaluate(() => ({
            sawOverlay: window.__sawRollbackOverlay,
            lastMsg: __rollbackTest.state.conversations.chat.messages.at(-1).content
        }));
        assert.equal(reloaded.sawOverlay, false, 'Already-rolled-back cold start must not flash rollback overlay');
        assert.equal(reloaded.lastMsg, 'Saved after rollback');
        assert.deepEqual(pageErrors, []);

        // Canonical read failure still blocks startup and disarms saves
        await page.addInitScript(() => {
            if (sessionStorage.getItem('test-rollback-read-failure') !== '1') return;
            const get = IDBObjectStore.prototype.get;
            IDBObjectStore.prototype.get = function(key) {
                if (this.name === 'snapshots' && key === 'main') throw Error('Synthetic canonical read failure');
                return get.call(this, key);
            };
        });
        await page.evaluate(() => sessionStorage.setItem('test-rollback-read-failure', '1'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.getElementById('storageRollbackOverlay')?.textContent.includes('主存档暂时无法读取'));
        assert.equal(await page.evaluate(() => __rollbackTest.StorageService._savesArmed), false);
        await page.evaluate(() => sessionStorage.removeItem('test-rollback-read-failure'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        assert.equal(await page.evaluate(() => __rollbackTest.state.conversations.chat.messages.at(-1).content), 'Saved after rollback');
        assert.equal(await page.evaluate(() => window.__sawRollbackOverlay), false);
        await context.close();
    }

    // =========================================================================
    // Part 4: scrubFallbackSecrets() clears retained v3 stores when saveApiKey
    //         is turned off, removing old API key from all IDB stores
    // =========================================================================
    {
        const { context, page, pageErrors } = await createAppContext();
        const secretKey = 'sk-v3-secret-token-999';
        const secretSnap = structuredClone(baseSnapshot);
        secretSnap.settings.apiKey = secretKey;
        secretSnap.settings.saveApiKey = true;
        await seedV3Database(page, secretSnap);

        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        // Confirm retained v3 backup still holds secret before user disables saveApiKey
        const beforeScrub = await inspectAllV3Stores(page, 'OpenTavernSnapshotDB', secretKey);
        assert.ok(beforeScrub.counts.generations > 0 && beforeScrub.counts.chunks > 0);
        assert.ok(beforeScrub.secretMatches.includes('chunks'), 'Before opt-out, retained v3 chunks hold old API key');

        // Turn off saveApiKey and persist
        const savedAfterOptOut = await page.evaluate(async () => {
            __rollbackTest.state.settings.saveApiKey = false;
            __rollbackTest.state.settings.apiKey = '';
            return __rollbackTest.persistState(true);
        });
        assert.equal(savedAfterOptOut, true);
        const afterScrub = await inspectAllV3Stores(page, 'OpenTavernSnapshotDB', secretKey);
        for (const tbl of ['generations', 'entries', 'payloads', 'chunks', 'readers', 'control']) {
            assert.equal(afterScrub.counts[tbl], 0, `scrubFallbackSecrets must clear ${tbl}`);
        }
        assert.deepEqual(afterScrub.secretMatches, [], 'Old API key must be completely absent from IDB and localStorage');
        assert.equal(afterScrub.main?.data?.conversations?.chat?.id, 'chat', 'snapshots/main user data preserved');
        assert.equal(await page.evaluate(() => __rollbackTest.IDBStorage._rollbackCanonical), false);
        assert.deepEqual(pageErrors, []);
        await context.close();

        // Direct scrubFallbackSecrets({ saveApiKey: false, saveTtsApiKey: false }) also clears retained v3 stores
        const ctx2 = await createAppContext();
        await seedV3Database(ctx2.page, secretSnap);
        await ctx2.page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(ctx2.page);
        await ctx2.page.evaluate(() => __rollbackTest.StorageService.scrubFallbackSecrets({ saveApiKey: false, saveTtsApiKey: false }));
        const afterDirectScrub = await inspectAllV3Stores(ctx2.page, 'OpenTavernSnapshotDB', secretKey);
        for (const tbl of ['generations', 'entries', 'payloads', 'chunks', 'readers', 'control']) {
            assert.equal(afterDirectScrub.counts[tbl], 0, `direct scrubFallbackSecrets must clear ${tbl}`);
        }
        assert.equal(afterDirectScrub.main?.data?.conversations?.chat?.id, 'chat');
        assert.deepEqual(ctx2.pageErrors, []);
        await ctx2.context.close();
    }

    // =========================================================================
    // Part 5: clearAllData() wipes v3 stores + snapshots/main + clean reboot
    // =========================================================================
    {
        const { context, page, pageErrors } = await createAppContext();
        const secretKey = 'sk-clear-all-secret-777';
        const secretSnap = structuredClone(baseSnapshot);
        secretSnap.settings.apiKey = secretKey;
        secretSnap.settings.saveApiKey = true;
        await seedV3Database(page, secretSnap);

        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const clearRes = await page.evaluate(() => __rollbackTest.StorageService.clearAllData());
        assert.equal(clearRes.idb, true);
        assert.equal(clearRes.retainedRollback, true);
        assert.equal(clearRes.ls, true);

        const afterClear = await inspectAllV3Stores(page, 'OpenTavernSnapshotDB', secretKey);
        for (const tbl of ['generations', 'entries', 'payloads', 'chunks', 'readers', 'control']) {
            assert.equal(afterClear.counts[tbl], 0, `clearAllData must wipe ${tbl}`);
        }
        assert.deepEqual(afterClear.secretMatches, [], 'clearAllData must leave zero retained API keys');
        assert.deepEqual(Object.keys(afterClear.main?.data?.conversations || {}), [], 'snapshots/main conversations cleared');
        assert.equal(await page.evaluate(() => __rollbackTest.IDBStorage._rollbackCanonical), false);

        // Clean reboot after clearAllData
        await suppressFirstRunPrompts(page);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const reboot = await page.evaluate(async () => {
            const hasOldChat = !!__rollbackTest.state.conversations.chat;
            const apiKey = __rollbackTest.state.settings.apiKey || '';
            const armed = __rollbackTest.StorageService._savesArmed;
            const sawOverlay = window.__sawRollbackOverlay;
            const retained = await window.OpenTavernRollback.inspectRetainedRecordStorage({ databaseName: 'OpenTavernSnapshotDB' });
            __rollbackTest.state.conversations['fresh-after-clear'] = {
                id: 'fresh-after-clear',
                title: 'Fresh',
                messages: [{ id: 'm1', role: 'user', content: 'Brand new' }]
            };
            __rollbackTest.state.conversationOrder = ['fresh-after-clear'];
            __rollbackTest.state.activeConvId = 'fresh-after-clear';
            const saved = await __rollbackTest.persistState(true);
            return { hasOldChat, apiKey, armed, sawOverlay, retained, saved };
        });
        assert.equal(reboot.hasOldChat, false);
        assert.equal(reboot.apiKey, '');
        assert.equal(reboot.armed, true);
        assert.equal(reboot.sawOverlay, false);
        assert.equal(reboot.retained.hasRetainedRecords, false);
        assert.equal(reboot.saved, true);
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    // =========================================================================
    // Part 6: Storage Settings #clearRetainedRollbackBtn UI workflow & reboot
    // =========================================================================
    {
        const { context, page, pageErrors } = await createAppContext();
        await seedV3Database(page, baseSnapshot);
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);

        await page.click('#sidebarSettingsBtn');
        await page.waitForSelector('#settingsModal:not(.hidden)');
        await page.click('button[data-settings-tab="interface"]');
        await page.waitForSelector('#clearRetainedRollbackBtn:not(.hidden)');
        await page.waitForSelector('#retainedRollbackCleanupHint:not(.hidden)');
        const hintText = await page.locator('#retainedRollbackCleanupHint').textContent();
        assert.ok(hintText && /\d+/.test(hintText), 'Cleanup hint displays generation/chunk counts');

        // Cancel confirmation must preserve retained v3 stores
        await page.click('#clearRetainedRollbackBtn');
        await page.waitForSelector('#appDialogModal:not(.hidden)');
        await page.click('#appDialogCancelBtn');
        await page.waitForSelector('#appDialogModal.hidden', { state: 'attached' });
        const stillRetained = await page.evaluate(() => window.OpenTavernRollback.inspectRetainedRecordStorage({ databaseName: 'OpenTavernSnapshotDB' }));
        assert.equal(stillRetained.hasRetainedRecords, true, 'Canceling dialog keeps retained v3 data');

        // Confirm cleanup clears v3 stores, preserves snapshots/main, and hides button
        await page.click('#clearRetainedRollbackBtn');
        await page.waitForSelector('#appDialogModal:not(.hidden)');
        await page.click('#appDialogOkBtn');
        await page.waitForSelector('#clearRetainedRollbackBtn.hidden', { state: 'attached' });
        await page.waitForSelector('#retainedRollbackCleanupHint.hidden', { state: 'attached' });

        const afterUiClear = await inspectAllV3Stores(page);
        for (const tbl of ['generations', 'entries', 'payloads', 'chunks', 'readers', 'control']) {
            assert.equal(afterUiClear.counts[tbl], 0, `Settings cleanup must clear ${tbl}`);
        }
        assert.equal(afterUiClear.main?.data?.conversations?.chat?.messages?.[1]?.content, 'Latest reply', 'Settings cleanup preserves snapshots/main');
        assert.equal(await page.evaluate(() => __rollbackTest.IDBStorage._rollbackCanonical), false);

        // App reboots cleanly into legacy mode with button staying hidden
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const afterReload = await page.evaluate(() => ({
            sawOverlay: window.__sawRollbackOverlay,
            canonical: __rollbackTest.IDBStorage._rollbackCanonical,
            armed: __rollbackTest.StorageService._savesArmed,
            msg: __rollbackTest.state.conversations.chat.messages[1].content
        }));
        assert.equal(afterReload.sawOverlay, false);
        assert.equal(afterReload.canonical, false);
        assert.equal(afterReload.armed, true);
        assert.equal(afterReload.msg, 'Latest reply');
        await page.click('#sidebarSettingsBtn');
        await page.waitForSelector('#settingsModal:not(.hidden)');
        await page.click('button[data-settings-tab="interface"]');
        assert.equal(await page.locator('#clearRetainedRollbackBtn').evaluate(el => el.classList.contains('hidden')), true);
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    // =========================================================================
    // Part 7: indexedDB unavailable & ROLLBACK_IDB_OPEN_FAILED degrade cleanly;
    //         confirmed v3 errors (SCHEMA, CONFLICT, INVALID, CORRUPT) block
    // =========================================================================
    {
        // 7a. indexedDB undefined degrades cleanly
        const { context, page, pageErrors } = await createAppContext();
        await page.goto(origin);
        await suppressFirstRunPrompts(page);
        await page.addInitScript(() => {
            Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true, writable: true });
        });
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const degradedUndefined = await page.evaluate(() => ({
            sawOverlay: window.__sawRollbackOverlay,
            flags: __rollbackTest.getRollbackFlags(),
            canonical: __rollbackTest.IDBStorage._rollbackCanonical,
            idbFailed: __rollbackTest.StorageService._idbFailed
        }));
        assert.equal(degradedUndefined.sawOverlay, false, 'indexedDB undefined must not block with rollback overlay');
        assert.equal(degradedUndefined.flags.rollbackReady, true);
        assert.equal(degradedUndefined.flags.rollbackLoadFailed, false);
        assert.equal(degradedUndefined.canonical, false);
        assert.equal(degradedUndefined.idbFailed, true);
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    {
        // 7b. indexedDB.open failure (ROLLBACK_IDB_OPEN_FAILED) degrades cleanly
        const { context, page, pageErrors } = await createAppContext();
        await page.goto(origin);
        await suppressFirstRunPrompts(page);
        await page.addInitScript(() => {
            indexedDB.open = function() { throw new DOMException('Blocked by private mode', 'SecurityError'); };
        });
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const degradedOpenFail = await page.evaluate(() => ({
            sawOverlay: window.__sawRollbackOverlay,
            flags: __rollbackTest.getRollbackFlags(),
            canonical: __rollbackTest.IDBStorage._rollbackCanonical,
            idbFailed: __rollbackTest.StorageService._idbFailed
        }));
        assert.equal(degradedOpenFail.sawOverlay, false, 'ROLLBACK_IDB_OPEN_FAILED must degrade without rollback overlay');
        assert.equal(degradedOpenFail.flags.rollbackReady, true);
        assert.equal(degradedOpenFail.flags.rollbackLoadFailed, false);
        assert.equal(degradedOpenFail.canonical, false);
        assert.equal(degradedOpenFail.idbFailed, true);
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    // 7c. Confirmed v3 errors STILL block startup with all 3 recovery buttons
    for (const errCase of ['ROLLBACK_SCHEMA', 'ROLLBACK_CONFLICT', 'ROLLBACK_INVALID', 'RECORD_CORRUPT']) {
        const { context, page } = await createAppContext();
        if (errCase === 'ROLLBACK_SCHEMA') {
            await page.goto(origin);
            await suppressFirstRunPrompts(page);
            await page.evaluate(async () => {
                const req = indexedDB.open('OpenTavernSnapshotDB', 4);
                req.onupgradeneeded = () => { req.result.createObjectStore('snapshots'); };
                const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
                db.close();
            });
        } else if (errCase === 'ROLLBACK_CONFLICT') {
            await seedV3Database(page, baseSnapshot);
            await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
            await waitForAppReady(page);
            await page.goto(origin);
            await page.evaluate(async () => {
                const req = indexedDB.open('OpenTavernSnapshotDB');
                const db = await new Promise(resolve => { req.onsuccess = () => resolve(req.result); });
                await new Promise((resolve, reject) => {
                    const tx = db.transaction('control', 'readwrite');
                    tx.oncomplete = resolve;
                    tx.onerror = tx.onabort = () => reject(tx.error);
                    const store = tx.objectStore('control');
                    const r = store.get('active');
                    r.onsuccess = () => { store.put({ ...r.result, revision: r.result.revision + 1 }, 'active'); };
                });
                db.close();
            });
        } else if (errCase === 'ROLLBACK_INVALID') {
            await seedV3Database(page, { ...baseSnapshot, conversations: { bad: { messages: 'bad' } } });
        } else if (errCase === 'RECORD_CORRUPT') {
            await seedV3Database(page, baseSnapshot);
            await page.evaluate(async () => {
                const req = indexedDB.open('OpenTavernSnapshotDB');
                const db = await new Promise(resolve => { req.onsuccess = () => resolve(req.result); });
                const tx = db.transaction('chunks', 'readwrite');
                tx.objectStore('chunks').clear();
                await new Promise(resolve => { tx.oncomplete = resolve; });
                db.close();
            });
        }
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForInitDone(page);
        await page.waitForFunction(() => document.getElementById('storageRollbackOverlay')?.textContent.includes('存档回迁未完成'));
        const blocked = await page.evaluate(() => ({
            armed: __rollbackTest.StorageService._savesArmed,
            retry: document.getElementById('rollbackRetryBtn')?.textContent,
            reclaim: document.getElementById('rollbackReclaimBtn')?.textContent,
            exportLabel: document.getElementById('rollbackExportBtn')?.textContent,
            firstButton: document.querySelector('#storageRollbackOverlay button')?.textContent
        }));
        assert.equal(blocked.armed, false, `${errCase} must keep saves disarmed`);
        assert.equal(blocked.firstButton, '重新尝试', `${errCase} retry button is first`);
        assert.equal(blocked.retry, '重新尝试');
        assert.equal(blocked.reclaim, '清理旧版冗余并重试');
        assert.equal(blocked.exportLabel, '应急导出新版存档');
        await context.close();
    }

    // =========================================================================
    // Part 8: Non-substantial rolled-back state + stale OPFS error OR stale
    //         unversioned substantial OPFS does NOT disarm saves or refuse writes
    // =========================================================================
    {
        const minimalSnapshot = {
            conversations: {},
            settings: { lang: 'zh-CN', userName: 'MinimalRollback' },
            characters: {},
            worldBooks: {},
            conversationOrder: [],
            worldBookOrder: [],
            activeConvId: null
        };

        // 8a. Stale OPFS read error (corrupt JSON in OPFS opentavern-data.json)
        const { context, page, pageErrors } = await createAppContext();
        await seedV3Database(page, minimalSnapshot);
        await page.evaluate(async () => {
            const rootDir = await navigator.storage.getDirectory();
            const fh = await rootDir.getFileHandle('opentavern-data.json', { create: true });
            const w = await fh.createWritable();
            await w.write('{{{corrupt-stale-opfs-json');
            await w.close();
        });
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const opfsErrRes = await page.evaluate(async () => {
            const inspection = await __rollbackTest.StorageService.inspectExistingSnapshots();
            __rollbackTest.state.settings.systemPrompt = 'MinimalAfterOpfsErr';
            const refuse = __rollbackTest.shouldRefuseEmptySnapshotWrite({
                conversations: {},
                characters: {},
                worldBooks: {},
                settings: __rollbackTest.state.settings
            }, inspection, { loadedHadUserData: __rollbackTest.StorageService._loadedHadUserData });
            const saved = await __rollbackTest.persistState(true);
            return {
                armed: __rollbackTest.StorageService._savesArmed,
                loadStatus: __rollbackTest.StorageService._loadStatus,
                opfsReadFailed: __rollbackTest.StorageService._opfsReadFailed,
                inspectionStatus: inspection.status,
                inspectionSubstantial: inspection.substantial,
                refuse,
                saved
            };
        });
        assert.equal(opfsErrRes.armed, true, 'Stale OPFS error must not disarm saves on canonical rollback');
        assert.notEqual(opfsErrRes.loadStatus, 'uncertain');
        assert.equal(opfsErrRes.opfsReadFailed, false, 'Stale OPFS must be skipped on canonical rollback');
        assert.notEqual(opfsErrRes.inspectionStatus, 'uncertain');
        assert.equal(opfsErrRes.inspectionSubstantial, false);
        assert.equal(opfsErrRes.refuse, false, 'shouldRefuseEmptySnapshotWrite must not refuse write');
        assert.equal(opfsErrRes.saved, true, 'Non-substantial settings save must succeed');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        assert.equal(await page.evaluate(() => __rollbackTest.state.settings.systemPrompt), 'MinimalAfterOpfsErr');
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    {
        // 8b. Stale unversioned substantial OPFS + stale substantial localStorage
        const minimalSnapshot = {
            conversations: {},
            settings: { lang: 'zh-CN', userName: 'MinimalRollback2' },
            characters: {},
            worldBooks: {},
            conversationOrder: [],
            worldBookOrder: [],
            activeConvId: null
        };
        const { context, page, pageErrors } = await createAppContext();
        await seedV3Database(page, minimalSnapshot);
        await page.evaluate(async () => {
            const staleSubstantial = {
                conversations: {
                    staleOpfsChat: {
                        id: 'staleOpfsChat',
                        title: 'Old unversioned OPFS chat',
                        messages: [
                            { id: 'u1', role: 'user', content: 'Old OPFS message 1' },
                            { id: 'a1', role: 'assistant', content: 'Old OPFS reply 1' }
                        ]
                    }
                },
                characters: { oldChar: { id: 'oldChar', name: 'Old OPFS Char' } },
                worldBooks: {},
                settings: { lang: 'zh-CN', userName: 'OldOpfs' },
                lastSaved: Date.now() + 999999
            };
            const rootDir = await navigator.storage.getDirectory();
            const fh = await rootDir.getFileHandle('opentavern-data.json', { create: true });
            const w = await fh.createWritable();
            await w.write(JSON.stringify(staleSubstantial));
            await w.close();
            localStorage.setItem('opentavern-data-v1', JSON.stringify(staleSubstantial));
        });
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        const opfsSubstantialRes = await page.evaluate(async () => {
            const inspection = await __rollbackTest.StorageService.inspectExistingSnapshots();
            __rollbackTest.state.settings.systemPrompt = 'MinimalAfterSubstantialOpfs';
            const refuse = __rollbackTest.shouldRefuseEmptySnapshotWrite({
                conversations: {},
                characters: {},
                worldBooks: {},
                settings: __rollbackTest.state.settings
            }, inspection, { loadedHadUserData: __rollbackTest.StorageService._loadedHadUserData });
            const saved = await __rollbackTest.persistState(true);
            return {
                armed: __rollbackTest.StorageService._savesArmed,
                loadedBackend: __rollbackTest.StorageService._lastLoadedBackend,
                hasStaleOpfsChat: !!__rollbackTest.state.conversations.staleOpfsChat,
                inspectionSubstantial: inspection.substantial,
                inspectionBackends: (inspection.backends || []).map(b => b.backend),
                refuse,
                saved
            };
        });
        assert.equal(opfsSubstantialRes.armed, true, 'Stale unversioned substantial OPFS must not disarm saves');
        assert.equal(opfsSubstantialRes.loadedBackend, 'idb');
        assert.equal(opfsSubstantialRes.hasStaleOpfsChat, false, 'Stale unversioned substantial OPFS must not override rolled-back state');
        assert.equal(opfsSubstantialRes.inspectionSubstantial, false);
        assert.deepEqual(opfsSubstantialRes.inspectionBackends, ['idb']);
        assert.equal(opfsSubstantialRes.refuse, false, 'shouldRefuseEmptySnapshotWrite must return false');
        assert.equal(opfsSubstantialRes.saved, true, 'Saving non-substantial state must succeed');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAppReady(page);
        assert.equal(await page.evaluate(() => __rollbackTest.state.settings.systemPrompt), 'MinimalAfterSubstantialOpfs');
        assert.deepEqual(pageErrors, []);
        await context.close();
    }

    // =========================================================================
    // Part 9: Unrelated post-rollback error during init() does NOT hijack into
    //         #storageRollbackOverlay
    // =========================================================================
    {
        const { context, page } = await createAppContext();
        const consoleErrors = [];
        page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
        await seedV3Database(page, baseSnapshot);
        await page.addInitScript(() => {
            if (sessionStorage.getItem('test-post-rollback-init-error') !== '1') return;
            const langDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'lang');
            Object.defineProperty(HTMLElement.prototype, 'lang', {
                configurable: true,
                get() { return langDesc ? langDesc.get.call(this) : 'zh-CN'; },
                set(val) {
                    if (this === document.documentElement) throw new Error('Synthetic unrelated post-rollback UI error');
                    if (langDesc && langDesc.set) return langDesc.set.call(this, val);
                }
            });
        });
        await page.evaluate(() => sessionStorage.setItem('test-post-rollback-init-error', '1'));
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForInitDone(page);
        const postErr = await page.evaluate(() => ({
            hasOverlay: !!document.getElementById('storageRollbackOverlay'),
            flags: __rollbackTest.getRollbackFlags(),
            chatLoaded: __rollbackTest.state.conversations?.chat?.messages?.[1]?.content || null
        }));
        assert.ok(consoleErrors.some(msg => msg.includes('Synthetic unrelated post-rollback UI error') || msg.includes('[App] Initialization failed')), 'Expected synthetic post-rollback init error to hit init().catch()');
        assert.equal(postErr.flags.rollbackReady, true);
        assert.equal(postErr.flags.rollbackLoadFailed, false);
        assert.equal(postErr.hasOverlay, false, 'Unrelated post-rollback init() error must not hijack into #storageRollbackOverlay');
        assert.equal(postErr.chatLoaded, 'Latest reply', 'Rolled-back state loaded before unrelated UI error');
        await context.close();
    }

    // =========================================================================
    // Part 10: Persistent rollback failure escape hatch:
    //          #rollbackExportBtn (browser download + mocked Android 2-pass +
    //          Android cancelExport on error) AND #rollbackReclaimBtn
    // =========================================================================
    {
        const { context, page } = await createAppContext();
        const gen1Snap = structuredClone(baseSnapshot);
        gen1Snap.conversations.chat.title = 'Obsolete Gen 1';
        gen1Snap.conversations.chat.messages.push({ id: 'gen1-pad', role: 'user', content: 'GEN1_OBSOLETE_' + 'a'.repeat(3000) });

        const gen2Snap = structuredClone(baseSnapshot);
        gen2Snap.conversations.chat.title = 'Active Gen 2 应急导出';
        gen2Snap.conversations.chat.messages.push({ id: 'gen2-pad', role: 'assistant', content: 'GEN2_ACTIVE_😀_' + 'b'.repeat(3000) });

        // Seed 2 generations so Gen 1 is obsolete and Gen 2 is active
        await seedV3Database(page, gen2Snap, { generations: [gen1Snap, gen2Snap] });

        // Force non-quota publish failure first so Gen 1 remains obsolete when overlay appears
        // (we already verified persistent QuotaExceededError in Part 1, and will test quota UI too)
        await page.addInitScript(() => {
            const mode = sessionStorage.getItem('test-force-publish-fail');
            if (!mode) return;
            const origPut = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function(value, key) {
                if (this.name === 'control' && key === 'legacy-snapshot-rollback-v1') {
                    if (mode === 'quota') throw new DOMException('Persistent synthetic quota', 'QuotaExceededError');
                    throw new Error('Persistent synthetic publish failure');
                }
                return origPut.call(this, value, key);
            };
        });
        await page.evaluate(() => sessionStorage.setItem('test-force-publish-fail', 'write'));
        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await waitForInitDone(page);
        await page.waitForFunction(() => document.getElementById('storageRollbackOverlay')?.textContent.includes('存档回迁未完成'));

        // Verify all 3 recovery buttons
        assert.equal(await page.locator('#rollbackRetryBtn').textContent(), '重新尝试');
        assert.equal(await page.locator('#rollbackReclaimBtn').textContent(), '清理旧版冗余并重试');
        assert.equal(await page.locator('#rollbackExportBtn').textContent(), '应急导出新版存档');
        assert.equal(await page.evaluate(() => __rollbackTest.StorageService._savesArmed), false);

        // 10a. Browser download mode (fallbackAnchorDownload via Blob)
        await page.evaluate(() => { window.showSaveFilePicker = undefined; });
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.click('#rollbackExportBtn')
        ]);
        await page.waitForFunction(() => document.getElementById('rollbackRecoveryStatus')?.textContent.includes('已开始下载应急备份'));
        const downloadPath = await download.path();
        const browserDownloadBytes = fs.readFileSync(downloadPath);
        const browserDownloadText = browserDownloadBytes.toString('utf8');
        assert.ok(browserDownloadText.startsWith('{"type":"opentavern-full-export",'), 'Browser emergency export starts with opentavern-full-export header');
        const browserExportJson = JSON.parse(browserDownloadText);
        assert.deepEqual(browserExportJson, { type: 'opentavern-full-export', ...gen2Snap }, 'Browser emergency export JSON matches active Gen 2 snapshot with full-export header');

        // Verify byte-identical against direct exportActiveRecordBackup
        const directBytes = await page.evaluate(async () => {
            const parts = [];
            const res = await window.OpenTavernRollback.exportActiveRecordBackup({
                databaseName: 'OpenTavernSnapshotDB',
                measureOnly: false,
                chunkBytes: 1024,
                writeChunk(chunk) { parts.push(Array.from(chunk)); }
            });
            return { totalBytes: res.totalBytes, bytes: parts.flat() };
        });
        assert.equal(directBytes.totalBytes, browserDownloadBytes.length);
        assert.deepEqual(Buffer.from(directBytes.bytes), browserDownloadBytes, 'Browser export is byte-identical to streaming exportActiveRecordBackup');

        // 10b. Mocked Android 2-pass OpenTavernNative mode (success)
        await page.evaluate(() => {
            window.__OT_IS_ANDROID_SHELL__ = true;
            window.__androidExportLog = {
                begins: [],
                chunks: [],
                finishes: [],
                cancels: [],
                failOnChunk: -1
            };
            window.OpenTavernNative = {
                async getExportCapabilities() {
                    return { maxExportBytes: 50 * 1024 * 1024, chunkBytes: 1024 };
                },
                async beginExport(filename, mimeType, expectedBytes) {
                    const id = 'native-exp-' + (window.__androidExportLog.begins.length + 1);
                    window.__androidExportLog.begins.push({ id, filename, mimeType, expectedBytes });
                    return { success: true, exportId: id };
                },
                async appendExportChunk(exportId, base64, offset) {
                    const idx = window.__androidExportLog.chunks.length;
                    if (window.__androidExportLog.failOnChunk === idx) {
                        return { success: false, code: 'EXPORT_NO_SPACE' };
                    }
                    window.__androidExportLog.chunks.push({ exportId, base64, offset });
                    return { success: true };
                },
                async finishExport(exportId, fallbackText) {
                    window.__androidExportLog.finishes.push({
                        exportId,
                        fallbackType: typeof fallbackText,
                        isArray: Array.isArray(fallbackText),
                        fallbackText
                    });
                    return { success: true };
                },
                async getExportStatus(exportId) {
                    const begin = window.__androidExportLog.begins.find(b => b.id === exportId);
                    return {
                        state: 'completed',
                        result: { success: true, where: 'downloads', filename: begin?.filename || 'backup.json' }
                    };
                },
                async cancelExport(exportId) {
                    window.__androidExportLog.cancels.push(exportId);
                    return { success: true };
                }
            };
        });
        await page.click('#rollbackExportBtn');
        await page.waitForFunction(() => document.getElementById('rollbackRecoveryStatus')?.textContent.includes('已保存应急备份'));
        const androidLog = await page.evaluate(() => window.__androidExportLog);
        assert.equal(androidLog.begins.length, 1);
        assert.equal(androidLog.cancels.length, 0, 'cancelExport not called on success');
        assert.ok(androidLog.chunks.length >= 2, `Expected multi-chunk Android export, got ${androidLog.chunks.length} chunks`);
        const decodedParts = [];
        let expectedOffset = 0;
        for (const c of androidLog.chunks) {
            assert.equal(c.exportId, androidLog.begins[0].id);
            assert.equal(c.offset, expectedOffset, 'Android chunk offsets must be contiguous');
            const buf = Buffer.from(c.base64, 'base64');
            decodedParts.push(buf);
            expectedOffset += buf.length;
        }
        const androidBytes = Buffer.concat(decodedParts);
        assert.equal(androidLog.begins[0].expectedBytes, androidBytes.length, 'beginExport(expectedBytes) must match total written bytes');
        assert.deepEqual(androidBytes, browserDownloadBytes, 'Android 2-pass streamed export must be byte-identical to browser export');
        assert.equal(androidLog.finishes.length, 1);
        assert.equal(androidLog.finishes[0].fallbackType, 'object', 'finishExport must receive JSON object fallback (not string)');
        assert.equal(androidLog.finishes[0].isArray, false);
        for (const k of ['title', 'noSpaceMessage', 'downloadsFailedMessage', 'chooseLabel', 'cancelLabel']) {
            assert.equal(typeof androidLog.finishes[0].fallbackText[k], 'string', `fallbackText.${k} must be string`);
            assert.ok(androidLog.finishes[0].fallbackText[k].length > 0);
        }

        // 10c. Mocked Android error calls cancelExport and re-enables buttons
        await page.evaluate(() => {
            window.__androidExportLog.chunks = [];
            window.__androidExportLog.failOnChunk = 1;
        });
        await page.click('#rollbackExportBtn');
        await page.waitForFunction(() => document.getElementById('rollbackRecoveryStatus')?.textContent.includes('应急导出失败'));
        const androidFailLog = await page.evaluate(() => ({
            begins: window.__androidExportLog.begins,
            cancels: window.__androidExportLog.cancels,
            exportDisabled: document.getElementById('rollbackExportBtn')?.disabled,
            status: document.getElementById('rollbackRecoveryStatus')?.textContent
        }));
        assert.equal(androidFailLog.begins.length, 2);
        assert.deepEqual(androidFailLog.cancels, [androidFailLog.begins[1].id], 'cancelExport must be called with active exportId on transfer failure');
        assert.equal(androidFailLog.exportDisabled, false, 'Buttons must re-enable after export failure');
        assert.ok(androidFailLog.status.includes('存储空间不足'), 'Status reports mapped EXPORT_NO_SPACE error');

        // 10d. #rollbackReclaimBtn reclaims obsolete Gen 1, shows summary, reloads, and succeeds
        const beforeReclaimCounts = await inspectAllV3Stores(page);
        assert.equal(beforeReclaimCounts.counts.generations, 2, 'Two generations exist before clicking #rollbackReclaimBtn');
        await page.evaluate(() => {
            delete window.__OT_IS_ANDROID_SHELL__;
            delete window.OpenTavernNative;
            sessionStorage.removeItem('test-force-publish-fail');
        });
        const navPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
        await page.click('#rollbackReclaimBtn');
        await page.waitForFunction(() => {
            const txt = document.getElementById('rollbackRecoveryStatus')?.textContent || '';
            return txt.includes('已清理 1 个旧版本记录');
        });
        await navPromise;
        await waitForAppReady(page);
        const afterReclaimApp = await page.evaluate(() => ({
            title: __rollbackTest.state.conversations.chat.title,
            armed: __rollbackTest.StorageService._savesArmed
        }));
        assert.equal(afterReclaimApp.title, 'Active Gen 2 应急导出', 'Gen 2 survived reclaim and migrated cleanly');
        assert.equal(afterReclaimApp.armed, true);
        const afterReclaimCounts = await inspectAllV3Stores(page);
        assert.equal(afterReclaimCounts.counts.generations, 1, 'Obsolete Gen 1 was reclaimed by #rollbackReclaimBtn');
        await context.close();
    }

    // -----------------------------------------------------------------------
    // Full-app suite 11: V8 OOM / renderer crash-loop guard -> recovery overlay
    // -----------------------------------------------------------------------
    {
        const { context, page } = await createAppContext();
        const oomSnap = structuredClone(baseSnapshot);
        oomSnap.conversations.chat.title = 'CrashLoopGuardChat';
        await seedV3Database(page, oomSnap);
        await page.evaluate(() => {
            // Simulate a previous WebView renderer OOM kill mid-rollback.
            localStorage.setItem('opentavern_rollback_attempt_v1', JSON.stringify({ phase: 'rollback', startedAt: Date.now() }));
        });

        await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#rollbackExportBtn');
        const guardState = await page.evaluate(async () => {
            const detail = document.getElementById('rollbackOverlayDetail')?.textContent || '';
            const attemptRaw = localStorage.getItem('opentavern_rollback_attempt_v1');
            const inspected = await window.OpenTavernRollback.inspectRetainedRecordStorage({ databaseName: 'OpenTavernSnapshotDB' });
            return { detail, hasAttemptFlag: Boolean(attemptRaw), inspected };
        });
        assert.ok(guardState.detail.includes('内存不足'), 'Crash-loop guard must explain OOM/interruption and avoid re-crashing');
        assert.equal(guardState.hasAttemptFlag, true, 'Crash-loop flag remains armed until user explicitly retries');
        assert.equal(guardState.inspected.hasActiveHead, true);
        assert.equal(guardState.inspected.hasMarker, false, 'Crash-loop guard must not attempt materialize/publish before user choice');

        // Clicking #rollbackRetryBtn clears the crash-loop flag and completes rollback cleanly.
        const navPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded' });
        await page.click('#rollbackRetryBtn');
        await navPromise;
        await waitForAppReady(page);
        const afterRetry = await page.evaluate(() => ({
            title: __rollbackTest.state.conversations.chat.title,
            attemptRaw: localStorage.getItem('opentavern_rollback_attempt_v1')
        }));
        assert.equal(afterRetry.title, 'CrashLoopGuardChat');
        assert.equal(afterRetry.attemptRaw, null, 'Attempt flag must be cleared after successful rollback + initState');
        await context.close();
    }

    console.log('Full application: all rollback hardening regressions passed.');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

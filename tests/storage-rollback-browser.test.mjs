import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
const root = path.resolve(import.meta.dirname, '..');
const marker = '\r\n})();\r\n</script>\r\n</body>';
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(marker,
    '\r\nwindow.__rollbackTest = { state, IDBStorage, StorageService, persistState, renderAll, openReplyHistory };' + marker);
const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Storage tests</title>'); return; }
    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream');
    res.end(pathname === '/index.html' ? html : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(origin);
    const results = await page.evaluate(async () => {
        const base = '/src/storage-rollback/';
        const { restoreLegacySnapshot: restore } = await import(base + 'restore-legacy-snapshot.mjs');
        const { createRecordGenerationTables, connectRecordGenerationStore } = await import(base + 'record-generation-store.mjs');
        const { stageJsonRecordTree } = await import(base + 'json-record-tree.mjs');
        const { createFullBackupByteStream } = await import(base + 'full-backup-stream.mjs');
        const check = (value, label) => { if (!value) throw Error(label); };
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = async (name, version) => {
            const req = indexedDB.open(name, version);
            req.onupgradeneeded = () => { req.result.createObjectStore('snapshots'); if (version === 3) createRecordGenerationTables(req.result); };
            return request(req);
        };
        const write = (db, table, value, key) => new Promise((resolve, reject) => {
            const tx = db.transaction(table, 'readwrite'); tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error);
            tx.objectStore(table).put(value, key);
        });
        const read = (db, table, key) => request(db.transaction(table).objectStore(table).get(key));
        const snapshot = { conversations: { chat: { id: 'chat', title: 'Rollback conversation', messages: [
            { id: 'user', role: 'user', content: '你好😀' },
            { id: 'reply', role: 'assistant', content: 'Latest reply', history: ['Old reply'], historyIndex: -1, mvu: { stat_data: { hp: 100 } } }
        ], variables: { stat_data: { hp: 99 } }, custom: { preserved: true } } },
        settings: { lang: 'zh-CN', userName: 'Test', apiKey: 'synthetic-only', saveApiKey: true, presets: [{ name: 'custom', value: 7 }] },
        characters: { char: { id: 'char', name: 'Test card', avatar: 'data:image/png;base64,AA==', extensions: { scripts: [{ code: 'kept' }] } } },
        worldBooks: { book: { id: 'book', entries: [{ content: 'world entry' }] } },
        conversationOrder: ['chat'], worldBookOrder: ['book'], activeConvId: 'chat', lastSaved: 123, customRoot: ['keep me'] };
        const seed = async (name, data = snapshot) => {
            const db = await raw(name, 3);
            await write(db, 'snapshots', { data: { conversations: { obsolete: { messages: [] } } } }, 'main');
            const store = connectRecordGenerationStore(db);
            const prepared = await stageJsonRecordTree(store, createFullBackupByteStream(data), { expectedHead: null });
            const head = await prepared.stage.publish(); store.close(); return head;
        };
        const equal = (a, b, label) => check(JSON.stringify(a) === JSON.stringify(b), label);
        const rejects = async (fn, code) => { let found; try { await fn(); } catch (e) { found = typeof e.code === 'string' ? e.code : e.name; } check(found === code, `Expected ${code}, got ${found}`); };
        const results = [];
        for (const version of [1, 2]) {
            const name = 'legacy-' + version, db = await raw(name, version);
            await write(db, 'snapshots', snapshot, 'main'); db.close();
            check((await restore({ databaseName: name })).status === 'legacy', 'legacy status');
            const again = await raw(name); equal(await read(again, 'snapshots', 'main'), snapshot, 'legacy unchanged');
            check(again.version === version, 'legacy schema unchanged'); again.close(); results.push('legacy-v' + version);
        }
        check((await restore({ databaseName: 'fresh' })).status === 'legacy', 'fresh install'); results.push('fresh');
        const head = await seed('new');
        check((await restore({ databaseName: 'new' })).status === 'migrated', 'first migration');
        let db = await raw('new');
        const converted = await read(db, 'snapshots', 'main');
        for (const [key, value] of Object.entries(snapshot)) if (key !== 'lastSaved') equal(converted.data[key], value, 'full field preserved: ' + key);
        equal(await read(db, 'control', 'active'), head, 'source head retained');
        check(converted.storageMeta.generationId !== head.generationId, 'separate legacy generation');
        converted.data.conversations.chat.messages.push({ role: 'user', content: 'After rollback' });
        await write(db, 'snapshots', converted, 'main'); db.close();
        check((await restore({ databaseName: 'new' })).status === 'current', 'idempotent restart');
        db = await raw('new'); equal(await read(db, 'snapshots', 'main'), converted, 'post rollback edits preserved'); db.close(); results.push('roundtrip-restart');
        const interrupted = await raw('interrupted', 3); await write(interrupted, 'snapshots', snapshot, 'main'); interrupted.close();
        check((await restore({ databaseName: 'interrupted' })).status === 'legacy', 'interrupted forward migration'); results.push('interrupted-forward');
        await seed('cancel'); const controller = new AbortController();
        await rejects(() => restore({ databaseName: 'cancel', signal: controller.signal, onProgress(info) { if (info.phase === 'publish') controller.abort(); } }), 'AbortError');
        db = await raw('cancel'); check(!(await read(db, 'control', 'legacy-snapshot-rollback-v1')), 'cancel no marker'); check((await read(db, 'snapshots', 'main')).data.conversations.obsolete, 'cancel keeps original'); db.close();
        check((await restore({ databaseName: 'cancel' })).status === 'migrated', 'cancel restart'); results.push('cancel-retry');
        await seed('quota'); const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(value, key) { if (this.name === 'control' && key === 'legacy-snapshot-rollback-v1') throw new DOMException('Synthetic quota failure after snapshot put', 'QuotaExceededError'); return put.call(this, value, key); };
        try { await rejects(() => restore({ databaseName: 'quota' }), 'QuotaExceededError'); } finally { IDBObjectStore.prototype.put = put; }
        db = await raw('quota'); check(!(await read(db, 'control', 'legacy-snapshot-rollback-v1')), 'quota no marker'); check((await read(db, 'snapshots', 'main')).data.conversations.obsolete, 'atomic snapshot rollback'); db.close();
        check((await restore({ databaseName: 'quota' })).status === 'migrated', 'quota retry'); results.push('atomic-quota-retry');
        await seed('corrupt'); db = await raw('corrupt'); const tx = db.transaction('chunks', 'readwrite'); tx.objectStore('chunks').clear(); await new Promise(resolve => { tx.oncomplete = resolve; }); db.close();
        await rejects(() => restore({ databaseName: 'corrupt' }), 'RECORD_CORRUPT');
        db = await raw('corrupt'); check(!(await read(db, 'control', 'legacy-snapshot-rollback-v1')), 'corrupt no marker'); check((await read(db, 'snapshots', 'main')).data.conversations.obsolete, 'corrupt keeps original'); db.close(); results.push('corrupt');
        await seed('invalid', { ...snapshot, conversations: { bad: { messages: 'bad' } } });
        await rejects(() => restore({ databaseName: 'invalid' }), 'ROLLBACK_INVALID'); results.push('invalid');
        await seed('race');
        await rejects(() => restore({ databaseName: 'race', async onProgress(info) {
            if (info.phase !== 'publish') return;
            const db = await raw('race'); const current = await read(db, 'control', 'active'); current.revision++;
            await write(db, 'control', current, 'active'); db.close();
        } }), 'ROLLBACK_CONFLICT'); results.push('head-race');
        await seed('concurrent');
        const pair = await Promise.all([restore({ databaseName: 'concurrent' }), restore({ databaseName: 'concurrent' })]);
        check(pair.filter(x => x.status === 'migrated').length === 1, 'only one publisher'); results.push('two-tabs');
        db = await raw('new'); const changed = { ...head, revision: head.revision + 1 }; await write(db, 'control', changed, 'active'); db.close();
        await rejects(() => restore({ databaseName: 'new' }), 'ROLLBACK_CONFLICT'); results.push('changed-after-rollback');
        // Exceeds the record reader's usual projection limit, while preserving a scalar and packs.
        const large = structuredClone(snapshot); large.characters.char.avatar = 'x'.repeat(9 * 1024 * 1024);
        await seed('large', large); check((await restore({ databaseName: 'large' })).status === 'migrated', 'large restore');
        db = await raw('large'); check((await read(db, 'snapshots', 'main')).data.characters.char.avatar === large.characters.char.avatar, 'large scalar preserved'); db.close(); results.push('over-8MiB');
        for (const version of ['1.2.8', '1.2.9', '1.2.10']) {
            const fixture = await (await fetch('/tests/fixtures/storage-rollback-' + version + '.json')).json();
            const name = 'release-' + version, db = await raw(name, 3);
            const decode = value => value && value.$base64 ? Uint8Array.from(atob(value.$base64), char => char.charCodeAt(0)) :
                value && value.$words ? new Uint32Array(value.$words) : Array.isArray(value) ? value.map(decode) :
                value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v)])) : value;
            for (const [table, rows] of Object.entries(fixture.tables)) for (const [key, value] of rows) await write(db, table, decode(value), key);
            db.close();
            check((await restore({ databaseName: name })).status === 'migrated', 'release migration ' + version);
            const after = await raw(name), converted = (await read(after, 'snapshots', 'main')).data;
            for (const [key, value] of Object.entries(fixture.expected)) if (key !== 'lastSaved') equal(converted[key], value, version + ' retained ' + key);
            after.close(); results.push('actual-' + version + '-inherited-range');
        }
        await seed('OpenTavernSnapshotDB');
        localStorage.setItem('opentavern-data-v1', JSON.stringify({ ...snapshot, lastSaved: Date.now() + 999999, conversations: { staleMirror: { id: 'staleMirror', messages: [] } } }));
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
        return results;
    });
    console.log('Migration cases:', results.join(', '));
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__rollbackTest && !document.getElementById('storageRollbackOverlay'), null, { timeout: 60000 });
    const boot = await page.evaluate(() => ({ keys: Object.keys(__rollbackTest.state.conversations), text: __rollbackTest.state.conversations.chat.messages[1].content,
        image: __rollbackTest.state.characters.char.avatar, armed: __rollbackTest.StorageService._savesArmed }));
    assert.deepEqual(boot.keys, ['chat']); assert.equal(boot.text, 'Latest reply'); assert.equal(boot.armed, true); assert.equal(boot.image, 'data:image/png;base64,AA==');
    assert.equal(await page.evaluate(async () => { __rollbackTest.state.conversations.chat.messages.push({ id: 'later', role: 'user', content: 'Saved after rollback' }); return __rollbackTest.persistState(true); }), true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__rollbackTest && !document.getElementById('storageRollbackOverlay'));
    assert.equal(await page.evaluate(() => __rollbackTest.state.conversations.chat.messages.at(-1).content), 'Saved after rollback');
    assert.deepEqual(errors, []);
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
    await page.waitForFunction(() => window.__rollbackTest && !document.getElementById('storageRollbackOverlay'));
    assert.equal(await page.evaluate(() => __rollbackTest.state.conversations.chat.messages.at(-1).content), 'Saved after rollback');
    // Corrupt source must block the real boot before the legacy engine can fall back or save.
    await page.goto(origin);
    await page.evaluate(async () => {
        const req = indexedDB.open('OpenTavernSnapshotDB'); const db = await new Promise(resolve => { req.onsuccess = () => resolve(req.result); });
        const tx = db.transaction(['control', 'chunks'], 'readwrite'); tx.objectStore('control').delete('legacy-snapshot-rollback-v1'); tx.objectStore('chunks').clear();
        await new Promise(resolve => { tx.oncomplete = resolve; }); db.close();
    });
    await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('storageRollbackOverlay')?.textContent.includes('存档回迁未完成'));
    assert.equal(await page.evaluate(() => __rollbackTest.StorageService._savesArmed), false);
    assert.equal(await page.locator('#storageRollbackOverlay button').textContent(), '重新尝试');
    console.log('Full application: converted source beats stale mirror; save/restart; corrupt source blocks startup.');
    await context.close();
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

/** Record-mode first upgrade of a library with many short fields: few transactions, a progress overlay, leftovers of an interrupted upgrade reclaimed in the background, and a failed upgrade shown read-only. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const original = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = /(\r?\n\}\)\(\);\r?\n<\/script>\r?\n<\/body>)/;
assert.match(original, tail);
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, StorageService, IDBStorage, t, runRecordStorageCollection, runtime: () => recordStorageRuntime };$1');
const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' : ['.js', '.mjs'].includes(ext) ? 'text/javascript; charset=utf-8' :
        ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? html : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/index.html`;
const browser = await chromium.launch({ headless: true });
const errors = [];

// Like the library that stalled 1.2.8: each conversation embeds a character
// card of many short fields, and messages carry several versions.
function card(n) {
    return { name: 'Card ' + n, description: 'short', data: { description: 'd' + n, tags: ['a', 'b', 'c'],
        character_book: { entries: Array.from({ length: 150 }, (_, i) => ({ uid: i, keys: ['k' + i, 'x' + n], content: 'entry ' + n + '/' + i,
            comment: 'c', enabled: i % 2 === 0, position: 0, order: i, extensions: { depth: 4, weight: 1.5, group: '' } })) } } };
}
function messages(n) {
    return Array.from({ length: 30 }, (_, i) => ({ id: 'm' + n + '-' + i, role: i % 2 ? 'assistant' : 'user', content: 'message ' + n + '/' + i, createdAt: 1000 + i,
        ...(i % 2 ? { responseVersions: [0, 1, 2].map(v => ({ id: 'v' + v, content: 'version ' + v + ' of ' + i, createdAt: 1000 + i, usage: { prompt: 10, completion: v } })),
            activeResponseVersion: 2 } : {}) }));
}
async function context(init = {}) {
    const ctx = await browser.newContext();
    await ctx.addInitScript(init => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        window.__tx = 0;
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function(...args) { window.__tx++; return transaction.apply(this, args); };
        new MutationObserver(() => { if (document.getElementById('ot-storage-upgrade')) window.__upgradeSeen = true; })
            .observe(document, { childList: true, subtree: true });
        if (init.failPublish) {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function(value, key) {
                if (localStorage.getItem('ot-test-fail-upgrade') === '1' && this.name === 'control' && key === 'active') throw new DOMException('injected write failure', 'UnknownError');
                return put.call(this, value, key);
            };
        }
    }, init);
    const page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    return { ctx, page };
}
async function load(page) {
    const ready = page.waitForEvent('console', { predicate: message => /\[Storage\] Final load state after init|\[init\] initState failed/.test(message.text()), timeout: 180000 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(() => window.__recordModeTest && !document.getElementById('ot-storage-upgrade'));
}
async function seed(page, conversations) {
    await page.evaluate(async conversations => {
        const api = window.__recordModeTest, ids = [];
        for (const { id, title, character, messages } of conversations) {
            api.state.conversations[id] = { id, title, created: 1, updated: 2, character, messages };
            ids.push(id);
        }
        api.state.conversationOrder = ids.concat(api.state.conversationOrder.filter(id => !ids.includes(id)));
        api.state.activeConvId = ids[0];
        if (await api.persistState(true) !== true) throw Error('setup save failed');
    }, conversations);
}
const raw = page => page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('OpenTavernSnapshotDB'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const read = (store, run) => new Promise((resolve, reject) => { const req = run(db.transaction(store).objectStore(store)); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const generations = await read('generations', store => store.getAll());
    const result = { head: !!await read('control', store => store.get('active')), orphanScan: await read('control', store => store.get('orphanScan')) ?? null,
        deleting: generations.filter(gen => gen.status === 'deleting').map(gen => gen.generationId), payloads: await read('payloads', store => store.count()) };
    result.deletingEntries = 0;
    for (const id of result.deleting) result.deletingEntries += await read('entries', store => store.count(IDBKeyRange.bound([id], [id, []])));
    result.orphans = (await read('payloads', store => store.getAll())).filter(payload => payload.refs === 0).length;
    db.close();
    return result;
});

try {
    // 1. Many short fields upgrade in a bounded number of transactions.
    {
        const { ctx, page } = await context();
        await load(page);
        const conversations = Array.from({ length: 20 }, (_, n) => ({ id: 'c-up-' + n, title: 'Upgrade ' + n, character: card(n), messages: messages(n) }));
        await seed(page, conversations);
        const nodes = JSON.stringify(conversations).match(/[:,[{]/g).length;
        await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
        await load(page);
        const upgraded = await page.evaluate(async () => {
            const api = window.__recordModeTest, application = api.runtime().application, lease = await application.acquireRead(), snapshot = lease.snapshot;
            const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'c-up-7');
            const data = (await snapshot.readFields(conv, ['character', 'messages'], { maxBytes: 4 * 1024 * 1024 })).data;
            await lease.release();
            return { tx: window.__tx, seen: !!window.__upgradeSeen, overlay: !!document.getElementById('ot-storage-upgrade'), migration: application.status().migration.status,
                titles: Object.values(api.state.conversations).filter(conv => /^Upgrade /.test(conv.title)).length, character: data.character,
                messages: data.messages.map(message => [message.content, message.responseVersions?.length || 0]) };
        });
        console.log('upgrade: ' + nodes + ' JSON values in ' + upgraded.tx + ' transactions');
        assert.equal(upgraded.migration, 'migrated');
        assert.equal(upgraded.titles, 20);
        assert.deepEqual(upgraded.character, card(7));
        assert.deepEqual(upgraded.messages, messages(7).map(message => [message.content, message.responseVersions?.length || 0]));
        // One record per value took several transactions each before packing.
        assert.ok(upgraded.tx < nodes / 20, `upgrade used ${upgraded.tx} transactions for ${nodes} values`);
        assert.equal(upgraded.seen, true, 'progress overlay shown');
        assert.equal(upgraded.overlay, false, 'progress overlay removed');
        await ctx.close();
    }
    // 2. An interrupted 1.2.8 upgrade left a large abandoned stage and
    // unreferenced payloads: startup only marks them; collection frees them.
    {
        const { ctx, page } = await context();
        await load(page);
        await seed(page, [{ id: 'c-left', title: 'Leftover chat', character: card(1), messages: messages(1) }]);
        await page.evaluate(async () => {
            window.__recordModeTest.IDBStorage._resetConnection();
            const { openOwnedRecordStore } = await import('/src/record-store-owner.mjs');
            const store = await openOwnedRecordStore({ databaseName: 'OpenTavernSnapshotDB' });
            const stage = await store.createStaging({ expectedHead: null });
            for (let i = 0; i < 3000; i++) await stage.putRecord('json:' + String(i + 1).padStart(16, '0'), [new TextEncoder().encode('"left ' + i + '"')]);
            await store.close();
            const db = await new Promise((resolve, reject) => { const req = indexedDB.open('OpenTavernSnapshotDB'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
            await new Promise((resolve, reject) => {
                const tx = db.transaction(['payloads', 'chunks'], 'readwrite'); tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
                for (let i = 0; i < 50; i++) {
                    tx.objectStore('payloads').put({ sealed: true, refs: 0, chunks: 1, bytes: 3 }, 'orphan-' + i);
                    tx.objectStore('chunks').put(new Uint8Array([1, 2, 3]), ['orphan-' + i, 0]);
                }
            });
            db.close();
        });
        await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
        await load(page);
        const started = await raw(page);
        assert.equal(started.head, true);
        assert.equal(started.deleting.length, 1, 'abandoned stage marked, not swept, at startup');
        assert.ok(started.deletingEntries >= 2048, 'abandoned records left for the background: ' + started.deletingEntries);
        assert.equal(started.orphans, 50);
        assert.ok(await page.evaluate(() => Object.values(window.__recordModeTest.state.conversations).some(conv => conv.title === 'Leftover chat')));
        await page.evaluate(() => window.__recordModeTest.runRecordStorageCollection());
        const collected = await raw(page);
        assert.deepEqual({ deleting: collected.deleting, orphans: collected.orphans, orphanScan: collected.orphanScan }, { deleting: [], orphans: 0, orphanScan: 1 });
        assert.ok(collected.payloads < started.payloads - 2000, `payloads reclaimed: ${started.payloads} -> ${collected.payloads}`);
        await ctx.close();
    }
    // 3. A failed first upgrade shows the legacy copy read-only; the next
    // startup upgrades it.
    {
        const { ctx, page } = await context({ failPublish: true });
        await load(page);
        await seed(page, [{ id: 'c-fail', title: 'Kept through failure', character: card(2), messages: messages(2) }]);
        await page.evaluate(() => { localStorage.setItem('opentavern_record_storage_v1', '1'); localStorage.setItem('ot-test-fail-upgrade', '1'); });
        await load(page);
        const failed = await page.evaluate(async () => {
            const api = window.__recordModeTest, banner = document.getElementById('ot-storage-uncertain-banner');
            return { record: !!api.runtime(), armed: api.StorageService._savesArmed, status: api.StorageService._loadStatus,
                title: Object.values(api.state.conversations).some(conv => conv.title === 'Kept through failure'),
                messages: (api.state.conversations['c-fail']?.messages || []).length, overlay: !!document.getElementById('ot-storage-upgrade'),
                banner: !!banner && banner.textContent.includes(api.t('storage_upgrade_failed')), saved: await api.persistState(true) };
        });
        assert.deepEqual(failed, { record: false, armed: false, status: 'uncertain', title: true, messages: 30, overlay: false, banner: true, saved: false });
        assert.equal((await raw(page)).head, false, 'the failed upgrade published nothing');
        await page.evaluate(() => localStorage.removeItem('ot-test-fail-upgrade'));
        await load(page);
        const retried = await page.evaluate(() => {
            const api = window.__recordModeTest;
            return { migration: api.runtime().application.status().migration.status, armed: api.StorageService._savesArmed,
                title: Object.values(api.state.conversations).some(conv => conv.title === 'Kept through failure') };
        });
        assert.deepEqual(retried, { migration: 'migrated', armed: true, title: true });
        await ctx.close();
    }
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage upgrade: packed migration, deferred reclamation and read-only failure passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

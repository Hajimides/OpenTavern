/** Record mode: "clear all data" empties the record store and the retained legacy main; a failed clear keeps data and saves. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, StorageService, runtime: () => recordStorageRuntime };$1');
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
async function load(page, record = true) {
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(record => window.__recordModeTest && !!window.__recordModeTest.runtime()?.application === record, record);
}
const database = page => page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('OpenTavernSnapshotDB'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const read = (store, run) => new Promise((resolve, reject) => { const req = run(db.transaction(store).objectStore(store)); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const generations = await read('generations', store => store.getAll()), main = await read('snapshots', store => store.count('main'));
    db.close();
    return { published: generations.filter(row => row.status === 'published').length, main };
});
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(value, key) {
            if (window.__failPublish && this.name === 'control' && key === 'active') throw new DOMException('injected write failure', 'UnknownError');
            return put.call(this, value, key);
        };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page, false);
    await page.evaluate(async () => {
        const api = window.__recordModeTest, conv = api.getActiveConv();
        conv.title = 'Chat to clear';
        conv.messages = [{ id: 'u1', role: 'user', content: 'clear me ' + 'x'.repeat(50000), createdAt: 1 }];
        api.state.characters.ada = { name: 'Ada', description: 'card' };
        if (await api.persistState(true) !== true) throw Error('setup save failed');
        localStorage.setItem('opentavern_record_storage_v1', '1');
    });
    await load(page);
    assert.equal((await database(page)).main, 1, 'migration retains legacy main');
    // A clear whose publication fails changes nothing and leaves saves working.
    const failed = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        window.__failPublish = true;
        let error = null;
        try { await api.StorageService.clearAllData(); } catch (e) { error = e.message; }
        window.__failPublish = false;
        api.state.settings.contextLength = 77;
        return { error, armed: api.StorageService._savesArmed, saved: await api.persistState(true), title: api.getActiveConv().title };
    });
    assert.ok(failed.error, 'failed clear reports an error');
    assert.equal(failed.armed, true);
    assert.equal(failed.saved, true);
    await load(page);
    assert.equal(await page.evaluate(() => window.__recordModeTest.state.settings.contextLength), 77);
    assert.ok(await page.evaluate(() => Object.values(window.__recordModeTest.state.conversations).some(conv => conv.title === 'Chat to clear')), 'data kept after a failed clear');
    const cleared = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        await api.StorageService.clearAllData();
        return { armed: api.StorageService._savesArmed, flag: localStorage.getItem('opentavern_record_storage_v1') };
    });
    assert.deepEqual(cleared, { armed: false, flag: '1' }, 'saves wait for the reload; the storage mode is kept');
    await load(page);
    const after = await page.evaluate(() => {
        const api = window.__recordModeTest;
        return { titles: Object.values(api.state.conversations).map(conv => conv.title).filter(title => title === 'Chat to clear'),
            characters: Object.keys(api.state.characters), contextLength: api.state.settings.contextLength ?? null };
    });
    assert.deepEqual(after.titles, []);
    assert.deepEqual(after.characters, []);
    assert.notEqual(after.contextLength, 77);
    const db = await database(page);
    assert.equal(db.main, 0, 'legacy main removed');
    assert.ok(db.published <= 2, 'replaced versions reclaimed: ' + db.published);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage clear: ' + JSON.stringify(db));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

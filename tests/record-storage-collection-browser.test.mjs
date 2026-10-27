/** Record mode: published versions replaced by later saves are reclaimed in the background, keeping the current data. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, runRecordStorageCollection, collectionScheduled: () => !!recordStorageCollection, runtime: () => recordStorageRuntime };$1');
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
const published = page => page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('OpenTavernSnapshotDB'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const rows = await new Promise((resolve, reject) => { const all = db.transaction('generations').objectStore('generations').getAll(); all.onsuccess = () => resolve(all.result); all.onerror = () => reject(all.error); });
    db.close();
    return rows.filter(row => row.status === 'published').length;
});
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await load(page, false);
    await page.evaluate(async () => {
        const api = window.__recordModeTest, conv = api.getActiveConv();
        conv.title = 'Kept chat';
        conv.messages = [{ id: 'u1', role: 'user', content: 'kept ' + 'x'.repeat(20000), createdAt: 1 }];
        if (await api.persistState(true) !== true) throw Error('setup save failed');
        localStorage.setItem('opentavern_record_storage_v1', '1');
    });
    await load(page);
    assert.equal(await page.evaluate(() => window.__recordModeTest.collectionScheduled()), true, 'startup schedules a collection');
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        // A large field written and then removed, followed by ordinary saves.
        api.state.characters.big = { name: 'Big', description: 'y'.repeat(300000) };
        if (await api.persistState(true) !== true) throw Error('save failed');
        delete api.state.characters.big;
        for (let i = 0; i < 20; i++) {
            api.state.settings.contextLength = 100 + i;
            if (await api.persistState(true) !== true) throw Error('save failed');
        }
    });
    const before = await published(page);
    assert.ok(before >= 20, 'saves left published versions: ' + before);
    // Collection runs beside saves: one made during the run is kept.
    const run = await page.evaluate(async () => {
        const api = window.__recordModeTest, running = api.runRecordStorageCollection();
        api.state.settings.contextLength = 500;
        const saved = await api.persistState(true);
        return { saved, result: await running };
    });
    assert.equal(run.saved, true, 'saves are not blocked by collection');
    await page.evaluate(() => window.__recordModeTest.runRecordStorageCollection());
    const after = await published(page);
    assert.ok(after < before && after <= 8, `versions reclaimed: ${before} -> ${after}`);
    await load(page);
    const kept = await page.evaluate(async () => {
        const api = window.__recordModeTest, application = api.runtime().application, key = api.state.activeConvId;
        const lease = await application.acquireRead(), snapshot = lease.snapshot;
        const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key);
        const messages = (await snapshot.readFields(conv, ['messages'], { maxBytes: 1024 * 1024 })).data.messages;
        await lease.release();
        return { contextLength: api.state.settings.contextLength, big: !!api.state.characters.big, title: api.getActiveConv().title, length: messages[0].content.length };
    });
    assert.deepEqual(kept, { contextLength: 500, big: false, title: 'Kept chat', length: 20005 });
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage collection: ' + JSON.stringify({ before, after }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

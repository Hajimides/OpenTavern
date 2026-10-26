/** Record storage is the default in the Android shell; the switch chooses it explicitly, and the browser keeps the snapshot store by default. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, IDBStorage, StorageService, getActiveConv, dom, renderMessages, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
async function load(page) {
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(() => window.__recordModeTest);
}
async function settle(page) { await page.waitForFunction(() => window.__recordModeTest.saved(), null, { timeout: 20000 }); }
async function mode({ android, flag }) {
    const context = await browser.newContext();
    await context.addInitScript(({ android, flag }) => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        if (flag !== null) localStorage.setItem('opentavern_record_storage_v1', flag);
        if (android) window.__OT_IS_ANDROID_SHELL__ = true;
    }, { android, flag });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await load(page);
    const result = await page.evaluate(async () => {
        const record = !!window.__recordModeTest.runtime()?.application;
        const db = await new Promise((resolve, reject) => { const req = indexedDB.open('OpenTavernSnapshotDB'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const version = db.version; db.close(); return { record, version };
    });
    await context.close();
    return result;
}
try {
    assert.deepEqual(await mode({ android: true, flag: null }), { record: true, version: 3 }, 'Android default');
    assert.deepEqual(await mode({ android: true, flag: '0' }), { record: false, version: 2 }, 'Android opt-out');
    assert.deepEqual(await mode({ android: false, flag: null }), { record: false, version: 2 }, 'browser default');
    assert.deepEqual(await mode({ android: false, flag: '1' }), { record: true, version: 3 }, 'browser opt-in');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage default: android on, browser off');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

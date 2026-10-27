/** Record mode: preset drafts commit on every startup, including one that reads only the record head. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, startPresetDraft, commitPresetDraft, pendingPresetDraft: () => pendingPresetDraft, runtime: () => recordStorageRuntime };$1');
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
    await page.waitForFunction(() => window.__recordModeTest?.runtime()?.application);
}
function rename(page, name) {
    return page.evaluate(async name => {
        const api = window.__recordModeTest, draft = api.startPresetDraft('rename');
        if (!draft) return { started: false };
        draft.library.items.find(item => item.id === draft.library.activeId).name = name;
        const committed = await api.commitPresetDraft();
        const library = api.state.settings.sillyTavernPresetLibrary;
        return { started: true, committed, status: api.pendingPresetDraft()?.status || null,
            name: library.items.find(item => item.id === library.activeId).name };
    }, name);
}
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await load(page);
    assert.deepEqual(await rename(page, 'First boot preset'), { started: true, committed: true, status: null, name: 'First boot preset' });
    // The second startup finds a record head and skips the snapshot database.
    await load(page);
    assert.equal(await page.evaluate(() => {
        const library = window.__recordModeTest.state.settings.sillyTavernPresetLibrary;
        return library.items.find(item => item.id === library.activeId).name;
    }), 'First boot preset');
    assert.deepEqual(await rename(page, 'Second boot preset'), { started: true, committed: true, status: null, name: 'Second boot preset' });
    await load(page);
    assert.equal(await page.evaluate(() => {
        const library = window.__recordModeTest.state.settings.sillyTavernPresetLibrary;
        return library.items.find(item => item.id === library.activeId).name;
    }), 'Second boot preset');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage presets: drafts commit after a record-head startup');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

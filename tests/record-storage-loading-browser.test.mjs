/** The startup overlay stays visible through storage reads and UI preparation, including reloads and failures. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
function insertBefore(needle, hook) {
    assert.equal(html.split(needle).length, 2, 'unique startup hook');
    html = html.replace(needle, hook + '\n' + needle);
}
insertBefore('try { await StorageService.init(); }', 'await window.__startupGate("storage");');
insertBefore('var session = await OpenTavernRecords.openRecordStateSession(application);',
    'await window.__startupGate("read"); if (window.__failRead) throw Error("injected state read failure");');
insertBefore('// Apply initial language',
    'await window.__startupGate("ui"); if (window.__failUI) throw Error("injected UI failure");');
const tail = /(\r?\n\}\)\(\);\r?\n<\/script>\r?\n<\/body>)/;
assert.match(html, tail);
html = html.replace(tail, '\nwindow.__loadingTest = { state, StorageService, t, persistState };$1');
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
async function open({ failRead = false, failUI = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(({ failRead, failUI }) => {
        localStorage.setItem('opentavern_record_storage_v1', '1');
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        if (!localStorage.getItem('loading-fixture')) {
            localStorage.setItem('loading-fixture', '1');
            localStorage.setItem('opentavern-data-v1', JSON.stringify({ settings: {}, characters: { test: { name: 'Loading test card' } }, worldBooks: {},
                conversations: { 'c-loading': { id: 'c-loading', title: 'Loading test conversation', messages: [{ id: 'm', role: 'user', content: 'Retained content' }] } },
                conversationOrder: ['c-loading'], activeConvId: 'c-loading' }));
        }
        window.__failRead = failRead; window.__failUI = failUI;
        window.__startupGate = phase => new Promise(resolve => { window.__phase = phase; window.__release = resolve; });
    }, { failRead, failUI });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    return { context, page };
}
async function at(page, phase, textKey) {
    await page.waitForFunction(phase => window.__phase === phase, phase);
    const result = await page.evaluate(textKey => {
        const panel = document.getElementById('ot-storage-upgrade');
        const rect = panel?.getBoundingClientRect();
        return { visible: !!rect && rect.width >= innerWidth && rect.height >= innerHeight,
            text: panel?.textContent.includes(window.__loadingTest.t(textKey)), role: panel?.getAttribute('role') };
    }, textKey);
    assert.deepEqual(result, { visible: true, text: true, role: 'status' }, phase);
}
const release = page => page.evaluate(() => window.__release());
async function finish(page) {
    await release(page);
    await page.waitForFunction(() => !document.getElementById('ot-storage-upgrade'));
}
try {
    const { context, page } = await open();
    // First migration and a normal restart both cover the complete startup.
    for (let attempt = 0; attempt < 2; attempt++) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await at(page, 'storage', 'storage_loading_reading'); await release(page);
        await at(page, 'read', 'storage_loading_reading'); await release(page);
        await at(page, 'ui', 'storage_loading_preparing'); await finish(page);
        assert.equal(await page.evaluate(() => window.__loadingTest.state.characters.test.name), 'Loading test card');
        assert.ok(await page.evaluate(() => document.body.innerText.includes('Loading test card')));
    }
    await context.close();
    // A state-read failure on first upgrade restores a read-only legacy view;
    // it still has a loading panel until the fallback UI is ready.
    const failed = await open({ failRead: true });
    await failed.page.goto(url, { waitUntil: 'domcontentloaded' });
    await at(failed.page, 'storage', 'storage_loading_reading'); await release(failed.page);
    await at(failed.page, 'read', 'storage_loading_reading'); await release(failed.page);
    await at(failed.page, 'ui', 'storage_loading_preparing'); await finish(failed.page);
    assert.deepEqual(await failed.page.evaluate(async () => ({ armed: window.__loadingTest.StorageService._savesArmed,
        saved: await window.__loadingTest.persistState(true), banner: !!document.getElementById('ot-storage-uncertain-banner'),
        content: window.__loadingTest.state.conversations['c-loading'].messages[0].content })),
        { armed: false, saved: false, banner: true, content: 'Retained content' });
    await failed.context.close();
    // An unexpected UI exception must not leave a permanent blocking overlay.
    const ui = await open({ failUI: true });
    await ui.page.goto(url, { waitUntil: 'domcontentloaded' });
    await at(ui.page, 'storage', 'storage_loading_reading'); await release(ui.page);
    await at(ui.page, 'read', 'storage_loading_reading'); await release(ui.page);
    await at(ui.page, 'ui', 'storage_loading_preparing'); await finish(ui.page);
    await ui.context.close();
    assert.deepEqual(errors, []);
    console.log('record storage loading: first upgrade, restart, read-only recovery and UI failure passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

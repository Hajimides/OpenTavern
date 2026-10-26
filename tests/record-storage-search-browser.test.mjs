/** Record storage mode: in-chat and all-conversation message search reads the record histories and jumps to the result. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, IDBStorage, StorageService, getActiveConv, dom, renderMessages, newConversation, openMessageSearch, switchView, loadConversation, applyTranslations, updateInputState, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    const keys = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Bea', first_mes: 'Bea says hi' });
        const bea = api.state.activeConvId;
        api.newConversation({ name: 'Ada', first_mes: 'Ada says hi' });
        const ada = api.state.activeConvId;
        await api.persistState(true);
        const app = api.runtime().application;
        const filler = n => ({ id: 'f' + n, role: n % 2 ? 'assistant' : 'user', content: 'Filler line ' + n, createdAt: 10 + n });
        const adaMessages = [{ id: 'early', role: 'user', content: 'An early <b>dragon</b> sighting', createdAt: 2 }, ...Array.from({ length: 70 }, (_, n) => filler(n))];
        app.enqueue([{ op: 'splice', path: ['conversations', ada, 'messages'], index: 1, deleteCount: 0, items: adaMessages },
            { op: 'splice', path: ['conversations', bea, 'messages'], index: 1, deleteCount: 0, items: [{ id: 'bea1', role: 'assistant', content: 'Bea saw a Dragon too', speaker: 'Bea', createdAt: 3 }] }],
            { expectedRevision: app.status().revision });
        await app.flush();
        api.switchView('chat'); api.renderMessages(); await api.runtime().paneOpening;
        await api.runtime().pane.open(ada);
        return { ada, bea };
    });
    await settle(page);
    async function search(query) {
        await page.evaluate(() => window.__recordModeTest.openMessageSearch());
        await page.locator('#messageSearchInput').fill(query);
        await page.waitForFunction(() => document.querySelectorAll('#messageSearchList .msg-search-item').length > 0, null, { timeout: 20000 });
        await page.waitForTimeout(300);
        return page.evaluate(() => Array.from(document.querySelectorAll('#messageSearchList .msg-search-item')).map(node => node.textContent.replace(/\s+/g, ' ').trim()));
    }
    // In the chat view the search covers the open conversation only.
    assert.equal(await page.locator('#messagesContainer .ot-message[data-mesid="1"]').count(), 0, 'early message outside the latest window');
    let items = await search('dragon');
    assert.equal(items.length, 1, JSON.stringify(items));
    assert.ok(items[0].includes('An early dragon sighting'), items[0]);
    await page.locator('#messageSearchList .msg-search-item').first().click();
    await page.waitForFunction(() => document.querySelector('#messagesContainer .ot-message[data-mesid="1"]')?.classList.contains('msg-search-flash'), null, { timeout: 20000 });
    // From the library the search covers every conversation in order.
    await page.evaluate(() => window.__recordModeTest.switchView('library'));
    items = await search('dragon');
    assert.equal(items.length, 2, JSON.stringify(items));
    assert.ok(items[0].includes('Ada') && items[1].includes('Bea saw a Dragon too'), JSON.stringify(items));
    await page.locator('#messageSearchList .msg-search-item').nth(1).click();
    await page.waitForFunction(bea => window.__recordModeTest.state.activeConvId === bea && document.querySelector('#messagesContainer .ot-message[data-mesid="1"]')?.classList.contains('msg-search-flash'), keys.bea, { timeout: 20000 });
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage search:', JSON.stringify({ results: items.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

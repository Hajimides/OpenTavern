/** Record storage mode: the record pane copies and reads aloud the stored message text, also while a reply is generating. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, IDBStorage, StorageService, getActiveConv, dom, renderMessages, newConversation, updateFavoritesManagerButton, openFavoritesManager, applyTranslations, updateInputState, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', '1');
        window.__spoken = [];
        if (window.speechSynthesis) window.speechSynthesis.speak = utterance => { window.__spoken.push(utterance.text); setTimeout(() => utterance.onend && utterance.onend(), 0); };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    const long = 'Long reply ' + 'x'.repeat(9000) + ' end';
    await page.evaluate(async long => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', ttsEnabled: true, ttsApiKey: '', ttsBrowserFallbackEnabled: true, startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Ada', first_mes: 'Hello from Ada' });
        await api.persistState(true);
        const app = api.runtime().application, key = api.state.activeConvId;
        app.enqueue([{ op: 'splice', path: ['conversations', key, 'messages'], index: 1, deleteCount: 0, items: [
            { id: 'u1', role: 'user', content: 'A question', createdAt: 2 }, { id: 'a1', role: 'assistant', content: long, createdAt: 3 }] }], { expectedRevision: app.status().revision });
        await app.flush();
        api.renderMessages(); await api.runtime().paneOpening; await api.runtime().pane.open(key);
    }, long);
    await settle(page);
    const row = index => `#messagesContainer .ot-message[data-mesid="${index}"] .msg-actions > button`;
    await page.locator(`${row(2)}[data-action="copy"]`).click();
    await page.waitForFunction(text => navigator.clipboard.readText().then(value => value === text), long, { timeout: 10000, polling: 200 }).catch(() => {});
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), long, 'copied the whole stored reply');
    // While a reply is generating, copying and reading aloud still work.
    await page.evaluate(() => { window.__recordModeTest.state.isGenerating = true; });
    await page.locator(`${row(1)}[data-action="copy"]`).click();
    await page.waitForFunction(() => navigator.clipboard.readText().then(value => value === 'A question'), null, { timeout: 10000, polling: 200 });
    // The reply exists only in records (the greeting is also in the memory shell).
    await page.locator(`${row(2)}[data-action="speak"]`).click();
    await page.waitForFunction(() => window.__spoken.length > 0, null, { timeout: 10000 });
    assert.ok((await page.evaluate(() => window.__spoken.join(' '))).includes('Long reply'), 'read the stored reply aloud');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage copy and speech:', JSON.stringify({ copied: long.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

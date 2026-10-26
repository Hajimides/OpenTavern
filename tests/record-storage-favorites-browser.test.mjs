/** Record storage mode: favorites survive shell saves, and the favorites manager lists, removes and jumps from the record history. */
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
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', '1');
    });
    const queue = [];
    await context.route('https://api.record-favorites.test/**', route => route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ choices: [{ message: { content: queue.shift() || 'unexpected' }, finish_reason: 'stop' }] }) }));
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: 'https://api.record-favorites.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: false, twoStageEnabled: false, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Ada', description: 'Fixture Ada', first_mes: 'Greeting from Ada' });
        await api.persistState(true); api.updateInputState();
        api.renderMessages(); await api.runtime().paneOpening;
    });
    await settle(page);
    async function stored() {
        return page.evaluate(async () => {
            const api = window.__recordModeTest, application = api.runtime().application, key = api.state.activeConvId;
            const lease = await application.acquireRead(), snapshot = lease.snapshot;
            const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key);
            const data = (await snapshot.readFields(conv, ['messages', 'favoriteMessageIds'], { maxBytes: 4 * 1024 * 1024 })).data; await lease.release();
            return { contents: data.messages.map(m => m.content), ids: data.messages.map(m => m.id), favorites: data.favoriteMessageIds || [] };
        });
    }
    async function idle() {
        await page.waitForFunction(() => { const api = window.__recordModeTest, runtime = api.runtime();
            return !api.state.isGenerating && api.dom.messagesContainer.getAttribute('aria-busy') !== 'true' && !runtime.controller.current().busy && api.saved(); }, null, { timeout: 20000 });
    }
    for (const [question, reply] of [['Question one', 'Reply <i>one</i>'], ['Question two', 'Reply two']]) {
        queue.push(reply);
        const before = (await stored()).contents.length;
        await page.locator('#messageInput').fill(question); await page.locator('#sendBtn').click();
        for (let i = 0; i < 200 && (await stored()).contents.length < before + 2; i++) await page.waitForTimeout(100);
        await idle();
    }
    let data = await stored();
    assert.deepEqual(data.contents, ['Greeting from Ada', 'Question one', 'Reply <i>one</i>', 'Question two', 'Reply two']);
    for (const index of [2, 3]) {
        await page.locator(`#messagesContainer .ot-message[data-mesid="${index}"] .msg-actions > button[data-action="favorite"]`).click();
        await idle();
    }
    // Shell saves after the badge update must not drop the stored favorites.
    await page.evaluate(async () => { const api = window.__recordModeTest; api.updateFavoritesManagerButton(); api.getActiveConv().updated = Date.now(); await api.persistState(true); });
    await settle(page);
    data = await stored();
    assert.deepEqual(data.favorites, [data.ids[2], data.ids[3]], 'favorites kept after shell save');
    assert.equal(await page.locator('#favoritesCountBadge').textContent(), '2');
    await load(page);
    assert.deepEqual((await stored()).favorites, [data.ids[2], data.ids[3]], 'favorites kept after reload');
    // The manager lists both from the record history.
    await page.evaluate(async () => { const api = window.__recordModeTest; api.renderMessages(); await api.runtime().paneOpening; api.openFavoritesManager(); });
    await page.waitForFunction(() => document.querySelectorAll('#favoritesManagerList .fav-manager-item').length === 2);
    const items = await page.evaluate(() => Array.from(document.querySelectorAll('#favoritesManagerList .fav-manager-item')).map(node => ({
        sender: node.querySelector('.fav-manager-sender').textContent, pos: node.querySelector('.fav-manager-pos').textContent, preview: node.querySelector('.fav-manager-preview').textContent })));
    assert.equal(items[0].sender, 'Ada'); assert.ok(items[0].pos.includes('3'), items[0].pos); assert.equal(items[0].preview, 'Reply one');
    assert.ok(items[1].pos.includes('4')); assert.equal(items[1].preview, 'Question two');
    // Remove the second from the manager.
    await page.locator('#favoritesManagerList .fav-manager-item').nth(1).locator('[data-action="fav-remove"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#favoritesManagerList .fav-manager-item').length === 1);
    await idle();
    data = await stored();
    assert.deepEqual(data.favorites, [data.ids[2]]);
    assert.equal(await page.locator('#favoritesCountBadge').textContent(), '1');
    // Push the favorite out of the latest window, then jump: the pane opens
    // its window around it and flashes it.
    await page.evaluate(async () => {
        const api = window.__recordModeTest, app = api.runtime().application, key = api.state.activeConvId;
        const extra = Array.from({ length: 60 }, (_, i) => ({ id: 'x' + i, role: i % 2 ? 'assistant' : 'user', content: 'Filler ' + i, createdAt: 100 + i }));
        app.enqueue([{ op: 'splice', path: ['conversations', key, 'messages'], index: 5, deleteCount: 0, items: extra }], { expectedRevision: app.status().revision });
        await app.flush(); await api.runtime().pane.open(key);
    });
    assert.equal(await page.locator('#messagesContainer .ot-message[data-mesid="2"]').count(), 0, 'favorite outside the latest window');
    await page.locator('#favoritesManagerList [data-action="fav-jump"]').click();
    await page.waitForFunction(() => document.querySelector('#messagesContainer .ot-message[data-mesid="2"]')?.classList.contains('msg-fav-flash'), null, { timeout: 20000 });
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage favorites:', JSON.stringify({ favorites: data.favorites.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

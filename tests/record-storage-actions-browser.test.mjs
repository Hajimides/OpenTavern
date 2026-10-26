/** Record storage mode: favorite, greeting swipe, regenerate and continue actions through record planners in the real page. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, IDBStorage, StorageService, getActiveConv, dom, renderMessages, newConversation, applyTranslations, updateInputState, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
    const queue = [], requests = [];
    await context.route('https://api.record-actions.test/**', async route => {
        requests.push(JSON.parse(route.request().postData()));
        const next = queue.shift() || { content: 'unexpected' };
        if (next.status) { await route.fulfill({ status: next.status, contentType: 'application/json', body: JSON.stringify({ error: { message: 'boom' } }) }); return; }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: next.content }, finish_reason: 'stop' }] }) });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: 'https://api.record-actions.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: false, twoStageEnabled: false, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Ada', description: 'Fixture Ada', first_mes: 'Greeting one', alternate_greetings: ['Greeting two'] });
        await api.persistState(true); api.updateInputState();
    });
    await settle(page);
    const container = '#messagesContainer';
    async function idle() {
        await page.waitForFunction(() => { const api = window.__recordModeTest, runtime = api.runtime(); const node = api.dom.messagesContainer;
            return !api.state.isGenerating && node.getAttribute('aria-busy') !== 'true' && !runtime.controller.current().busy && api.saved(); }, null, { timeout: 20000 });
        await page.waitForTimeout(150);
    }
    async function stored() {
        return page.evaluate(async () => {
            const api = window.__recordModeTest, application = api.runtime().application, key = api.state.activeConvId;
            const lease = await application.acquireRead(), snapshot = lease.snapshot;
            const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key);
            const data = (await snapshot.readFields(conv, ['messages', 'favoriteMessageIds'], { maxBytes: 4 * 1024 * 1024 })).data; await lease.release();
            return data;
        });
    }
    async function click(index, action) {
        await page.locator(`${container} .ot-message[data-mesid="${index}"] .msg-actions > button[data-action="${action}"]`).click();
        await idle();
    }
    await page.evaluate(async () => { window.__recordModeTest.renderMessages(); await window.__recordModeTest.runtime().paneOpening; });
    await idle();
    // Greeting swipe.
    await click(0, 'greeting-next');
    let data = await stored();
    assert.equal(data.messages[0].content, 'Greeting two'); assert.equal(data.messages[0].swipe_id, 1);
    // A turn to act on.
    queue.push({ content: 'First reply' });
    await page.locator('#messageInput').fill('Question'); await page.locator('#sendBtn').click();
    for (let i = 0; i < 100 && (await stored()).messages.length < 3; i++) await page.waitForTimeout(100);
    await idle();
    data = await stored();
    assert.deepEqual(data.messages.map(m => m.content), ['Greeting two', 'Question', 'First reply']);
    // Favorite the user row, then unfavorite.
    await click(1, 'favorite');
    data = await stored(); assert.deepEqual(data.favoriteMessageIds, [data.messages[1].id]);
    await click(1, 'favorite');
    data = await stored(); assert.deepEqual(data.favoriteMessageIds, []);
    // Regenerate: success replaces the reply and keeps the old version.
    queue.push({ content: 'Second reply' });
    await click(2, 'retry');
    data = await stored();
    assert.equal(data.messages.length, 3); assert.equal(data.messages[2].content, 'Second reply');
    assert.equal(data.messages[2].responseVersions.length, 2); assert.equal(data.messages[2].activeResponseVersion, 1);
    assert.equal(data.messages[2].responseVersions[0].message.content, 'First reply');
    // Regenerate failure restores the reply.
    queue.push({ status: 500 });
    await click(2, 'retry');
    // The request error comes with the retry offer, as in snapshot mode; dismiss it.
    await page.locator('#appDialogModal:not(.hidden) #appDialogCancelBtn').click();
    await idle();
    data = await stored();
    assert.equal(data.messages.length, 3); assert.equal(data.messages[2].content, 'Second reply');
    assert.equal(data.messages[2].responseVersions.length, 2);
    // Continue appends and records a new version.
    queue.push({ content: ' continued' });
    await click(2, 'continue');
    data = await stored();
    assert.equal(data.messages[2].content, 'Second reply continued');
    assert.equal(data.messages[2].responseVersions.length, 3); assert.equal(data.messages[2].activeResponseVersion, 2);
    const continuePrompt = JSON.stringify(requests.at(-1).messages);
    assert.ok(continuePrompt.includes('Second reply'), 'continue prompt includes the stored reply');
    const pane = await page.evaluate(() => window.__recordModeTest.dom.messagesContainer.querySelector('.ot-message[data-mesid="2"]').textContent);
    assert.ok(pane.includes('Second reply continued'), 'pane refreshed ' + pane);
    await load(page);
    data = await stored();
    assert.equal(data.messages[2].content, 'Second reply continued');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage actions:', JSON.stringify({ requests: requests.length, versions: data.messages[2].responseVersions.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

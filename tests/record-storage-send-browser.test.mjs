/** Record storage mode: sending, generation, reply and second-stage saves through record planners in the real page. */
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
    const requests = [];
    await context.route('https://api.record-send.test/**', async route => {
        const body = JSON.parse(route.request().postData());
        requests.push(body);
        const second = requests.length === 2;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
            choices: [{ message: { content: second ? '<options><option><title>Go</title><description>Next step</description></option></options>' : 'Reply from Ada' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 5 } }) });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: 'https://api.record-send.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: false, twoStageEnabled: true, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Ada', description: 'Fixture Ada', first_mes: 'Hi, I am Ada.' });
        await api.persistState(true); api.updateInputState();
    });
    await settle(page);
    await page.evaluate(async () => { const runtime = window.__recordModeTest.runtime(); window.__recordModeTest.renderMessages(); await runtime.paneOpening; });
    await page.locator('#messageInput').fill('Hello there');
    await page.locator('#sendBtn').click();
    async function stored() {
        return page.evaluate(async () => {
            const api = window.__recordModeTest, application = api.runtime().application, key = api.state.activeConvId;
            const lease = await application.acquireRead(), snapshot = lease.snapshot;
            const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key);
            const data = (await snapshot.readFields(conv, ['messages', 'stLocalVars', 'title'], { maxBytes: 4 * 1024 * 1024 })).data; await lease.release();
            return data;
        });
    }
    let data;
    for (let i = 0; i < 100; i++) { data = await stored(); if (data.messages.length >= 4) break; await page.waitForTimeout(100); }
    const roles = data.messages.map(m => [m.role, m.stage || '', m.content.slice(0, 20)]);
    assert.deepEqual(roles, [['assistant', 'main', 'Hi, I am Ada.'], ['user', '', 'Hello there'], ['assistant', 'main', 'Reply from Ada'],
        ['assistant', 'second', '<options><option><ti']], JSON.stringify(roles));
    assert.equal(data.messages[2].responseVersions[0].userMessageId, data.messages[1].id, 'reply links the user version');
    assert.equal(data.messages[3].parentId, data.messages[2].id, 'second stage links its parent');
    assert.equal(data.messages[2].usage.completionTokens, 5);
    assert.equal(data.title, 'Chat with Ada', 'a named chat keeps its title');
    assert.equal(requests.length, 2);
    const mainPrompt = JSON.stringify(requests[0].messages);
    assert.ok(mainPrompt.includes('Hello there') && mainPrompt.includes('Hi, I am Ada.') && mainPrompt.includes('Fixture Ada'), 'main prompt from records');
    assert.ok(JSON.stringify(requests[1].messages).includes('Reply from Ada'), 'second stage prompt uses the saved reply');
    // A commit reopens the pane; wait until it is idle again.
    await page.waitForFunction(() => { const api = window.__recordModeTest, runtime = api.runtime();
        return !api.state.isGenerating && api.saved() && api.dom.messagesContainer.getAttribute('aria-busy') !== 'true' && !runtime.controller.current().busy; }, null, { timeout: 20000 });
    const pane = await page.evaluate(() => Array.from(window.__recordModeTest.dom.messagesContainer.querySelectorAll('.ot-message')).map(node => node.textContent.slice(0, 30)));
    assert.ok(pane.length >= 3 && pane.some(text => text.includes('Hello there')) && pane.some(text => text.includes('Reply from Ada')), 'pane shows the turn ' + JSON.stringify(pane));
    await load(page);
    const after = await stored();
    assert.equal(after.messages.length, 4, 'turn persisted across reload');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage send:', JSON.stringify({ messages: after.messages.length, requests: requests.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

/** Record storage mode: impersonation plans its prompt from the record history and leaves the history unchanged. */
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
    await context.route('https://api.record-impersonate.test/**', async route => {
        requests.push(JSON.parse(route.request().postData()));
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: queue.shift() || 'unexpected' }, finish_reason: 'stop' }] }) });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: 'https://api.record-impersonate.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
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
            const data = (await snapshot.readFields(conv, ['messages'], { maxBytes: 4 * 1024 * 1024 })).data; await lease.release();
            return data.messages.map(m => m.content);
        });
    }
    queue.push('First reply');
    await page.locator('#messageInput').fill('Question one'); await page.locator('#sendBtn').click();
    for (let i = 0; i < 200 && (await stored()).length < 3; i++) await page.waitForTimeout(100);
    await page.waitForFunction(() => !window.__recordModeTest.state.isGenerating && window.__recordModeTest.saved(), null, { timeout: 20000 });
    assert.deepEqual(await stored(), ['Greeting from Ada', 'Question one', 'First reply']);
    // Impersonate with a hint: the reply fills the input box.
    queue.push('Rin speaks now');
    await page.locator('#messageInput').fill('be brave');
    await page.evaluate(() => window.__recordModeTest.dom.composerPlusImpersonateItem.click());
    await page.waitForFunction(() => window.__recordModeTest.dom.messageInput.value === 'Rin speaks now' && !window.__recordModeTest.state.isGenerating, null, { timeout: 20000 });
    assert.equal(requests.length, 2);
    const prompt = JSON.stringify(requests[1].messages);
    for (const text of ['Greeting from Ada', 'Question one', 'First reply', 'be brave']) assert.ok(prompt.includes(text), 'impersonation prompt includes ' + text);
    assert.ok(/point of view/.test(prompt), 'impersonation instruction');
    await settle(page);
    assert.deepEqual(await stored(), ['Greeting from Ada', 'Question one', 'First reply'], 'impersonation saves nothing');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage impersonate:', JSON.stringify({ requests: requests.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

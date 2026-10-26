/** Record storage mode: the summary manager, manual and automatic summaries through record planners in the real page. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, dom, renderMessages, newConversation, applyTranslations, updateInputState, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
    const summaries = [], replies = [], summaryRequests = [];
    await context.route('https://api.record-summaries.test/**', async route => {
        const body = JSON.parse(route.request().postData());
        const isSummary = JSON.stringify(body.messages).includes('<TRANSCRIPT>');
        if (isSummary) summaryRequests.push(body);
        const content = (isSummary ? summaries : replies).shift() || 'unexpected';
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }) });
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: 'https://api.record-summaries.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: false, twoStageEnabled: false, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Ada', description: 'Fixture Ada' });
        await api.persistState(true); api.updateInputState();
        api.renderMessages(); await api.runtime().paneOpening;
        // A stored history of ten turns, written as one record operation.
        const application = api.runtime().application, key = api.state.activeConvId;
        const messages = Array.from({ length: 10 }, (_, i) => ({ id: 'h' + i, role: i % 2 ? 'assistant' : 'user', content: 'History line ' + i + ' ' + 'z'.repeat(70), createdAt: i + 1 }));
        application.enqueue([{ op: 'set', path: ['conversations', key, 'messages'], value: messages }], { expectedRevision: application.status().revision });
        await application.flush();
        await api.runtime().pane.open(key);
    });
    await settle(page);
    async function stored() {
        return page.evaluate(async () => {
            const api = window.__recordModeTest, application = api.runtime().application, key = api.state.activeConvId;
            const lease = await application.acquireRead(), snapshot = lease.snapshot;
            const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key);
            const data = (await snapshot.readFields(conv, ['messages', 'summaries', 'updated'], { maxBytes: 4 * 1024 * 1024 })).data; await lease.release();
            return { ...data, shellUpdated: api.state.conversations[key].updated, shellSummaries: api.state.conversations[key].summaries };
        });
    }
    const list = '#summaryManagerList';
    // The manager opens from the record history: ten candidates, five turns.
    await page.evaluate(() => document.getElementById('summarizeBtn').click());
    await page.locator('#summaryManagerModal:not(.hidden)').waitFor();
    assert.equal(await page.locator('#summaryRecentTurns').inputValue(), '5');
    assert.equal(await page.locator('#rangeEnd').inputValue(), '10');
    assert.equal(await page.locator(`${list} .summary-text`).count(), 0);
    // Custom range preview reads two excerpts.
    await page.locator('#modeRangeBtn').click();
    await page.locator('#rangeStart').fill('3'); await page.locator('#rangeEnd').fill('6');
    await page.evaluate(() => document.getElementById('rangeEnd').dispatchEvent(new Event('input', { bubbles: true })));
    await page.waitForFunction(() => document.getElementById('rangePreview').textContent.includes('History line 3'));
    const preview = await page.locator('#rangePreview').textContent();
    assert.ok(preview.includes('You: History line 2') && preview.includes('Assistant: History line 3') && preview.includes('...'), preview);
    // Generate from the custom range 3–6.
    summaries.push('Summary of the middle');
    await page.locator('#summaryGenerateBtn').click();
    await page.waitForFunction(() => document.querySelectorAll('#summaryManagerList .summary-text').length === 1, null, { timeout: 60000 });
    let data = await stored();
    assert.equal(data.summaries.length, 1);
    assert.deepEqual(data.summaries[0].sourceMessages.map(source => source.id), ['h2', 'h3', 'h4', 'h5']);
    assert.equal(data.summaries[0].status, 'valid'); assert.equal(data.summaries[0].text, 'Summary of the middle');
    assert.equal(data.shellUpdated, data.updated, 'shell refreshed after the summary commit');
    assert.equal(data.shellSummaries, undefined, 'summaries stay in records');
    const transcript = JSON.stringify(summaryRequests[0].messages);
    assert.ok(transcript.includes('History line 2') && transcript.includes('History line 5') && !transcript.includes('History line 6'), 'summary transcript');
    assert.ok((await page.locator(list).textContent()).includes('Summary of the middle'));
    // Edit and delete through the card actions.
    await page.locator(`${list} .summary-edit-btn`).click();
    await page.locator(`${list} textarea`).fill('  Edited summary  ');
    await page.locator(`${list} textarea`).press('Enter');
    await page.waitForFunction(() => document.querySelector('#summaryManagerList .summary-text')?.textContent === 'Edited summary', null, { timeout: 60000 });
    data = await stored(); assert.equal(data.summaries[0].text, 'Edited summary');
    await page.locator(`${list} .summary-del-btn`).click();
    await page.locator('#appDialogModal #appDialogActions button').last().click();
    await page.waitForFunction(() => !document.querySelector('#summaryManagerList .summary-text'), null, { timeout: 60000 });
    data = await stored(); assert.deepEqual(data.summaries, []);
    await page.evaluate(() => document.getElementById('summaryManagerModal').classList.add('hidden'));
    // Automatic summaries after a reply: twelve candidates, threshold 6, keep 4.
    await page.evaluate(() => Object.assign(window.__recordModeTest.state.settings, { summaryEnabled: true, summaryThreshold: 6 }));
    replies.push('Fresh reply'); summaries.push('Automatic summary');
    await page.locator('#messageInput').fill('New question'); await page.locator('#sendBtn').click();
    for (let i = 0; i < 600 && !((await stored()).summaries || []).length; i++) await page.waitForTimeout(100);
    data = await stored();
    assert.equal(data.messages.length, 12);
    assert.equal(data.summaries.length, 1, 'automatic summary stored');
    assert.deepEqual(data.summaries[0].sourceMessages.map(source => source.id), ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7']);
    assert.equal(summaryRequests.length, 2);
    await settle(page);
    await load(page);
    data = await stored();
    assert.equal(data.summaries[0].text, 'Automatic summary');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage summaries:', JSON.stringify({ summaries: summaryRequests.length, stored: data.summaries.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

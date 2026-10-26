/** Record storage mode: after a failed continuation the same retry offer as snapshot mode continues the original text again, and the stored history matches. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, dom, renderMessages, newConversation, applyTranslations, updateInputState, normalizeConversation, syncActiveResponseVersion, continueMessage, handleRecordMessageAction, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
const responses = [], sockets = new Set();
const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) {
        for await (const chunk of req) void chunk;
        const action = responses.shift() || { partial: 'unexpected' };
        if (action.content) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
            res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: action.content } }] }) + '\n\ndata: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
            return;
        }
        if (action.network) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.flushHeaders(); setTimeout(() => res.destroy(), 50); return; }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); res.flushHeaders();
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: action.partial || '', reasoning_content: action.cot || '' } }] }) + '\n\n');
        setTimeout(() => res.destroy(), 100);
        return;
    }
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' : ['.js', '.mjs'].includes(ext) ? 'text/javascript; charset=utf-8' :
        ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? html : fs.readFileSync(file));
});
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const errors = [];
async function load(page) {
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(() => window.__recordModeTest);
}
const known = new Set(['g1']);
function mask(value) {
    if (Array.isArray(value)) return value.map(mask);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value).sort()) {
        const item = value[key];
        if (key.startsWith('_') || key === 'generationId' || key === 'usage') continue;
        if (/(^id$|Id$)/.test(key) && typeof item === 'string' && !known.has(item)) out[key] = '<generated>';
        else if (typeof item === 'number' && item > 1e12) out[key] = '<time>';
        else out[key] = mask(item);
    }
    return out;
}
async function run(recordMode) {
    const context = await browser.newContext();
    await context.addInitScript(recordMode => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', recordMode ? '1' : '0');
    }, recordMode);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push((recordMode ? 'record: ' : 'snapshot: ') + error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    await page.evaluate(async ({ origin }) => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: origin + '/api/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: true, twoStageEnabled: false, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Ada', first_mes: 'Hello from Ada' });
        await api.persistState(true); api.updateInputState();
        api.renderMessages();
        if (api.runtime()) await api.runtime().paneOpening;
    }, { origin });
    const idle = () => page.waitForFunction(() => !window.__recordModeTest.state.isGenerating && window.__recordModeTest.saved(), null, { timeout: 30000 });
    // Answers the retry offer that follows a failed request.
    async function answerRetry(retry) {
        await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 30000 });
        const message = await page.locator('#appDialogMessage').textContent();
        await page.locator(retry ? '#appDialogOkBtn' : '#appDialogCancelBtn').click();
        await page.waitForTimeout(300);
        return message;
    }
    async function history() {
        return page.evaluate(async recordMode => {
            const api = window.__recordModeTest, key = api.state.activeConvId;
            if (recordMode) {
                const lease = await api.runtime().application.acquireRead(), snapshot = lease.snapshot;
                try { return await snapshot.read(await snapshot.field(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key), 'messages'), { maxBytes: 8 * 1024 * 1024 }); }
                finally { await lease.release(); }
            }
            // The snapshot app normalizes a conversation when it loads it.
            const conv = JSON.parse(JSON.stringify(api.state.conversations[key]));
            api.normalizeConversation(conv);
            conv.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(conv, message); });
            return conv.messages;
        }, recordMode);
    }
    async function continueReply() {
        await page.evaluate(recordMode => {
            const api = window.__recordModeTest;
            if (recordMode) api.handleRecordMessageAction('continue', { index: 2 });
            else api.continueMessage(2);
        }, recordMode);
    }
    responses.push({ content: 'Original' });
    await page.locator('#messageInput').fill('A question'); await page.locator('#sendBtn').click();
    for (let i = 0; i < 100 && (await history()).length < 3; i++) await page.waitForTimeout(100);
    await idle();
    // 1. The continuation breaks off after some text; retrying continues the original text again.
    responses.push({ partial: ' tail' }, { content: ' more' });
    await continueReply();
    const firstOffer = await answerRetry(true); await idle();
    const first = await history();
    // 2. A continuation fails before any text; retrying continues again.
    responses.push({ network: true }, { content: ' again' });
    await continueReply(); await answerRetry(true); await idle();
    const second = await history();
    // 3. A failed continuation offered a retry that is dismissed: the reply is unchanged.
    responses.push({ network: true });
    await continueReply(); await answerRetry(false); await idle();
    const third = await history();
    await context.close();
    return { first, second, third, firstOffer };
}
try {
    const snapshot = await run(false);
    const record = await run(true);
    assert.equal(record.firstOffer, snapshot.firstOffer, 'the same error text in the retry offer');
    assert.equal(record.first[2].content, 'Original more');
    assert.deepEqual(record.first[2].responseVersions.map(v => v.message.content), ['Original', 'Original tail', 'Original more']);
    assert.equal(record.second[2].content, 'Original more again'); assert.equal(record.second.length, 3);
    assert.equal(record.third[2].content, 'Original more again');
    for (const step of ['first', 'second', 'third']) assert.deepEqual(mask(record[step]), mask(snapshot[step]), step);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage continue retry:', JSON.stringify({ versions: record.third[2].responseVersions.length }));
} finally {
    await browser.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
}

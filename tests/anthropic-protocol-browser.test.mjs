/**
 * Browser check: the Anthropic protocol option auto-detects from the endpoint, persists, and drives
 * the connection test, streaming and non-streaming chat against a mock Messages API.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8841;
const MOCK_BASE = `http://127.0.0.1:${PORT}/proxy/anthropic`;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp'
};

const requests = [];

function sse(res, events) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
}

function streamEvents(text, stopReason) {
    return [
        { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [],
            usage: { input_tokens: 40, cache_read_input_tokens: 10, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Considering.' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
        { type: 'ping' },
        ...(text ? [
            { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(0, 5) } },
            { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(5) } }
        ] : []),
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: stopReason || 'end_turn' }, usage: { output_tokens: 12 } },
        { type: 'message_stop' }
    ];
}

function handleMock(req, res, url, body) {
    requests.push({ method: req.method, path: url.pathname + url.search, headers: req.headers, body });
    if (req.method === 'GET' && url.pathname === '/proxy/anthropic/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [
            { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
            { type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }
        ], has_more: false }));
        return;
    }
    if (req.method === 'POST' && url.pathname === '/proxy/anthropic/v1/messages') {
        const payload = JSON.parse(body || '{}');
        // Failed user turns merge into the next one, so only the newest paragraph decides the reply.
        const last = payload.messages && payload.messages.at(-1);
        const lastContent = typeof last.content === 'string' ? last.content
            : last.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
        const lastText = lastContent.includes('<TRANSCRIPT>') ? lastContent : lastContent.trim().split('\n\n').at(-1);
        if (lastText.includes('TRIGGER_ERROR')) {
            sse(res, [streamEvents('')[0], { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]);
            return;
        }
        if (lastText.includes('TRIGGER_REFUSAL')) {
            sse(res, streamEvents('', 'refusal'));
            return;
        }
        const reply = lastText.includes('<TRANSCRIPT>') ? 'Summary text.' : 'Hello there!';
        if (payload.stream) {
            sse(res, streamEvents(reply));
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            id: 'msg_2', type: 'message', role: 'assistant', stop_reason: 'end_turn',
            content: [{ type: 'thinking', thinking: 'Plain plan.', signature: 's' }, { type: 'text', text: 'Non-stream reply.' }],
            usage: { input_tokens: 8, output_tokens: 3 }
        }));
        return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'nope' } }));
}

const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname.startsWith('/proxy/anthropic/')) {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => handleMock(req, res, url, body));
        return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const filePath = path.join(root, rel);
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(fs.readFileSync(filePath));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

async function waitForApp(page) {
    const storageReady = page.waitForEvent('console', {
        predicate: (msg) => String(msg.text() || '').includes('[Storage] Final load state after init'),
        timeout: 20000
    }).catch(() => null);
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });
    await storageReady;
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        const skip = page.locator('#announceDontShow');
        if (await skip.count()) await skip.check().catch(() => {});
        await page.locator('#announceGotItBtn').click().catch(() => {});
        await announce.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    }
}

async function openConnectionSettings(page) {
    await page.evaluate(() => {
        const open = document.getElementById('sidebarSettingsBtn') || document.getElementById('topSettingsBtn');
        if (!open) throw new Error('missing settings button');
        open.click();
    });
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('[data-settings-tab="connection"]').click();
    await page.locator('#apiProtocol').waitFor({ state: 'visible', timeout: 8000 });
}

async function openBlankChat(page) {
    await page.evaluate(() => document.getElementById('newChatBtn').click());
    await page.locator('#newChatPickerModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#newChatNoCharacterBtn').click();
    await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#sendBtn').waitFor({ state: 'visible', timeout: 8000 });
}

async function setToggle(page, id, checked) {
    const current = await page.locator('#' + id).isChecked();
    if (current !== checked) await page.locator('label:has(#' + id + ')').click();
    assert.equal(await page.locator('#' + id).isChecked(), checked);
}

async function sendAndWait(page, text, expected) {
    await page.locator('#messageInput').fill(text);
    await page.locator('#sendBtn').click();
    await page.waitForFunction((want) => {
        const dialog = document.getElementById('appDialogModal');
        const dialogText = dialog && !dialog.classList.contains('hidden') ? dialog.textContent : '';
        return (document.getElementById('chatView').textContent + dialogText).includes(want);
    }, expected, { timeout: 15000 });
}

// Generation errors open an app dialog; close every one that shows up so later clicks land.
async function dismissDialogs(page) {
    const dialog = page.locator('#appDialogModal');
    const requestCount = requests.filter(request => request.method === 'POST').length;
    for (let i = 0; i < 5; i++) {
        const shown = await dialog.waitFor({ state: 'visible', timeout: 1500 }).then(() => true, () => false);
        if (!shown) return;
        const dismiss = page.locator('#appDialogCancelBtn');
        await (await dismiss.isVisible() ? dismiss : page.locator('#appDialogOkBtn')).click();
        await dialog.waitFor({ state: 'hidden', timeout: 8000 });
        assert.equal(requests.filter(request => request.method === 'POST').length, requestCount, 'dismissing an error does not resend');
    }
}

function lastMessagesRequest() {
    const found = requests.filter((r) => r.method === 'POST').at(-1);
    assert.ok(found, 'a Messages API request was sent');
    return { headers: found.headers, path: found.path, body: JSON.parse(found.body) };
}

const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await waitForApp(page);

    await openConnectionSettings(page);
    assert.equal(await page.locator('#apiProtocol').inputValue(), 'openai', 'OpenAI-compatible is the default');
    await page.locator('#apiEndpoint').fill(MOCK_BASE);
    await page.locator('#apiEndpoint').dispatchEvent('change');
    assert.equal(await page.locator('#apiProtocol').inputValue(), 'anthropic', 'an /anthropic endpoint switches the protocol');
    await page.locator('#apiKey').fill('test-anthropic-key');
    await page.locator('#modelName').fill('claude-opus-5-5');

    // Connection test lists models through GET /v1/models with Anthropic headers.
    await page.locator('#apiConnectBtn').click();
    await page.waitForFunction(() => /claude-sonnet-5-5/.test(document.getElementById('apiTestResult').textContent), null, { timeout: 10000 });
    const modelsRequest = requests.find((r) => r.method === 'GET');
    assert.equal(modelsRequest.path, '/proxy/anthropic/v1/models?limit=1000');
    assert.equal(modelsRequest.headers['x-api-key'], 'test-anthropic-key');
    assert.equal(modelsRequest.headers['anthropic-version'], '2023-06-01');
    assert.equal(modelsRequest.headers.authorization, undefined, 'no Bearer header on the Anthropic protocol');

    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });

    // Show token usage, then chat through the UI (streaming on by default).
    await openConnectionSettings(page);
    await page.locator('[data-settings-tab="interface"]').click();
    await setToggle(page, 'showMsgTokenUsage', true);
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
    await openBlankChat(page);

    await sendAndWait(page, 'Hello!', 'Hello there!');
    const assistant = page.locator('.msg-assistant').last();
    assert.match(await assistant.locator('.msg-cot-content').textContent(), /Considering\./);
    await page.waitForFunction(() => /↑ 50 tokens \(10 /.test(document.getElementById('chatView').textContent), null, { timeout: 5000 });
    assert.match(await page.locator('#chatView').textContent(), /↓ 12 tokens/);
    let sent = lastMessagesRequest();
    assert.equal(sent.path, '/proxy/anthropic/v1/messages');
    assert.equal(sent.headers['x-api-key'], 'test-anthropic-key');
    assert.equal(sent.headers['anthropic-version'], '2023-06-01');
    assert.equal(sent.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(sent.headers.authorization, undefined);
    assert.equal(sent.body.model, 'claude-opus-5-5');
    assert.equal(sent.body.stream, true);
    assert.equal(sent.body.max_tokens > 0, true);
    assert.equal(sent.body.messages[0].role, 'user');
    assert.equal(sent.body.messages.at(-1).role, 'user');
    assert.ok(sent.body.messages.every((m) => m.role === 'user' || m.role === 'assistant'));
    for (const key of ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty', 'stream_options']) {
        assert.ok(!(key in sent.body), key + ' is not sent');
    }

    // The prompt viewer's actual-request view shows the converted request.
    await page.locator('#viewPromptBtn').click();
    await page.locator('#promptViewerModal:not(.hidden)').waitFor();
    await page.locator('#promptViewActualBtn').click();
    assert.match(await page.locator('#promptViewerContent').textContent(), /Hello!/);
    assert.match(await page.locator('#promptViewerDiagnostics').textContent(), /\/proxy\/anthropic\/v1\/messages/);
    await page.locator('#promptViewerCloseBtn').click();

    // Mid-stream error event and refusal surface as errors.
    for (const [trigger, expected] of [['TRIGGER_ERROR', 'Overloaded'], ['TRIGGER_REFUSAL', 'stop_reason: refusal']]) {
        await sendAndWait(page, trigger, expected);
        await dismissDialogs(page);
    }

    // Non-streaming chat.
    await openConnectionSettings(page);
    await page.locator('[data-settings-tab="interface"]').click();
    await setToggle(page, 'streamEnabled', false);
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
    await sendAndWait(page, 'Plain please', 'Non-stream reply.');
    assert.equal(lastMessagesRequest().body.stream, false);
    assert.match(await page.locator('.msg-assistant').last().locator('.msg-cot-content').textContent(), /Plain plan\./);

    // Protocol persists across a reload.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForApp(page);
    await openConnectionSettings(page);
    assert.equal(await page.locator('#apiProtocol').inputValue(), 'anthropic', 'protocol persists');
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });

    // Switching a preset back to an OpenAI-compatible provider resets the protocol.
    await openConnectionSettings(page);
    await page.evaluate(() => window.applyMainApiPreset('deepseek'));
    assert.equal(await page.locator('#apiProtocol').inputValue(), 'openai');
    await page.evaluate(() => window.applyMainApiPreset('anthropic'));
    assert.equal(await page.locator('#apiProtocol').inputValue(), 'anthropic');
    assert.equal(await page.locator('#apiEndpoint').inputValue(), 'https://api.anthropic.com');

    assert.deepEqual(pageErrors, []);
    await context.close();
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

console.log('anthropic-protocol-browser.test.mjs: ok');

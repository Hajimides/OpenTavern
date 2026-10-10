import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const rel = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    const file = path.join(root, decodeURIComponent(rel));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' :
        ext === '.js' ? 'text/javascript; charset=utf-8' : 'application/octet-stream' });
    res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function');
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) await page.locator('#announceGotItBtn').click();
    const onboarding = page.locator('#onboardingDialog');
    if (await onboarding.isVisible().catch(() => false)) await page.locator('#onboardingSkipAllBtn').click();
    await page.locator('#newChatBtn').click();
    await page.locator('#newChatPickerModal:not(.hidden)').waitFor();
    await page.locator('#newChatNoCharacterBtn').click();
    await page.locator('#chatView:not(.hidden)').waitFor();

    await page.locator('#topSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor();
    await page.locator('[data-settings-tab="connection"]').first().click();
    await page.locator('#apiEndpoint').fill('https://example.test/v1/chat/completions?secret=private');
    await page.locator('#apiKey').fill('sk-phase2-test');
    await page.locator('#modelName').fill('phase2-fixture');
    await page.locator('#promptContextCapacity').fill('0');
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden' });

    await page.locator('#viewPromptBtn').click();
    await page.locator('#promptViewerModal:not(.hidden)').waitFor();
    const firstPreview = await page.locator('#promptViewerContent').textContent();
    assert.match(await page.locator('#promptViewerDiagnostics').textContent(), /历史条数窗口/);
    await page.locator('#promptStageSecondBtn').click();
    await page.locator('#promptStageMainBtn').click();
    assert.equal(await page.locator('#promptViewerContent').textContent(), firstPreview);
    await page.locator('#promptViewActualBtn').click();
    assert.match(await page.locator('#promptViewerDiagnostics').textContent(), /尚无实际请求/);
    await page.locator('#promptViewerCloseBtn').click();

    const requests = [];
    await page.route('https://example.test/**', async route => {
        const req = route.request();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
            return;
        }
        const payload = req.postDataJSON();
        requests.push(payload);
        if (payload.stream) {
            await route.fulfill({ status: 400, contentType: 'application/json',
                headers: { 'Access-Control-Allow-Origin': '*' },
                body: JSON.stringify({ error: { message: 'stream unsupported' } }) });
            return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json',
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'fixture reply' }, finish_reason: 'stop' }] }) });
    });
    await page.locator('#messageInput').fill('phase2 hello');
    const outgoing = page.waitForResponse(response => {
        const req = response.request();
        return req.url().includes('example.test') && req.method() === 'POST' &&
            req.postDataJSON().stream === false;
    });
    await page.locator('#sendBtn').click();
    await outgoing;
    assert.equal(requests.length, 2, 'stream incompatibility retries once as non-stream: ' + JSON.stringify(requests.map(item => item.stream)));
    for (const request of requests) {
        assert.equal('frequency_penalty' in request, false, 'default zero frequency penalty is absent from the actual request');
        assert.equal('presence_penalty' in request, false, 'default zero presence penalty is absent from the actual request');
    }
    assert.ok(requests[1].messages.some(message => String(message.content).includes('phase2 hello')));
    await page.locator('#viewPromptBtn').click();
    await page.locator('#promptViewActualBtn').click();
    const actualDiagnostics = await page.locator('#promptViewerDiagnostics').textContent();
    assert.match(actualDiagnostics, /phase2-fixture/);
    assert.match(actualDiagnostics, /非流式降级/);
    assert.doesNotMatch(actualDiagnostics, /private|sk-phase2-test/);
    assert.match(await page.locator('#promptViewerContent').textContent(), /phase2 hello/);
    await page.locator('#promptViewerCloseBtn').click();
    await page.waitForFunction(() => document.getElementById('messagesContainer')?.textContent?.includes('fixture reply'));

    await page.locator('#topSettingsBtn').click();
    await page.locator('[data-settings-tab="connection"]').first().click();
    await page.locator('#promptContextCapacity').fill('100');
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden' });
    await page.locator('#messageInput').fill('second message');
    await page.locator('#sendBtn').click();
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    assert.match(await page.locator('#appDialogMessage').textContent(), /可能超过配置/);
    await page.locator('#appDialogOkBtn').click();
    assert.equal(requests.length, 2, 'explicit small capacity blocks dispatch without trimming');
    assert.deepEqual(errors, []);
    await context.close();
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
console.log('prompt-phase2-browser: passed');

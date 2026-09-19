/**
 * Browser check: composer + menu replaces the old impersonate/@ buttons,
 * impersonate lives in the menu, and user images are sent as image_url.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8798;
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

const TINY_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
);

const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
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

function appUrl() {
    return `http://127.0.0.1:${PORT}/index.html`;
}

async function waitForApp(page) {
    const storageReady = page.waitForEvent('console', {
        predicate: (msg) => String(msg.text() || '').includes('[Storage] Final load state after init'),
        timeout: 20000
    }).catch(() => null);
    await page.goto(appUrl(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });
    await storageReady;
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        const skip = page.locator('#announceDontShow');
        if (await skip.count()) await skip.check().catch(() => {});
        await page.locator('#announceGotItBtn').click().catch(() => {});
        await announce.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    }
    const onboarding = page.locator('#onboardingDialog');
    if (await onboarding.isVisible().catch(() => false)) {
        const skip = page.locator('#onboardingSkipAllBtn');
        if (await skip.isVisible().catch(() => false)) {
            await skip.click();
            await onboarding.waitFor({ state: 'hidden', timeout: 8000 });
        }
    }
}

async function openBlankChat(page) {
    await page.evaluate(() => {
        const btn = document.getElementById('newChatBtn');
        if (!btn) throw new Error('missing newChatBtn');
        btn.click();
    });
    await page.locator('#newChatPickerModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#newChatNoCharacterBtn').click();
    await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#sendBtn').waitFor({ state: 'visible', timeout: 8000 });
}

async function openSettings(page) {
    await page.evaluate(() => {
        const open = document.getElementById('topSettingsBtn') || document.getElementById('sidebarSettingsBtn');
        if (!open) throw new Error('missing settings button');
        open.click();
    });
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
}

async function closeSettings(page) {
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
}

const browser = await chromium.launch({ headless: true });
try {
    async function runViewport(viewport, label) {
        const context = await browser.newContext({ viewport });
        const page = await context.newPage();
        page.on('pageerror', (err) => console.log('[pageerror ' + label + ']', err.message));
        await page.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        });
        await waitForApp(page);
        await openBlankChat(page);

        assert.equal(await page.locator('#composerPlusBtn').isVisible(), true, label + ': plus button visible');
        assert.equal(await page.locator('#impersonateBtn').count(), 0, label + ': old impersonate button removed');
        assert.equal(await page.locator('#mentionBtn').count(), 0, label + ': old @ button removed');
        assert.equal(await page.locator('#sendBtn').isVisible(), true, label + ': send stays visible');

        await page.locator('#composerPlusBtn').click();
        await page.locator('#composerPlusMenu').waitFor({ state: 'visible', timeout: 4000 });
        assert.equal(await page.locator('#composerPlusUploadItem').isVisible(), true, label + ': upload item visible');
        assert.equal(await page.locator('#composerPlusImpersonateItem').isVisible(), true, label + ': impersonate item visible');
        assert.equal(await page.locator('#composerPlusMentionItem').isVisible(), false, label + ': mention hidden in solo chat');

        const menuBox = await page.locator('#composerPlusMenu').boundingBox();
        const plusBox = await page.locator('#composerPlusBtn').boundingBox();
        assert.ok(menuBox && plusBox, label + ': menu and plus have boxes');
        assert.ok(menuBox.y + menuBox.height <= plusBox.y + 8, label + ': menu opens upward');

        await page.locator('#composerPlusBtn').click();
        await page.locator('#composerPlusMenu').waitFor({ state: 'hidden', timeout: 4000 });

        await openSettings(page);
        await page.locator('[data-settings-tab="interface"]').first().click();
        assert.equal(await page.locator('#showImpersonateBtn').count(), 0, label + ': impersonate setting removed');
        const streamChecked = await page.locator('#streamEnabled').isChecked();
        if (streamChecked) {
            await page.locator('label:has(#streamEnabled)').click();
        }
        await page.locator('[data-settings-tab="connection"]').first().click();
        await page.locator('#apiEndpoint').fill('https://example.test/v1/chat/completions');
        await page.locator('#apiKey').fill('sk-test-vision');
        await page.locator('#modelName').fill('test-vision');
        await page.locator('#saveApiKey').check();
        await closeSettings(page);
        await page.waitForFunction(() => {
            const send = document.getElementById('sendBtn');
            return send && !send.disabled;
        }, null, { timeout: 8000 });

        const captured = [];
        const cors = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS'
        };
        await page.route('https://example.test/**', async (route) => {
            const req = route.request();
            if (req.method() === 'OPTIONS') {
                await route.fulfill({ status: 204, headers: cors });
                return;
            }
            if (req.method() === 'POST') {
                let body = null;
                try { body = req.postDataJSON(); } catch (_) { body = req.postData(); }
                captured.push(body);
                await route.fulfill({
                    status: 200,
                    headers: Object.assign({ 'Content-Type': 'application/json' }, cors),
                    body: JSON.stringify({
                        choices: [{ message: { role: 'assistant', content: 'seen' }, finish_reason: 'stop' }],
                        usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 }
                    })
                });
                return;
            }
            await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: '{}' });
        });

        await page.locator('#composerPlusBtn').click();
        const impersonateReq = page.waitForRequest((req) => req.url().includes('example.test') && req.method() === 'POST', { timeout: 8000 });
        await page.locator('#composerPlusImpersonateItem').click();
        await impersonateReq;
        assert.ok(captured.length >= 1, label + ': impersonate sent a chat request');
        await page.waitForFunction(() => {
            const send = document.getElementById('sendBtn');
            return send && !send.disabled && !send.classList.contains('hidden');
        }, null, { timeout: 8000 });

        captured.length = 0;
        await page.locator('#messageInput').fill('');
        await page.locator('#composerImageInput').setInputFiles({
            name: 'tiny.png',
            mimeType: 'image/png',
            buffer: TINY_PNG
        });
        await page.waitForFunction(() => {
            const preview = document.getElementById('composerImagePreview');
            return preview && !preview.hidden && preview.querySelector('img');
        }, null, { timeout: 8000 });

        const sendReq = page.waitForRequest((req) => req.url().includes('example.test') && req.method() === 'POST', { timeout: 8000 });
        await page.locator('#sendBtn').click();
        await sendReq;
        assert.ok(captured.length >= 1, label + ': image send posted a request');
        const payload = captured[captured.length - 1];
        const user = (payload.messages || []).filter((m) => m && m.role === 'user').pop();
        assert.ok(user, label + ': request has a user message');
        assert.equal(Array.isArray(user.content), true, label + ': user content is multimodal array');
        assert.ok(user.content.some((part) => part && part.type === 'image_url' && part.image_url && part.image_url.url), label + ': image_url part present');

        await page.waitForFunction(() => {
            const plus = document.getElementById('composerPlusBtn');
            return plus && plus.getAttribute('aria-expanded') === 'false';
        }, null, { timeout: 4000 });

        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop');
    await runViewport({ width: 390, height: 844 }, 'mobile');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

console.log('impersonate-button-browser.test.mjs: ok');

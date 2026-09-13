/**
 * Browser check: impersonate button stays hidden until the interface
 * setting is enabled, then appears left of Send and persists.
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

async function openInterfaceSettings(page) {
    await page.evaluate(() => {
        const open = document.getElementById('topSettingsBtn') || document.getElementById('sidebarSettingsBtn');
        if (!open) throw new Error('missing settings button');
        open.click();
    });
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('[data-settings-tab="interface"]').first().click();
    await page.locator('#showImpersonateBtn').waitFor({ state: 'attached', timeout: 8000 });
    await page.locator('label:has(#showImpersonateBtn)').scrollIntoViewIfNeeded();
}

async function closeSettings(page) {
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
}

async function composerState(page) {
    return page.evaluate(() => {
        const impersonate = document.getElementById('impersonateBtn');
        const send = document.getElementById('sendBtn');
        const chat = document.getElementById('chatView');
        return {
            chatVisible: !!(chat && !chat.classList.contains('hidden')),
            impersonateHiddenClass: !!(impersonate && impersonate.classList.contains('hidden')),
            impersonateDisplay: impersonate ? getComputedStyle(impersonate).display : '',
            sendVisible: !!(send && getComputedStyle(send).display !== 'none')
        };
    });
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

        let ui = await composerState(page);
        assert.equal(ui.chatVisible, true, label + ': chat view should be open');
        assert.equal(ui.impersonateHiddenClass, true, label + ': impersonate button has hidden class by default');
        assert.equal(await page.locator('#impersonateBtn').isVisible(), false, label + ': impersonate button is not visible by default');
        assert.equal(await page.locator('#sendBtn').isVisible(), true, label + ': send button stays visible');

        await openInterfaceSettings(page);
        const toggle = page.locator('#showImpersonateBtn');
        assert.equal(await toggle.isChecked(), false, label + ': settings toggle defaults off');
        await page.locator('label:has(#showImpersonateBtn)').click();
        assert.equal(await toggle.isChecked(), true, label + ': settings toggle can be enabled');
        await closeSettings(page);

        ui = await composerState(page);
        assert.equal(ui.impersonateHiddenClass, false, label + ': hidden class removed when enabled');
        assert.equal(await page.locator('#impersonateBtn').isVisible(), true, label + ': impersonate button appears after enable');
        assert.equal(await page.locator('#sendBtn').isVisible(), true, label + ': send button still visible after enable');

        const leftOfSend = await page.evaluate(() => {
            const impersonate = document.getElementById('impersonateBtn');
            const send = document.getElementById('sendBtn');
            if (!impersonate || !send) return false;
            const a = impersonate.getBoundingClientRect();
            const b = send.getBoundingClientRect();
            return a.right <= b.left + 1;
        });
        assert.equal(leftOfSend, true, label + ': impersonate button sits left of send');

        await openInterfaceSettings(page);
        assert.equal(await page.locator('#showImpersonateBtn').isChecked(), true, label + ': enabled toggle persists when reopened');
        await page.locator('label:has(#showImpersonateBtn)').click();
        assert.equal(await page.locator('#showImpersonateBtn').isChecked(), false);
        await closeSettings(page);

        ui = await composerState(page);
        assert.equal(ui.impersonateHiddenClass, true, label + ': hidden class restored after disable');
        assert.equal(await page.locator('#impersonateBtn').isVisible(), false, label + ': impersonate button hides after disable');
        assert.equal(await page.locator('#sendBtn').isVisible(), true, label + ': send button still visible after disable');

        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop');
    await runViewport({ width: 390, height: 844 }, 'mobile');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

console.log('impersonate-button-browser.test.mjs: ok');

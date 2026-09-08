/**
 * Browser check: Request CoT defaults on; reasoning_effort is off until
 * enabled, then exposes low/medium/high/xhigh/max and persists.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8796;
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

async function openConversationSettings(page) {
    await page.evaluate(() => {
        const open = document.getElementById('sidebarSettingsBtn') || document.getElementById('topSettingsBtn');
        if (!open) throw new Error('missing settings button');
        open.click();
    });
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('[data-settings-tab="conversation"]').click();
    await page.locator('#requestCotEnabled').waitFor({ state: 'attached', timeout: 8000 });
}

async function readReasoningUi(page) {
    return page.evaluate(() => {
        const requestCot = document.getElementById('requestCotEnabled');
        const effortEnabled = document.getElementById('reasoningEffortEnabled');
        const details = document.getElementById('reasoningEffortDetails');
        const select = document.getElementById('reasoningEffort');
        return {
            requestCot: !!(requestCot && requestCot.checked),
            effortEnabled: !!(effortEnabled && effortEnabled.checked),
            detailsHidden: !!(details && details.classList.contains('hidden')),
            level: select ? select.value : '',
            options: select ? Array.from(select.options).map((opt) => opt.value) : []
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

        await openConversationSettings(page);
        await page.locator('#requestCotEnabled').scrollIntoViewIfNeeded();
        let ui = await readReasoningUi(page);
        assert.equal(ui.requestCot, true, label + ': Request CoT checkbox defaults checked');
        assert.equal(ui.effortEnabled, false, label + ': reasoning_effort checkbox defaults off');
        assert.equal(ui.detailsHidden, true, label + ': effort select stays hidden while off');
        assert.deepEqual(ui.options, ['low', 'medium', 'high', 'xhigh', 'max']);

        await page.locator('#reasoningEffortEnabled').evaluate((el) => {
            el.checked = true;
            el.dispatchEvent(new Event('change', { bubbles: true }));
        });
        ui = await readReasoningUi(page);
        assert.equal(ui.effortEnabled, true);
        assert.equal(ui.detailsHidden, false, label + ': effort select appears after enable');
        await page.locator('#reasoningEffort').scrollIntoViewIfNeeded();
        await page.locator('#reasoningEffort').selectOption('xhigh');
        await page.locator('#settingsCloseBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });

        await openConversationSettings(page);
        ui = await readReasoningUi(page);
        assert.equal(ui.effortEnabled, true, label + ': enabled setting persists on close');
        assert.equal(ui.detailsHidden, false);
        assert.equal(ui.level, 'xhigh', label + ': selected level persists on close');
        await page.locator('#settingsCloseBtn').click();
        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop');
    await runViewport({ width: 390, height: 844 }, 'mobile');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

console.log('reasoning-effort-browser.test.mjs: ok');

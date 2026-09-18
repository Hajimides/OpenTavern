/**
 * Browser check: summary temperature lives in Memory settings, defaults
 * to 0.3, persists on close; unlimited word-limit hint mentions 32768.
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

async function openMemorySettings(page) {
    await page.evaluate(() => {
        const open = document.getElementById('sidebarSettingsBtn') || document.getElementById('topSettingsBtn');
        if (!open) throw new Error('missing settings button');
        open.click();
    });
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('[data-settings-tab="memory"]').click();
    await page.locator('#summaryTemperature').waitFor({ state: 'attached', timeout: 8000 });
}

async function readSummaryTempUi(page) {
    return page.evaluate(() => {
        const slider = document.getElementById('summaryTemperature');
        const val = document.getElementById('summaryTempVal');
        const hint = document.querySelector('[data-i18n="settings_summary_max_words_hint"]');
        return {
            value: slider ? slider.value : '',
            label: val ? String(val.textContent || '').trim() : '',
            min: slider ? slider.min : '',
            max: slider ? slider.max : '',
            step: slider ? slider.step : '',
            hint: hint ? String(hint.textContent || '') : ''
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

        await openMemorySettings(page);
        await page.locator('#summaryTemperature').scrollIntoViewIfNeeded();
        let ui = await readSummaryTempUi(page);
        assert.equal(ui.value, '0.3', label + ': temperature slider defaults to 0.3');
        assert.match(ui.label, /0\.3/);
        assert.equal(ui.min, '0');
        assert.equal(ui.max, '2');
        assert.equal(ui.step, '0.05');
        assert.match(ui.hint, /32768/, label + ': unlimited hint mentions 32768 token budget');

        await page.locator('#summaryTemperature').evaluate((el) => {
            el.value = '1.15';
            el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        ui = await readSummaryTempUi(page);
        assert.equal(ui.value, '1.15', label + ': slider moves to 1.15');
        assert.match(ui.label, /1\.15/);
        await page.locator('#settingsCloseBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });

        await openMemorySettings(page);
        ui = await readSummaryTempUi(page);
        assert.equal(ui.value, '1.15', label + ': temperature persists on close');
        await page.locator('#settingsCloseBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop');
    await runViewport({ width: 390, height: 844 }, 'mobile');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

console.log('summary-request-params-browser.test.mjs: ok');

/**
 * Browser check (UI-05): the chat top bar's quick preset switch shows the active preset name
 * right after page load, without opening settings first, and never renders as an empty pill.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8803;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png'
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

async function load(page) {
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showOnboardingWizard === 'function', null, { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 10000 });
}

async function openBlankChat(page) {
    await page.locator('#newChatBtn').click();
    await page.locator('#newChatNoCharacterBtn').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 8000 });
}

async function presetButton(page) {
    return page.locator('#chatPresetSwitchBtn').evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return { text: el.textContent.trim(), width: rect.width, display: getComputedStyle(el).display };
    });
}

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });

    await load(page);
    await openBlankChat(page);
    const first = await presetButton(page);
    assert.equal(first.text, 'OpenTavern 提示顺序', 'Preset switch must show the active preset on first load');
    assert.ok(first.width > 40, `Preset switch must not collapse to an empty pill (width ${first.width})`);

    // Reload goes through init() again; the label must be there before settings is ever opened.
    await page.waitForTimeout(1200);
    await load(page);
    await page.locator('#convList [data-conv-id]').first().click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 8000 });
    const afterReload = await presetButton(page);
    assert.equal(afterReload.text, 'OpenTavern 提示顺序', 'Preset switch must show the active preset after reload');

    // Language change (now in settings) keeps it in sync.
    await page.locator('#topSettingsBtn').click();
    await page.locator('[data-settings-tab="interface"]').click();
    await page.locator('#settingsLanguageSwitcher .lang-btn[data-lang="en"]').click();
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal((await presetButton(page)).text, 'OpenTavern prompt order');

    // If it ever has no text, it is hidden instead of shown as an empty pill.
    await page.locator('#chatPresetSwitchBtn').evaluate((el) => { el.textContent = ''; });
    assert.equal((await presetButton(page)).display, 'none');

    console.log('preset-quick-switch-label-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

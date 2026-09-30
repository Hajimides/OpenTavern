/**
 * Browser check (UI-15): colour scheme.
 * - Native controls retain main's default scheme; only MomoTalk declares light.
 * - "Follow system" picks new-light or new-dark from prefers-color-scheme, updates live when the
 *   OS preference changes, and is resolved by the first-paint script after a reload (no flash).
 * - <html> no longer carries the unused "dark" class.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8815;
const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const filePath = path.join(root, rel);
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    res.writeHead(200, { 'Content-Type': filePath.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
    res.end(fs.readFileSync(filePath));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const appUrl = `http://127.0.0.1:${PORT}/index.html`;
async function load(page) {
    await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
}
async function pickTheme(page, theme) {
    await page.locator('#sidebarSettingsBtn').click();
    await page.locator('[data-settings-tab="interface"]').click();
    await page.selectOption('#uiTheme', theme);
    await page.locator('#settingsDoneBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
}
const schemes = (page) => page.evaluate(() => ({
    root: document.documentElement.style.colorScheme,
    body: getComputedStyle(document.body).colorScheme,
    select: getComputedStyle(document.getElementById('uiTheme')).colorScheme,
    classes: document.body.className
}));

const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    await load(page);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), false, 'no unused dark class on <html>');

    for (const [theme, expected] of [['classic', 'normal'], ['new-light', 'normal'], ['new-dark', 'normal'], ['momotalk', 'light']]) {
        await pickTheme(page, theme);
        const s = await schemes(page);
        assert.equal(s.root, '', `${theme}: root does not force color-scheme`);
        assert.equal(s.body, expected, `${theme}: body color-scheme`);
        assert.equal(s.select, expected, `${theme}: native controls follow`);
    }

    await pickTheme(page, 'system');
    let s = await schemes(page);
    assert.match(s.classes, /theme-new-light/, 'system + light OS -> new-light');
    assert.equal(s.root, '');
    assert.equal(s.body, 'normal');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.body.classList.contains('theme-new-dark'), null, { timeout: 5000 });
    s = await schemes(page);
    assert.equal(s.root, '', 'OS changes do not force a native colour scheme');
    assert.equal(s.body, 'normal');
    assert.equal(await page.locator('#uiTheme').inputValue(), 'system');

    // First paint after reload resolves "system" before the app script runs.
    await page.waitForTimeout(800);
    await page.goto(appUrl, { waitUntil: 'commit' });
    await page.waitForFunction(() => document.body && document.body.className.includes('theme-'), null, { timeout: 10000 });
    const firstPaint = await page.evaluate(() => ({ classes: document.body.className, root: document.documentElement.style.colorScheme }));
    assert.match(firstPaint.classes, /theme-new-dark/, 'first-paint script resolves system to the OS preference');
    assert.equal(firstPaint.root, '', 'first paint keeps main\'s native-control scheme');

    await context.close();
    console.log('color-scheme-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

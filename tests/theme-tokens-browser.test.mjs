/**
 * Browser check (UI-13): semantic Tailwind colours (text-ink-muted, bg-brand-strong, ...) resolve to
 * each theme's tokens, so one class is right in every theme; the body carries the structural classes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8813;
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
    const type = filePath.endsWith('.html') ? 'text/html; charset=utf-8' : filePath.endsWith('.json') ? 'application/json' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(fs.readFileSync(filePath));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const EXPECTED_CLASSES = {
    classic: [],
    'new-light': ['theme-workspace', 'theme-light', 'theme-new-light'],
    'new-dark': ['theme-workspace', 'theme-dark', 'theme-new-dark'],
    momotalk: ['theme-workspace', 'theme-light', 'theme-new-light', 'theme-momotalk']
};

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
    await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.id = 'tokenProbe';
        probe.className = 'text-ink-muted bg-brand-strong border border-line';
        probe.textContent = 'probe';
        document.body.appendChild(probe);
    });

    const seen = new Set();
    for (const theme of Object.keys(EXPECTED_CLASSES)) {
        await page.locator('#sidebarSettingsBtn').click();
        await page.locator('[data-settings-tab="interface"]').click();
        await page.selectOption('#uiTheme', theme);
        await page.locator('#settingsDoneBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
        // Tailwind generates the classes asynchronously the first time it sees them.
        await page.waitForFunction(() => getComputedStyle(document.getElementById('tokenProbe')).backgroundColor !== 'rgba(0, 0, 0, 0)', null, { timeout: 10000 });
        const result = await page.evaluate(() => {
            const probe = document.getElementById('tokenProbe');
            const body = getComputedStyle(document.body);
            const resolve = (value) => {
                const el = document.createElement('span');
                el.style.color = value;
                document.body.appendChild(el);
                const color = getComputedStyle(el).color;
                el.remove();
                return color;
            };
            return {
                classes: document.body.className.split(/\s+/).filter((c) => c.startsWith('theme-')),
                text: getComputedStyle(probe).color,
                background: getComputedStyle(probe).backgroundColor,
                expectedText: resolve(body.getPropertyValue('--ot-ink-muted').trim()),
                expectedBackground: resolve(body.getPropertyValue('--ot-brand-strong').trim())
            };
        });
        assert.deepEqual(result.classes.sort(), EXPECTED_CLASSES[theme].slice().sort(), `${theme}: body classes`);
        assert.equal(result.text, result.expectedText, `${theme}: text-ink-muted follows --ot-ink-muted`);
        assert.equal(result.background, result.expectedBackground, `${theme}: bg-brand-strong follows --ot-brand-strong`);
        seen.add(result.text + '|' + result.background);
    }
    assert.equal(seen.size, 4, 'the same classes render differently in each theme');
    console.log('theme-tokens-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

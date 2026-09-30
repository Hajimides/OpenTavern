/**
 * Browser check (UI-11): empty states and first-run.
 * - Without an API the composer shows a hint with a button that opens the Connection settings.
 * - The first-run wizard keeps one height, so Next stays in place across steps.
 * - A selected featured card is clearly marked.
 * - With no world books the manager explains them and offers New / Import; export and delete-all
 *   sit in a menu.
 * - "Open at start: last conversation" resumes the chat after a reload.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8812;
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

const appUrl = `http://127.0.0.1:${PORT}/index.html`;
async function load(page) {
    await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
}

const browser = await chromium.launch({ headless: true });
try {
    // First-run wizard height and card selection.
    {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.addInitScript(() => localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1'));
        const page = await context.newPage();
        await load(page);
        await page.locator('#onboardingDialog').waitFor({ state: 'visible', timeout: 8000 });
        await page.waitForTimeout(500); // opening fade-in moves the panel by a few pixels
        const positions = [];
        for (let step = 0; step < 4; step += 1) {
            await page.locator(`[data-onboarding-step="${step}"].is-active`).waitFor({ timeout: 4000 });
            positions.push(Math.round((await page.locator('#onboardingNextBtn').boundingBox()).y));
            if (step < 3) await page.locator('#onboardingSkipStepBtn').click();
        }
        assert.ok(Math.max(...positions) - Math.min(...positions) <= 2, `Next stays in place across steps (${positions.join(', ')})`);
        const mika = page.locator('#onboardingFeaturedCards [data-card-id="misono_mika"]');
        await mika.click();
        const outline = await mika.evaluate((el) => getComputedStyle(el).outlineStyle + ' ' + getComputedStyle(el).outlineWidth);
        assert.match(outline, /solid 3px/, 'Selected card has a clear outline');
        await context.close();
    }

    {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern-last-backup', String(Date.now()));
        });
        const page = await context.newPage();
        page.on('pageerror', (err) => console.log('[pageerror]', err.message));
        await load(page);
        await page.locator('#tabPublic').click();
        await page.locator('#publicSeriesGrid > [role="button"]').first().click();
        await page.locator('#publicCardsGrid > [role="button"]').first().click();
        const cardName = (await page.locator('#publicDetailName').innerText()).trim();
        await page.locator('#publicDetailImport').click();
        await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });

        // API hint.
        const hint = page.locator('#apiSetupHint');
        await hint.waitFor({ state: 'visible', timeout: 5000 });
        await page.locator('#apiSetupBtn').click();
        await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 5000 });
        assert.equal(await page.locator('[data-settings-tab="connection"]').getAttribute('aria-selected'), 'true', 'Hint opens the Connection tab');

        // Startup view: last conversation.
        await page.locator('[data-settings-tab="interface"]').click();
        await page.selectOption('#startupView', 'last-chat');
        await page.locator('#settingsDoneBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });

        // World book empty state and menu.
        await page.locator('#worldBookBtn').click();
        await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.equal(await page.locator('#wiEmptyState').isVisible(), true, 'Empty state explains world books');
        assert.equal(await page.locator('#wiEmptyNewBtn').isVisible(), true);
        assert.equal(await page.locator('#wiEmptyImportBtn').isVisible(), true);
        assert.equal(await page.locator('#wiExportBtn').isVisible(), false, 'Export sits in the menu');
        await page.locator('#wiMoreBtn').click();
        assert.equal(await page.locator('#wiExportBtn').isVisible(), true);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#wiMoreMenu').isHidden(), true);
        assert.equal(await page.locator('#worldBookModal').isHidden(), false, 'Escape in the menu closes only the menu');
        await page.locator('#wiEmptyNewBtn').click();
        await page.waitForFunction(() => document.getElementById('wiEmptyState').hidden, null, { timeout: 5000 });
        await page.locator('#wiCloseBtn').click();
        await page.waitForTimeout(1200);

        await load(page);
        await page.locator('#chatView').waitFor({ state: 'visible', timeout: 8000 });
        assert.equal((await page.locator('#chatTitle').innerText()).trim(), cardName, 'Reload resumes the last conversation');
        await context.close();
    }

    console.log('empty-states-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

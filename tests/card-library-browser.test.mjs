/**
 * Browser check (UI-10): card library and card detail.
 * - Library cards and series open from the keyboard (Enter).
 * - The public card detail shows the cover, what the card contains and its opening message,
 *   with {{user}} filled in, before anything is imported.
 * - Covers use a loading placeholder that clears once the image has loaded.
 * - The breadcrumb root leads back to the series list (no second back button).
 * - "New character" / "Import" are buttons, translated, and compact on phones so the user's own
 *   cards are on the first screen.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8811;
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

async function openContext(browser, options) {
    const context = await browser.newContext(options);
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
    return { context, page };
}

const browser = await chromium.launch({ headless: true });
try {
    {
        const { context, page } = await openContext(browser, { viewport: { width: 1280, height: 800 } });
        await page.locator('#tabPublic').click();

        // Keyboard: series folder, then a card.
        const folder = page.locator('#publicSeriesGrid > [role="button"]').first();
        await folder.waitFor({ state: 'visible', timeout: 8000 });
        assert.equal(await folder.getAttribute('tabindex'), '0');
        await folder.focus();
        await page.keyboard.press('Enter');
        const card = page.locator('#publicCardsGrid > [role="button"]').first();
        await card.waitFor({ state: 'visible', timeout: 8000 });
        assert.ok((await card.getAttribute('aria-label')).length > 0, 'Cards are labelled by their name');

        // Cover placeholder clears once images load.
        await page.waitForFunction(() => {
            const cover = document.querySelector('#publicCardsGrid .ot-cover');
            return cover && cover.classList.contains('ot-cover-loaded');
        }, null, { timeout: 10000 });

        await card.focus();
        await page.keyboard.press('Enter');
        const detail = page.locator('#publicCardDetailModal');
        await detail.waitFor({ state: 'visible', timeout: 8000 });
        assert.equal(await page.locator('#publicDetailCover').isVisible(), true, 'Detail shows the cover');
        await page.waitForFunction(() => {
            const chips = document.querySelectorAll('#publicDetailFeatures .public-detail-chip');
            return chips.length && !/正在读取/.test(document.getElementById('publicDetailFeatures').textContent);
        }, null, { timeout: 10000 });
        const greeting = (await page.locator('#publicDetailGreeting').innerText()).trim();
        assert.ok(greeting.length > 10, 'Detail previews the opening message');
        assert.doesNotMatch(greeting, /\{\{\s*(user|char)\s*\}\}/i, 'Macros are filled in for display');
        assert.doesNotMatch(await page.locator('#publicDetailDesc').innerText(), /\{\{\s*user\s*\}\}/i);
        await page.keyboard.press('Escape');
        await detail.waitFor({ state: 'hidden', timeout: 5000 });

        // Breadcrumb root is the way back.
        assert.equal(await page.locator('#publicSeriesBackBtn').isHidden(), true, 'No second back button');
        await page.locator('#publicSeriesBreadcrumbRoot').click();
        await page.locator('#publicSeriesGrid > [role="button"]').first().waitFor({ state: 'visible', timeout: 8000 });
        assert.equal(await page.locator('#publicCardsGrid').isHidden(), true);

        // Action tiles: buttons, translated.
        await page.locator('#tabMy').click();
        const tiles = page.locator('#myCardsGrid .ot-library-action-tile');
        assert.equal(await tiles.count(), 2);
        assert.equal(await tiles.first().evaluate((el) => el.tagName), 'BUTTON');
        await page.locator('#libraryView .lang-btn[data-lang="en"]').click();
        assert.match(await page.locator('#myCardsGrid').innerText(), /New character[\s\S]*Import card/);
        await context.close();
    }

    {
        const { context, page } = await openContext(browser, { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
        await page.locator('#tabPublic').click();
        await page.locator('#publicSeriesGrid > [role="button"]').first().click();
        await page.locator('#publicCardsGrid > [role="button"]').first().click();
        await page.locator('#publicDetailImport').click();
        await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
        // Import success is a toast (UI-12): a status message that can be dismissed.
        const toast = page.locator('#otToastRegion .ot-toast').first();
        await toast.waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(await toast.getAttribute('role'), 'status');
        await toast.locator('.ot-toast-close').click();
        await toast.waitFor({ state: 'detached', timeout: 3000 });
        await page.locator('#hamburgerBtn').click();
        await page.locator('#sidebar.open').waitFor({ state: 'attached', timeout: 5000 });
        await page.waitForTimeout(400);
        await page.locator('#sidebarCloseBtn').click();
        await page.locator('#libraryView').waitFor({ state: 'visible', timeout: 8000 });
        if (await page.locator('#sidebar.open').count()) {
            await page.locator('#sidebarBackdrop').click({ position: { x: 360, y: 400 }, force: true });
        }
        await page.locator('#tabMy').click();
        const tileHeight = await page.locator('#myCardsGrid .ot-library-action-tile').first().evaluate((el) => el.getBoundingClientRect().height);
        assert.ok(tileHeight <= 90, `Action tiles are compact on phones (${Math.round(tileHeight)}px)`);
        const userCardTop = await page.locator('#myCardsGrid > [role="button"]').first().evaluate((el) => el.getBoundingClientRect().top);
        assert.ok(userCardTop < 812 - 100, `The user's first card starts on the first screen (top ${Math.round(userCardTop)}px)`);
        await context.close();
    }

    console.log('card-library-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

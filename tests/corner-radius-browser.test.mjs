/**
 * Browser check: one corner scale per theme.
 * - The "new character" and "import" tiles match the character cards beside them:
 *   same corner radius, dashed border, and the same height in a shared row.
 * - Workspace themes (new-light, new-dark, momotalk) use 8px small buttons, 12px fields,
 *   16px cards and sections, 24px dialog shells. Cards inside a dialog are smaller than the dialog.
 * - The composer's input and its buttons share one radius; underlined tabs keep a straight underline.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end(); return;
    }
    res.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript' })[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

const radius = (page, selector) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
const radii = (page, selector) => page.evaluate((selector) => [...new Set(Array.from(document.querySelectorAll(selector))
    .filter((el) => el.getClientRects().length)
    .map((el) => getComputedStyle(el).borderTopLeftRadius))], selector);

const browser = await chromium.launch({ headless: true });
try {
    for (const theme of ['classic', 'new-light', 'new-dark', 'momotalk']) {
        const workspace = theme !== 'classic';
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern-last-backup', String(Date.now()));
        });
        const page = await context.newPage();
        page.on('pageerror', (err) => console.log('[pageerror]', err.message));
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'));
        await page.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
        await page.locator('[data-settings-tab="interface"]').click();
        await page.selectOption('#uiTheme', theme);
        await page.locator('#settingsDoneBtn').click();

        // Import a public card so the library has a character card next to the action tiles.
        await page.locator('#tabPublic').click();
        await page.locator('#publicSeriesGrid > *').first().click();
        await page.locator('#publicCardsGrid > *').first().click();
        await page.locator('#publicDetailImport').click();
        await page.locator('#chatView').waitFor({ state: 'visible' });

        if (workspace) {
            const composer = await Promise.all(['#messageInput', '#sendBtn', '#composerPlusBtn'].map((s) => radius(page, s)));
            assert.deepEqual(composer, ['12px', '12px', '12px'], `${theme}: composer input and buttons share a radius`);
            assert.equal(await radius(page, '#newChatBtn'), '12px', `${theme}: new chat matches the sidebar cards`);
        }

        await page.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
        await page.locator('#settingsModal:not(.hidden)').waitFor();
        for (const tab of ['connection', 'conversation', 'memory', 'interface']) {
            await page.locator(`[data-settings-tab="${tab}"]`).click();
            assert.deepEqual(await radii(page, '#settingsContent input:not([type=range]):not([type=checkbox]):not([type=radio]), #settingsContent select, #settingsContent textarea'),
                ['12px'], `${theme}/${tab}: settings fields share a radius`);
            if (workspace) {
                const sections = await radii(page, '#settingsContent .glass.rounded-2xl, #settingsContent .st-preset-manager, #settingsContent .user-persona-manager, #settingsContent .settings-danger-zone');
                assert.ok(sections.every((r) => r === '16px'), `${theme}/${tab}: sections inside settings share the 16px radius (${sections})`);
            }
        }
        assert.equal(await radius(page, '#settingsDialog'), '24px', `${theme}: settings dialog shell`);
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden' });

        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'));
        if (await page.locator('#libraryView').isHidden()) await page.locator('#sidebarCloseBtn').click();
        await page.locator('#tabMy').click();
        await page.locator('#myCardsGrid > .group').first().waitFor();
        const grid = await page.evaluate(() => Array.from(document.querySelectorAll('#myCardsGrid > *')).map((el) => {
            const cs = getComputedStyle(el), r = el.getBoundingClientRect();
            return { tile: el.classList.contains('ot-library-action-tile'), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), radius: cs.borderTopLeftRadius, style: cs.borderTopStyle };
        }));
        const card = grid.find((item) => !item.tile);
        for (const tile of grid.filter((item) => item.tile)) {
            assert.equal(tile.radius, card.radius, `${theme}: action tile radius matches the character cards`);
            assert.equal(tile.style, 'dashed', `${theme}: action tiles keep their dashed border`);
            assert.equal(tile.width, card.width, `${theme}: action tile width matches the character cards`);
            if (tile.top === card.top) assert.ok(Math.abs(tile.height - card.height) <= 1, `${theme}: action tile height ${tile.height} matches card ${card.height}`);
        }
        if (workspace) {
            assert.equal(card.radius, '16px', `${theme}: cards use the 16px radius`);
            const tab = await page.locator('#tabMy').evaluate((el) => { const cs = getComputedStyle(el); return [cs.borderTopLeftRadius, cs.borderBottomLeftRadius]; });
            assert.deepEqual(tab, ['8px', '0px'], `${theme}: underlined tabs keep a straight underline`);
        }
        await context.close();
    }
    console.log('corner-radius-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

/**
 * Browser check (UI-01): overlays form a stack.
 * - Every overlay exposes dialog semantics.
 * - Opening one moves focus inside; Tab cannot reach the page behind it; closing returns focus.
 * - Escape closes only the top overlay (a confirm over settings closes alone).
 * - Overlays that the old Escape list missed (public card detail) close with Escape.
 * - On a phone, Escape closes an open dialog before the sidebar drawer behind it.
 * - Escape on the first-run wizard means "later": it closes without being marked complete.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8805;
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
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]') && typeof window.showOnboardingWizard === 'function', null, { timeout: 20000 });
}

async function focusInside(page, selector) {
    await page.waitForFunction((sel) => {
        const el = document.querySelector(sel);
        return el && el.contains(document.activeElement) && document.activeElement !== el;
    }, selector, { timeout: 3000 });
}

const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await load(page);

    const semantics = await page.evaluate(() => Array.from(document.querySelectorAll('.modal-overlay'))
        .filter((el) => el.getAttribute('role') !== 'dialog' || el.getAttribute('aria-modal') !== 'true')
        .map((el) => el.id));
    assert.deepEqual(semantics, [], 'Every overlay must be a modal dialog for assistive tech');
    assert.equal(await page.locator('#settingsModal').getAttribute('aria-labelledby') !== null, true, 'Settings dialog must be labelled by its heading');

    // Focus moves in, stays in, and comes back.
    await page.locator('#sidebarSettingsBtn').focus();
    await page.keyboard.press('Enter');
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await focusInside(page, '#settingsModal');
    for (let i = 0; i < 60; i += 1) {
        await page.keyboard.press('Tab');
        const escaped = await page.evaluate(() => {
            const active = document.activeElement;
            if (!active || active === document.body) return null;
            return document.getElementById('settingsModal').contains(active) ? null : (active.id || active.tagName);
        });
        assert.equal(escaped, null, `Tab must not reach the page behind settings (step ${i})`);
    }

    // A confirm opened from settings: Escape cancels it and leaves settings open.
    await page.locator('[data-settings-tab="interface"]').click();
    await page.locator('#clearOPFSBtn').click();
    await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.locator('#appDialogModal').waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await page.locator('#settingsModal').isHidden(), false, 'Escape on the confirm must not also close settings');
    assert.equal(page.url(), appUrl, 'Cancelling the clear-data confirm must not reload the page');
    await page.keyboard.press('Escape');
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'sidebarSettingsBtn', 'Closing returns focus to the control that opened it');

    // Public card detail was missing from the old Escape list.
    await page.locator('#tabPublic').click();
    await page.locator('#publicSeriesGrid > *').first().click();
    await page.locator('#publicCardsGrid > *').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#publicCardsGrid > *').first().click();
    const detail = page.locator('#publicCardDetailModal');
    await detail.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await detail.getAttribute('role'), 'dialog');
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden', timeout: 5000 });

    // World book: controls in a closed <details> are not part of the Tab cycle, so Shift+Tab on
    // the first control wraps to the real last one, and Tab from there returns to the first.
    await page.locator('#publicCardsGrid > *').first().click();
    await page.locator('#publicDetailImport').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#worldBookBtn').click();
    await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#wiEmptyNewBtn').click();
    await page.locator('#wiAddEntryBtn').click();
    assert.ok(await page.locator('#worldBookModal details:not([open]) input').count() > 0, 'Precondition: the entry editor has a closed section with fields');
    const firstInWorldBook = await page.evaluate(() => {
        const first = Array.from(document.querySelectorAll('#worldBookModal button, #worldBookModal input, #worldBookModal select, #worldBookModal textarea, #worldBookModal summary'))
            .find((el) => !el.disabled && el.getClientRects().length);
        first.focus();
        return first.id || first.outerHTML.slice(0, 60);
    });
    await page.keyboard.press('Shift+Tab');
    const wrapped = await page.evaluate(() => {
        const active = document.activeElement;
        return { inside: document.getElementById('worldBookModal').contains(active), id: active.id || active.outerHTML.slice(0, 60), hiddenSection: !!(active.closest('details:not([open])') && active.tagName !== 'SUMMARY') };
    });
    assert.ok(wrapped.inside && wrapped.id !== firstInWorldBook && !wrapped.hiddenSection, `Shift+Tab on the first world book control wraps to the last one (${JSON.stringify(wrapped)})`);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id || document.activeElement.outerHTML.slice(0, 60)), firstInWorldBook, 'Tab from the last control returns to the first');
    await context.close();

    // Phone: a dialog opened from the drawer closes before the drawer.
    const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
    await phone.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const phonePage = await phone.newPage();
    await load(phonePage);
    await phonePage.locator('#libraryHamburgerBtn').click();
    await phonePage.locator('#sidebar.open').waitFor({ state: 'attached', timeout: 5000 });
    await phonePage.waitForTimeout(400);
    await phonePage.locator('#sidebarSettingsBtn').click();
    await phonePage.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await phonePage.keyboard.press('Escape');
    await phonePage.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await phonePage.evaluate(() => document.getElementById('sidebar').classList.contains('open')), true, 'The drawer stays open until the next Escape');
    await phonePage.keyboard.press('Escape');
    await phonePage.waitForFunction(() => !document.getElementById('sidebar').classList.contains('open'), null, { timeout: 5000 });
    await phone.close();

    // Without inert support (older WebViews), Tab and Shift+Tab still cannot leave the top overlay.
    const noInert = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await noInert.addInitScript(() => {
        delete HTMLElement.prototype.inert;
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const noInertPage = await noInert.newPage();
    await load(noInertPage);
    assert.equal(await noInertPage.evaluate(() => 'inert' in HTMLElement.prototype), false, 'Precondition: inert is unavailable');
    await noInertPage.locator('#sidebarSettingsBtn').click();
    await noInertPage.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await noInertPage.locator('#settingsDiscardBtn').focus();
    const outside = () => noInertPage.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body) return 'body';
        return document.getElementById('settingsModal').contains(active) ? null : (active.id || active.tagName);
    });
    for (let i = 0; i < 40; i += 1) {
        await noInertPage.keyboard.press('Tab');
        assert.equal(await outside(), null, 'Tab stays inside settings without inert (step ' + i + ')');
    }
    for (let i = 0; i < 40; i += 1) {
        await noInertPage.keyboard.press('Shift+Tab');
        assert.equal(await outside(), null, 'Shift+Tab stays inside settings without inert (step ' + i + ')');
    }
    // Focus moved behind the overlay by script is brought back.
    await noInertPage.evaluate(() => document.getElementById('sidebarSettingsBtn').focus());
    assert.equal(await outside(), null, 'Focus behind the overlay returns to it');
    await noInert.close();

    // First-run wizard: Escape closes it but does not mark it complete.
    const fresh = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await fresh.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
    });
    const freshPage = await fresh.newPage();
    await load(freshPage);
    await freshPage.locator('#onboardingDialog').waitFor({ state: 'visible', timeout: 8000 });
    await freshPage.keyboard.press('Escape');
    await freshPage.locator('#onboardingDialog').waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await freshPage.evaluate(() => localStorage.getItem('opentavern_onboarding_completed_v1')), null, 'Escape must not complete the wizard');
    await fresh.close();

    console.log('modal-stack-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

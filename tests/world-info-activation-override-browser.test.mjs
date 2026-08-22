/**
 * Browser check: sidebar strategy button opens a dialog and click-saves
 * default / constant / off onto the active conversation.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8794;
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

async function dialogIsOpen(page) {
    return page.evaluate(() => {
        const dialog = document.getElementById('wiActivationOverrideDialog');
        return !!(dialog && (dialog.open || dialog.classList.contains('is-fallback-open')));
    });
}

async function openStrategyDialog(page) {
    await page.evaluate(() => document.getElementById('wiActivationOverrideBtn').click());
    await page.waitForFunction(() => {
        const dialog = document.getElementById('wiActivationOverrideDialog');
        return !!(dialog && (dialog.open || dialog.classList.contains('is-fallback-open')));
    }, null, { timeout: 8000 });
}

async function chooseOverride(page, value) {
    await page.locator('#wiActivationOverrideOptions [data-wi-override="' + value + '"]').click();
    await page.waitForFunction(() => {
        const dialog = document.getElementById('wiActivationOverrideDialog');
        return !(dialog && (dialog.open || dialog.classList.contains('is-fallback-open')));
    }, null, { timeout: 8000 });
}

async function buttonState(page) {
    return page.evaluate(() => {
        const btn = document.getElementById('wiActivationOverrideBtn');
        return {
            pressed: btn.getAttribute('aria-pressed'),
            active: btn.classList.contains('is-wi-override-active')
        };
    });
}

async function enterChatView(page) {
    const convItem = page.locator('#convList .conv-item').first();
    await convItem.waitFor({ state: 'visible', timeout: 15000 });
    await convItem.click();
    await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 15000 });
}

const browser = await chromium.launch({ headless: true });
try {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    desktop.on('pageerror', (err) => console.log('[desktop pageerror]', err.message));
    await desktop.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await waitForApp(desktop);
    await desktop.locator('#wiActivationOverrideBtn').waitFor({ state: 'attached', timeout: 15000 });
    await enterChatView(desktop);
    await desktop.locator('#sidebar:not(.library-mode) #wiActivationOverrideBtn').waitFor({ state: 'visible', timeout: 8000 });

    await openStrategyDialog(desktop);
    assert.equal(await dialogIsOpen(desktop), true);
    const shotDir = path.join(root, 'tmp');
    fs.mkdirSync(shotDir, { recursive: true });
    await desktop.screenshot({ path: path.join(shotDir, 'wi-override-dialog-desktop.png'), fullPage: false });
    const defaultChecked = await desktop.locator('#wiActivationOverrideOptions [data-wi-override="default"]').getAttribute('aria-checked');
    assert.equal(defaultChecked, 'true');

    await chooseOverride(desktop, 'constant');
    let state = await buttonState(desktop);
    assert.equal(state.pressed, 'true');
    assert.equal(state.active, true);

    await desktop.screenshot({ path: path.join(shotDir, 'wi-override-sidebar-desktop.png'), fullPage: false });
    await openStrategyDialog(desktop);
    const constantChecked = await desktop.locator('#wiActivationOverrideOptions [data-wi-override="constant"]').getAttribute('aria-checked');
    assert.equal(constantChecked, 'true');
    await desktop.screenshot({ path: path.join(shotDir, 'wi-override-dialog-desktop.png'), fullPage: false });
    await desktop.keyboard.press('Escape');
    assert.equal(await dialogIsOpen(desktop), false);
    state = await buttonState(desktop);
    assert.equal(state.pressed, 'true', 'Escape closes without changing the saved strategy');

    await openStrategyDialog(desktop);
    await chooseOverride(desktop, 'off');
    state = await buttonState(desktop);
    assert.equal(state.pressed, 'true');

    await openStrategyDialog(desktop);
    await chooseOverride(desktop, 'default');
    state = await buttonState(desktop);
    assert.equal(state.pressed, 'false');
    assert.equal(state.active, false);

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', (err) => console.log('[mobile pageerror]', err.message));
    await mobile.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await waitForApp(mobile);
    await openStrategyDialog(mobile);
    await mobile.screenshot({ path: path.join(shotDir, 'wi-override-dialog-mobile.png'), fullPage: false });
    const box = await mobile.locator('#wiActivationOverrideDialog').boundingBox();
    assert.ok(box, 'mobile dialog should have a box');
    assert.ok(box.y + box.height > 844 * 0.55, 'mobile dialog should sit toward the bottom of the viewport');
    await chooseOverride(mobile, 'constant');
    const mobileState = await buttonState(mobile);
    assert.equal(mobileState.pressed, 'true');

    console.log('world-info-activation-override-browser: passed');
} finally {
    await browser.close();
    server.close();
}

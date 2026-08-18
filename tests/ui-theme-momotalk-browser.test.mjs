/**
 * Browser check: Settings can switch to 桃信 and the palette tokens land.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8792;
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
    });
    await page.goto(appUrl(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });
    await storageReady;
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
        await announce.waitFor({ state: 'hidden', timeout: 8000 });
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

async function chooseTheme(page, value) {
    await page.evaluate(() => {
        const open = document.getElementById('sidebarSettingsBtn') || document.getElementById('topSettingsBtn');
        if (!open) throw new Error('missing settings button');
        open.click();
    });
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('[data-settings-tab="interface"]').click();
    await page.locator('#uiTheme').waitFor({ state: 'visible', timeout: 8000 });
    const selected = await page.evaluate((next) => {
        const el = document.getElementById('uiTheme');
        if (!el) throw new Error('missing #uiTheme');
        el.value = next;
        return el.value;
    }, value);
    if (selected !== value) {
        throw new Error('uiTheme rejected ' + value + ' (got ' + selected + ')');
    }
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
    await page.waitForTimeout(300);
}

async function readTheme(page) {
    return page.evaluate(() => {
        const body = document.body;
        const send = document.getElementById('sendBtn');
        const styles = getComputedStyle(body);
        const sendStyles = send ? getComputedStyle(send) : null;
        return {
            className: body.className,
            accent: styles.getPropertyValue('--accent').trim(),
            brand: styles.getPropertyValue('--ot-brand').trim(),
            bg: styles.getPropertyValue('--ot-bg').trim(),
            danger: styles.getPropertyValue('--ot-danger').trim(),
            colorScheme: styles.colorScheme || styles.getPropertyValue('color-scheme').trim(),
            sendBg: sendStyles ? sendStyles.backgroundColor : '',
            cached: localStorage.getItem('opentavern-ui-theme')
        };
    });
}

const browser = await chromium.launch({ headless: true });
try {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    desktop.on('pageerror', (err) => console.log('[pageerror desktop]', err.message));
    await desktop.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await waitForApp(desktop);

    await chooseTheme(desktop, 'momotalk');
    const momo = await readTheme(desktop);
    assert.match(momo.className, /theme-momotalk/);
    assert.match(momo.className, /theme-new-light/);
    assert.doesNotMatch(momo.className, /theme-new-dark/);
    assert.equal(momo.brand.toLowerCase(), '#fb90a4');
    assert.equal(momo.bg.toLowerCase(), '#f7f9fb');
    assert.equal(momo.danger.toLowerCase(), '#e56072');
    assert.equal(momo.cached, 'momotalk');
    assert.match(momo.sendBg, /rgb\(\s*251,\s*144,\s*164\s*\)/);

    const optionLabel = await desktop.locator('#uiTheme option[value="momotalk"]').innerText();
    assert.match(optionLabel, /桃信|MomoTalk/);

    await chooseTheme(desktop, 'new-dark');
    const workspace = await readTheme(desktop);
    assert.doesNotMatch(workspace.className, /theme-momotalk/);
    assert.match(workspace.className, /theme-new-dark/);
    assert.equal(workspace.brand.toLowerCase(), '#d56c4e');
    assert.equal(workspace.cached, 'new-dark');

    await chooseTheme(desktop, 'classic');
    const classic = await readTheme(desktop);
    assert.doesNotMatch(classic.className, /theme-momotalk|theme-new-light|theme-new-dark/);
    assert.equal(classic.cached, 'classic');

    await chooseTheme(desktop, 'momotalk');
    await desktop.reload({ waitUntil: 'domcontentloaded' });
    await desktop.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });
    const reloaded = await readTheme(desktop);
    assert.match(reloaded.className, /theme-momotalk/);
    assert.match(reloaded.className, /theme-new-light/);
    assert.equal(reloaded.cached, 'momotalk');
    assert.equal(reloaded.brand.toLowerCase(), '#fb90a4');
    await desktop.close();

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', (err) => console.log('[pageerror mobile]', err.message));
    await mobile.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await waitForApp(mobile);
    await chooseTheme(mobile, 'momotalk');
    const mobileTheme = await readTheme(mobile);
    assert.match(mobileTheme.className, /theme-momotalk/);
    assert.equal(mobileTheme.brand.toLowerCase(), '#fb90a4');
    assert.match(mobileTheme.sendBg, /rgb\(\s*251,\s*144,\s*164\s*\)/);
    await mobile.close();

    console.log('ui-theme-momotalk-browser: theme switch and bootstrap assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

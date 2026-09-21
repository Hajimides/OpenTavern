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

function parseCssColor(str) {
    const value = String(str || '').trim();
    if (!value) return null;
    if (value[0] === '#') {
        const hex = value.slice(1);
        const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
        if (full.length < 6) return null;
        return [
            parseInt(full.slice(0, 2), 16),
            parseInt(full.slice(2, 4), 16),
            parseInt(full.slice(4, 6), 16),
            1
        ];
    }
    const match = value.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?/i);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
}

function colorsClose(a, b, tol) {
    if (!a || !b) return false;
    const limit = tol == null ? 2 : tol;
    return Math.abs(a[0] - b[0]) <= limit
        && Math.abs(a[1] - b[1]) <= limit
        && Math.abs(a[2] - b[2]) <= limit;
}

async function ensureBlankChat(page) {
    const chatVisible = await page.locator('#chatView:not(.hidden)').isVisible().catch(() => false);
    if (chatVisible) return;
    await page.evaluate(() => {
        const btn = document.getElementById('newChatBtn');
        if (!btn) throw new Error('missing newChatBtn');
        btn.click();
    });
    await page.locator('#newChatPickerModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#newChatNoCharacterBtn').click();
    await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 8000 });
}

async function ensureWorldBookMoveBtn(page) {
    await page.evaluate(() => {
        const btn = document.getElementById('worldBookBtn');
        if (!btn) throw new Error('missing worldBookBtn');
        btn.click();
    });
    await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
    while (await page.locator('.world-book-up-btn').count() < 2) {
        await page.locator('#wiNewBookBtn').click();
        const back = page.locator('#wiEntryList').getByText('返回世界书列表');
        await back.waitFor({ timeout: 8000 });
        await back.click();
        await page.locator('.world-book-up-btn').first().waitFor({ timeout: 8000 });
    }
}

async function assertLightSurfaceContrast(page, label) {
    await ensureBlankChat(page);
    await page.locator('#composerPlusBtn').click();
    await page.locator('#composerPlusMenu').waitFor({ state: 'visible', timeout: 4000 });
    const plusColors = await page.evaluate(() => {
        const item = document.getElementById('composerPlusUploadItem');
        const bodyStyles = getComputedStyle(document.body);
        return {
            item: item ? getComputedStyle(item).color : '',
            ink: bodyStyles.getPropertyValue('--ot-ink').trim()
        };
    });
    const plusRgb = parseCssColor(plusColors.item);
    const inkRgb = parseCssColor(plusColors.ink);
    assert.ok(plusRgb, label + ': plus menu item has a parsed color');
    assert.ok(inkRgb, label + ': --ot-ink is parseable');
    assert.ok(
        colorsClose(plusRgb, inkRgb, 3),
        label + ': plus menu text should use --ot-ink (got ' + plusColors.item + ', expected ' + plusColors.ink + ')'
    );
    assert.ok(
        !colorsClose(plusRgb, parseCssColor('#e4e4e7'), 8),
        label + ': plus menu text must not stay the dark-theme gray'
    );
    await page.locator('#composerPlusBtn').click();
    await page.locator('#composerPlusMenu').waitFor({ state: 'hidden', timeout: 4000 });

    await ensureWorldBookMoveBtn(page);
    const moveColors = await page.evaluate(() => {
        const btn = document.querySelector('.world-book-move-btn:not(:disabled)') || document.querySelector('.world-book-move-btn');
        const bodyStyles = getComputedStyle(document.body);
        const styles = btn ? getComputedStyle(btn) : null;
        return {
            color: styles ? styles.color : '',
            background: styles ? styles.backgroundColor : '',
            muted: bodyStyles.getPropertyValue('--ot-ink-muted').trim(),
            accentSoft: bodyStyles.getPropertyValue('--ot-accent-soft').trim()
        };
    });
    const moveRgb = parseCssColor(moveColors.color);
    const mutedRgb = parseCssColor(moveColors.muted);
    const bgRgb = parseCssColor(moveColors.background);
    const accentRgb = parseCssColor(moveColors.accentSoft);
    assert.ok(moveRgb, label + ': world-book move button has a parsed color');
    assert.ok(
        colorsClose(moveRgb, mutedRgb, 3),
        label + ': world-book move color should use --ot-ink-muted (got ' + moveColors.color + ', expected ' + moveColors.muted + ')'
    );
    assert.ok(bgRgb, label + ': world-book move button has a parsed background');
    assert.ok(
        bgRgb[3] >= 0.9 && colorsClose(bgRgb, accentRgb, 8),
        label + ': world-book move background should be opaque --ot-accent-soft (got ' + moveColors.background + ', expected ' + moveColors.accentSoft + ')'
    );
    await page.locator('#wiCloseBtn').click();
    await page.locator('#worldBookModal').waitFor({ state: 'hidden', timeout: 8000 });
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
    await assertLightSurfaceContrast(desktop, 'momotalk desktop');

    await chooseTheme(desktop, 'new-light');
    const newLight = await readTheme(desktop);
    assert.match(newLight.className, /theme-new-light/);
    assert.doesNotMatch(newLight.className, /theme-momotalk|theme-new-dark/);
    assert.equal(newLight.cached, 'new-light');
    await assertLightSurfaceContrast(desktop, 'new-light desktop');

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
    // closeSettings() debounces persistState by 450ms; wait for that snapshot
    // so reload does not hydrate the previous theme over the cache key.
    await desktop.waitForTimeout(1200);
    const storageReady = desktop.waitForEvent('console', {
        predicate: (msg) => String(msg.text() || '').includes('[Storage] Final load state after init'),
        timeout: 20000
    });
    await desktop.reload({ waitUntil: 'domcontentloaded' });
    await storageReady;
    await desktop.waitForFunction(() => document.body.classList.contains('theme-momotalk'), null, { timeout: 20000 });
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
    await assertLightSurfaceContrast(mobile, 'momotalk mobile');
    await mobile.close();

    console.log('ui-theme-momotalk-browser: theme switch and bootstrap assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

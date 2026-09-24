/**
 * Browser check: regex-beautified st-item status bars render as chips, not gray code.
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

async function dismissGlassDialogs(page, times = 6) {
    const dialog = page.locator('#appDialogModal');
    const ok = page.locator('#appDialogOkBtn');
    for (let i = 0; i < times; i += 1) {
        const visible = await dialog.isVisible().catch(() => false);
        if (!visible) break;
        if (await ok.isVisible().catch(() => false)) {
            await ok.click();
            await dialog.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
        } else {
            break;
        }
    }
}

const screenshotDir = path.join(root, 'tmp');
fs.mkdirSync(screenshotDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });

    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
        await announce.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    }
    const onboarding = page.locator('#onboardingDialog');
    if (await onboarding.isVisible().catch(() => false)) {
        const skip = page.locator('#onboardingSkipAllBtn');
        if (await skip.isVisible().catch(() => false)) {
            await skip.click();
            await onboarding.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
        }
    }

    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid').getByText('导入角色卡', { exact: true }).click();
    await page.locator('#importModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#importFileInput').setInputFiles(path.join(root, 'tests', 'fixtures', 'st-item-status-bar-card.json'));
    for (let i = 0; i < 6; i++) {
        await page.waitForFunction(() => {
            const grid = document.getElementById('myCardsGrid');
            const dialog = document.getElementById('appDialogModal');
            return !!(grid && /StatusBar Chip/.test(grid.textContent || '')) ||
                !!(dialog && !dialog.classList.contains('hidden'));
        }, null, { timeout: 15000 });
        if (await page.locator('#myCardsGrid').getByText('StatusBar Chip', { exact: false }).count()) break;
        await dismissGlassDialogs(page, 1);
    }

    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid').getByText('StatusBar Chip', { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#myCardsGrid').getByText('StatusBar Chip', { exact: false }).first().click();
    await page.waitForSelector('#chatView:not(.hidden)', { timeout: 10000 });
    await page.waitForSelector('.msg-bubble details.st-item', { timeout: 8000 });

    const probe = await page.evaluate(() => {
        const bubble = document.querySelector('.msg-assistant .msg-bubble');
        const items = Array.from(document.querySelectorAll('.msg-bubble details.st-item'));
        const location = document.querySelector('.msg-bubble details.theme-orange');
        const visible = bubble ? bubble.innerText : '';
        return {
            stItemCount: items.length,
            preCount: document.querySelectorAll('.msg-bubble pre').length,
            commentVisible: /<!--/.test(visible),
            rawDetailsVisible: /<details class=/.test(visible),
            hasLocation: /地点/.test(visible),
            widget: !!document.querySelector('.ot-inline-html-widget'),
            locationBtnBg: location && location.querySelector('.st-btn')
                ? getComputedStyle(location.querySelector('.st-btn')).backgroundColor
                : ''
        };
    });

    assert.equal(probe.stItemCount, 2);
    assert.equal(probe.preCount, 0, 'status bar must not render as a gray code block');
    assert.equal(probe.commentVisible, false);
    assert.equal(probe.rawDetailsVisible, false);
    assert.equal(probe.widget, true);
    assert.equal(probe.hasLocation, true);
    assert.match(probe.locationBtnBg, /244,\s*162,\s*97/);

    await page.locator('.msg-bubble details.theme-orange summary').first().click();
    await page.waitForFunction(() => {
        const el = document.querySelector('.msg-bubble details.theme-orange');
        return !!(el && el.open);
    }, null, { timeout: 4000 });

    const expanded = await page.evaluate(() => {
        const content = document.querySelector('.msg-bubble details.theme-orange .st-content');
        return {
            text: content ? content.textContent.trim() : '',
            bg: content ? getComputedStyle(content).backgroundColor : ''
        };
    });
    assert.match(expanded.text, /京都大学 吉田南1号馆 社团招新摊位/);
    assert.match(expanded.bg, /255,\s*246,\s*238/);

    await page.screenshot({ path: path.join(screenshotDir, 'st-item-status-bar-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, 'st-item-status-bar-mobile.png') });
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

console.log('st-item-status-bar-browser: all assertions passed');

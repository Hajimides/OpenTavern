/**
 * Browser check: chats on the same character card can be renamed,
 * and a custom title survives character-editor save.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8775;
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
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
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

async function importPhaseZero(page) {
    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid').getByText('导入角色卡', { exact: true }).click();
    await page.locator('#importModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#importFileInput').setInputFiles(path.join(root, 'tests', 'fixtures', 'phase0-card-v3.json'));
    await page.waitForFunction(() => {
        const grid = document.getElementById('myCardsGrid');
        const dialog = document.getElementById('appDialogModal');
        const hasCard = !!(grid && /Phase Zero/.test(grid.textContent || ''));
        const dialogOpen = !!(dialog && !dialog.classList.contains('hidden'));
        return hasCard || dialogOpen;
    }, null, { timeout: 15000 });
    await dismissGlassDialogs(page, 6);
    await page.locator('#importModal').waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
}

async function enterPhaseZeroChat(page) {
    const chatVisible = await page.locator('#chatView:not(.hidden)').isVisible().catch(() => false);
    if (!chatVisible) {
        await page.locator('#tabMy').click();
        await page.locator('#myCardsGrid').getByText('Phase Zero', { exact: false }).first().click();
    }
    await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 15000 });
}

async function openSidebarIfNeeded(page) {
    const hamburger = page.locator('#hamburgerBtn');
    if (await hamburger.isVisible().catch(() => false)) {
        const open = await page.evaluate(() => document.getElementById('sidebar')?.classList.contains('open'));
        if (!open) {
            await hamburger.click();
            await page.waitForFunction(() => document.getElementById('sidebar')?.classList.contains('open'), null, { timeout: 8000 });
        }
    }
}

async function closeSidebarIfNeeded(page) {
    await page.evaluate(() => {
        const sidebar = document.getElementById('sidebar');
        const backdrop = document.getElementById('sidebarBackdrop');
        if (sidebar) sidebar.classList.remove('open');
        if (backdrop) backdrop.classList.remove('open');
    });
}

async function createSecondChatWithCurrent(page) {
    await page.evaluate(() => document.getElementById('newChatBtn').click());
    await page.locator('#quickNewChatModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#quickNewChatWithCurrentBtn').click();
    await page.locator('#quickNewChatModal').waitFor({ state: 'hidden', timeout: 8000 });
}

async function convTitles(page) {
    return page.evaluate(() => {
        return [...document.querySelectorAll('#convList .conv-item p.text-xs.font-medium')].map((el) => el.textContent.trim());
    });
}

async function renameActiveChat(page, nextTitle, useTopBar) {
    if (useTopBar) {
        await closeSidebarIfNeeded(page);
        await page.evaluate(() => document.getElementById('chatTitle').click());
    } else {
        await openSidebarIfNeeded(page);
        await page.evaluate(() => {
            const btn = document.querySelector('#convList .conv-item.active .conv-rename-btn');
            if (!btn) throw new Error('missing conv-rename-btn');
            btn.click();
        });
    }
    const input = page.locator('#appDialogInput');
    await input.waitFor({ state: 'visible', timeout: 8000 });
    await input.fill(nextTitle);
    await page.locator('#appDialogOkBtn').click();
    await page.locator('#appDialogModal').waitFor({ state: 'hidden', timeout: 8000 });
}

const browser = await chromium.launch({ headless: true });
try {
    async function runViewport(viewport, label, useTopBar) {
        const context = await browser.newContext({ viewport });
        const page = await context.newPage();
        page.on('pageerror', (err) => console.log('[pageerror ' + label + ']', err.message));
        await page.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        });
        await waitForApp(page);
        await importPhaseZero(page);
        await enterPhaseZeroChat(page);
        await createSecondChatWithCurrent(page);
        await openSidebarIfNeeded(page);

        const idleOps = await page.evaluate(() => {
            const item = document.querySelector('#convList .conv-item');
            if (!item) throw new Error('missing conv-item');
            const rename = item.querySelector('.conv-rename-btn');
            const exp = item.querySelector('.conv-export-btn');
            const del = item.querySelector('.conv-delete-btn');
            return {
                rename: getComputedStyle(rename).opacity,
                export: getComputedStyle(exp).opacity,
                del: getComputedStyle(del).opacity
            };
        });
        assert.equal(idleOps.rename, idleOps.export, label + ': rename idle opacity should match export');
        assert.equal(idleOps.rename, idleOps.del, label + ': rename idle opacity should match delete');

        const before = await convTitles(page);
        assert.ok(before.length >= 2, label + ' should have two chats for the same card');
        assert.equal(new Set(before).size, 1, label + ' default titles for the same card should match');

        await renameActiveChat(page, '路线A', useTopBar);
        assert.equal((await page.locator('#chatTitle').innerText()).trim(), '路线A');
        const afterRename = await convTitles(page);
        assert.ok(afterRename.includes('路线A'), label + ' sidebar should show the custom title');
        assert.equal(afterRename.filter((title) => title === '路线A').length, 1);

        await openSidebarIfNeeded(page);
        await page.evaluate(() => {
            const btn = document.getElementById('charEditBtn');
            if (!btn) throw new Error('missing charEditBtn');
            btn.click();
        });
        await page.locator('#charEditorModal:not(.hidden)').waitFor({ timeout: 8000 });
        await page.evaluate(() => {
            const btn = document.getElementById('charEditorSaveBtn');
            if (!btn) throw new Error('missing charEditorSaveBtn');
            btn.click();
        });
        await page.locator('#charEditorModal').waitFor({ state: 'hidden', timeout: 8000 });
        assert.equal((await page.locator('#chatTitle').innerText()).trim(), '路线A', label + ' custom title must survive character save');

        await openSidebarIfNeeded(page);
        await page.evaluate(() => {
            const other = document.querySelector('#convList .conv-item:not(.active)');
            if (!other) throw new Error('missing other conversation');
            other.click();
        });
        const otherTitle = (await page.locator('#chatTitle').innerText()).trim();
        assert.notEqual(otherTitle, '路线A', label + ' the other chat should keep its default title');
        assert.match(otherTitle, /Phase Zero/);

        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop', false);
    await runViewport({ width: 390, height: 844 }, 'mobile', true);
    console.log('conversation-rename-browser: ok / all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

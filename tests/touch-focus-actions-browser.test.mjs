/**
 * Browser check (UI-06): actions that appear on hover are also reachable without hover.
 * - Keyboard focus inside a message or card reveals its actions.
 * - On devices that cannot hover (any width, e.g. a tablet), actions are always shown.
 * - On touch devices, every visible control has at least a 44×44 hit area.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8806;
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
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]') && typeof window.showOnboardingWizard === 'function', null, { timeout: 20000 });
    return { context, page };
}

// Imports the first public card and opens its chat (the greeting has swipe + action buttons).
async function openCardChat(page) {
    await page.locator('#tabPublic').click();
    await page.locator('#publicSeriesGrid > *').first().click();
    await page.locator('#publicCardsGrid > *').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#publicCardsGrid > *').first().click();
    await page.locator('#publicDetailImport').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#messagesContainer .msg-actions').first().waitFor({ state: 'attached', timeout: 8000 });
}

const opacity = (locator) => locator.evaluate((el) => Number(getComputedStyle(el).opacity));

const browser = await chromium.launch({ headless: true });
try {
    // Desktop with a mouse: hidden until hover, but keyboard focus reveals them.
    {
        const { context, page } = await openContext(browser, { viewport: { width: 1280, height: 800 } });
        await openCardChat(page);
        const actions = page.locator('#messagesContainer .msg-actions').first();
        await page.mouse.move(5, 5);
        await page.waitForTimeout(400); // opacity transition
        assert.equal(await opacity(actions), 0, 'Precondition: message actions are hidden without hover on desktop');
        await actions.locator('.msg-action-btn').first().focus();
        await page.waitForTimeout(250);
        assert.equal(await opacity(actions), 1, 'Keyboard focus on a message action must reveal the action row');

        await page.locator('#sidebarCloseBtn').click();
        await page.locator('#tabMy').click();
        const cardDelete = page.locator('#myCardsGrid .char-delete-btn').first();
        await cardDelete.waitFor({ state: 'attached', timeout: 8000 });
        await page.mouse.move(5, 5);
        await cardDelete.focus();
        await page.waitForTimeout(250);
        const revealed = await cardDelete.evaluate((el) => ({ opacity: Number(getComputedStyle(el).opacity), pointer: getComputedStyle(el).pointerEvents }));
        assert.deepEqual(revealed, { opacity: 1, pointer: 'auto' }, 'Keyboard focus must reveal the card delete control');
        await context.close();
    }

    // Tablet (touch, 820px wide): above the old 767px breakpoint, but it cannot hover.
    {
        const { context, page } = await openContext(browser, { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });
        assert.equal(await page.evaluate(() => matchMedia('(hover: none)').matches || matchMedia('(pointer: coarse)').matches), true, 'Precondition: tablet context cannot hover');
        await openCardChat(page);
        const actions = page.locator('#messagesContainer .msg-actions').first();
        assert.equal(await opacity(actions), 1, 'Message actions must be visible on a touch tablet');
        const small = await page.evaluate(() => {
            const onTop = (el) => {
                const r = el.getBoundingClientRect();
                if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
                const hit = document.elementFromPoint(Math.min(innerWidth - 1, r.left + r.width / 2), Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)));
                return !!hit && (hit === el || el.contains(hit));
            };
            return Array.from(document.querySelectorAll('#chatView button, #chatView [role="tab"], #chatView select, #messagesContainer .msg-action-btn'))
                .filter((el) => !el.closest('.msg-bubble') && onTop(el))
                .map((el) => ({ el, r: el.getBoundingClientRect() }))
                .filter(({ r }) => r.width < 44 || r.height < 44)
                .map(({ el, r }) => `${el.id || el.className.split(' ')[0]} ${Math.round(r.width)}×${Math.round(r.height)}`);
        });
        assert.deepEqual(small, [], 'Chat controls on a touch device must be at least 44×44');
        await context.close();
    }

    console.log('touch-focus-actions-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

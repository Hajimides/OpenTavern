/**
 * Browser check (UI-09): reading comfort.
 * - By default a wide screen shows a centred message column of about 46 characters per line.
 * - Reading width and message text size apply as soon as they are picked and persist after Done.
 * - Type floor: no visible text under 10px; no visible control text under 12px.
 * - Card names wrap to two lines and keep the full name as a tooltip.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8810;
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

// Characters per line of the first assistant bubble: text box width / font size (CJK glyphs are ~1em).
const bubbleMetrics = (page) => page.evaluate(() => {
    const bubble = document.querySelector('#messagesContainer .msg-bubble');
    const style = getComputedStyle(bubble);
    const inner = bubble.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const fontSize = parseFloat(style.fontSize);
    return { fontSize, charsPerLine: inner / fontSize, width: bubble.getBoundingClientRect().width };
});

async function openInterfaceSettings(page) {
    await page.locator('#topSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('[data-settings-tab="interface"]').click();
}

const tinyText = (page) => page.evaluate(() => {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.nodeValue.trim()) continue;
        const el = node.parentElement;
        if (!el || el.closest('script, style, .msg-bubble, iframe')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight) continue;
        const s = getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none') continue;
        const size = parseFloat(s.fontSize);
        // Count badges inside buttons (history count, favorites count) are exempt from the control floor.
        const isBadge = el.matches('.msg-history-count, .msg-swipe-count, [id$="CountBadge"]');
        const inControl = !isBadge && !!el.closest('button, select');
        if (size < 10 || (inControl && size < 12)) out.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${node.nodeValue.trim().slice(0, 16)}" ${size}px`);
    }
    return out;
});

const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await load(page);
    assert.deepEqual(await tinyText(page), [], 'Library: no text below the type floor');

    await page.locator('#tabPublic').click();
    await page.locator('#publicSeriesGrid > *').first().click();
    const firstName = page.locator('#publicCardsGrid .ot-name-clamp').first();
    await firstName.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await firstName.getAttribute('title'), (await firstName.textContent()).trim(), 'Card name keeps the full name as a tooltip');
    const nameLines = await firstName.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
    assert.ok(nameLines <= 2, `Card names show at most two lines (got ${nameLines})`);

    await page.locator('#publicCardsGrid > *').first().click();
    await page.locator('#publicDetailImport').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#messagesContainer .msg-bubble').first().waitFor({ state: 'visible', timeout: 8000 });

    assert.equal(await page.evaluate(() => document.body.getAttribute('data-reading-width')), 'medium');
    const medium = await bubbleMetrics(page);
    assert.ok(medium.charsPerLine >= 36 && medium.charsPerLine <= 48, `Default column is about 46 characters (got ${medium.charsPerLine.toFixed(1)})`);
    assert.deepEqual(await tinyText(page), [], 'Chat: no text below the type floor');

    // Live preview, then Done to persist.
    await openInterfaceSettings(page);
    await page.selectOption('#readingWidth', 'full');
    await page.selectOption('#chatFontSize', '18');
    const full = await bubbleMetrics(page);
    assert.equal(full.fontSize, 18, 'Text size applies immediately');
    assert.ok(full.width > medium.width + 200, 'Full width applies immediately');
    await page.locator('#settingsDoneBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
    await page.waitForTimeout(1200);

    await load(page);
    assert.equal(await page.evaluate(() => document.body.getAttribute('data-reading-width')), null, 'Full width persists (no column limit)');
    assert.equal(await page.evaluate(() => document.body.getAttribute('data-chat-font-size')), '18', 'Text size persists');

    // Discard puts the saved layout back.
    await page.locator('#convList .conv-item').first().click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 8000 });
    await openInterfaceSettings(page);
    await page.selectOption('#readingWidth', 'narrow');
    assert.equal(await page.evaluate(() => document.body.getAttribute('data-reading-width')), 'narrow');
    await page.locator('#settingsDiscardBtn').click();
    assert.equal(await page.evaluate(() => document.body.getAttribute('data-reading-width')), null, 'Discard restores the saved width');

    await context.close();
    console.log('reading-layout-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

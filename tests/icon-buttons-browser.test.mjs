/**
 * Browser check (UI-14): controls use the shared SVG icon set.
 * No visible button shows an emoji, a bare glyph (× ✕ ✎ ‹ › ←) or a placeholder word (Set, Sum,
 * IMPORT, Chat) as its content, and every icon reference points at a symbol in the sprite.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8814;
const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const filePath = path.join(root, rel);
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    const ext = path.extname(filePath);
    const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.json' ? 'application/json' : ext === '.png' ? 'image/png' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(fs.readFileSync(filePath));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const scan = (page) => page.evaluate(() => {
    const bad = [];
    const glyphOnly = /^(?:[×✕✎‹›←✓]|\p{Extended_Pictographic}|Set|Sum|SUM|IMPORT|Import|Chat|Group)$/u;
    document.querySelectorAll('button, [role="button"], #charAvatar').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        const text = (el.textContent || '').trim();
        if (glyphOnly.test(text) || /\p{Extended_Pictographic}/u.test(text)) bad.push(`${el.id || el.className.toString().split(' ')[0]} "${text}"`);
    });
    const missing = Array.from(document.querySelectorAll('use')).map((u) => u.getAttribute('href'))
        .filter((href) => href && href.startsWith('#') && !document.querySelector(href));
    return { bad, missing: [...new Set(missing)] };
});

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
    assert.ok(await page.locator('#otIconSprite symbol').count() >= 8, 'icon sprite is present');

    // Blank chat: placeholder avatar.
    await page.locator('#newChatBtn').click();
    await page.locator('#newChatNoCharacterBtn').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 8000 });
    let result = await scan(page);
    assert.deepEqual(result, { bad: [], missing: [] }, 'blank chat');

    // Character chat: sidebar card tools, greeting swipe, conversation actions, library cards.
    await page.locator('#sidebarCloseBtn').click();
    await page.locator('#tabPublic').click();
    await page.locator('#publicSeriesGrid > [role="button"]').first().click();
    await page.locator('#publicCardsGrid > [role="button"]').first().click();
    await page.locator('#publicDetailImport').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#messagesContainer .msg-wrapper').first().hover();
    result = await scan(page);
    assert.deepEqual(result, { bad: [], missing: [] }, 'character chat');
    assert.ok(await page.locator('#charEditBtn svg use').count() === 1, 'card edit tool is an icon');

    await page.locator('#worldBookBtn').click();
    await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
    result = await scan(page);
    assert.deepEqual(result, { bad: [], missing: [] }, 'world book manager');
    await page.keyboard.press('Escape');

    await page.locator('#sidebarCloseBtn').click();
    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid .group').first().hover();
    result = await scan(page);
    assert.deepEqual(result, { bad: [], missing: [] }, 'my cards');

    console.log('icon-buttons-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

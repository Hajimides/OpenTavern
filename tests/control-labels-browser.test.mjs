/**
 * Browser check (UI-03): control names follow the UI language, language buttons expose their
 * pressed state, library tabs behave as a keyboard tablist, and the public card detail is
 * translated. In English, no control label, title or placeholder may stay in Chinese.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8802;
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

// Attributes that may legitimately contain Chinese in the English UI:
// - language buttons use each language's own name;
// - the storage badge tooltip is built by the storage status code (tracked separately);
// - labels that carry user/card data (card and conversation names).
const CJK_ALLOWED = ['.lang-btn', '#storageStatus', '#announceCloseBtn',
    // Card and series names are data: grid cards are labelled by their name (UI-10).
    '#publicCardsGrid [role="button"]', '#publicSeriesGrid [role="button"]', '#myCardsGrid [role="button"]', '.ot-name-clamp'];

async function chineseControlLabels(page, cardName) {
    return page.evaluate(({ allowed, cardName }) => {
        const found = [];
        document.querySelectorAll('[title], [aria-label], [placeholder]').forEach((el) => {
            if (allowed.some((selector) => el.matches(selector))) return;
            for (const attr of ['title', 'aria-label', 'placeholder']) {
                const value = el.getAttribute(attr);
                if (!value || !/[一-鿿]/.test(value)) continue;
                if (cardName && value.includes(cardName)) continue;
                found.push(`${el.id || el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]} ${attr}="${value}"`);
            }
        });
        return found;
    }, { allowed: CJK_ALLOWED, cardName });
}

async function pressedLanguages(page) {
    return page.evaluate(() => Array.from(document.querySelectorAll('.lang-btn'))
        .filter((btn) => btn.getAttribute('aria-pressed') === 'true')
        .map((btn) => btn.getAttribute('data-lang')));
}

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showOnboardingWizard === 'function', null, { timeout: 20000 });

    // init() syncs the language buttons once state has loaded.
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 10000 });
    const initialPressed = await pressedLanguages(page);
    assert.ok(initialPressed.length >= 2 && initialPressed.every((lang) => lang === 'zh-CN'), `zh-CN buttons must start pressed, got ${initialPressed}`);
    assert.equal(await page.locator('#sendBtn').getAttribute('aria-label'), '发送消息');

    await page.locator('#libraryView .lang-btn[data-lang="en"]').click();
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    const enPressed = await pressedLanguages(page);
    assert.ok(enPressed.length >= 2 && enPressed.every((lang) => lang === 'en'), `Every language switcher must mark English as pressed, got ${enPressed}`);
    assert.equal(await page.locator('#libraryView .lang-btn[data-lang="zh-TW"]').getAttribute('aria-label'), '繁體中文');

    const names = await page.evaluate(() => ({
        send: document.getElementById('sendBtn').getAttribute('aria-label'),
        stop: document.getElementById('stopBtn').getAttribute('aria-label'),
        menu: document.getElementById('hamburgerBtn').getAttribute('aria-label'),
        settings: document.getElementById('topSettingsBtn').getAttribute('aria-label'),
        mention: document.getElementById('mentionPillClear').getAttribute('aria-label'),
        search: document.getElementById('librarySearch').getAttribute('aria-label'),
        tabs: document.getElementById('libraryTabs').getAttribute('aria-label')
    }));
    assert.deepEqual(names, {
        send: 'Send message',
        stop: 'Stop generating',
        menu: 'Open menu',
        settings: 'Settings',
        mention: 'Clear @ mention',
        search: 'Search cards',
        tabs: 'Card library sections'
    });

    // Library tabs: arrow keys move selection and focus; Home/End jump to the ends.
    await page.locator('#tabMy').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#tabPublic').getAttribute('aria-selected'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'tabPublic');
    assert.equal(await page.locator('#tabMy').getAttribute('tabindex'), '-1');
    await page.keyboard.press('End');
    assert.equal(await page.locator('#tabContributors').getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#tabMy').getAttribute('aria-selected'), 'true', 'ArrowRight wraps to the first tab');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#tabContributors').getAttribute('aria-selected'), 'true', 'ArrowLeft wraps to the last tab');

    // Public card detail in English.
    await page.locator('#tabPublic').click();
    await page.locator('#publicSeriesGrid > *').first().click();
    const firstCard = page.locator('#publicCardsGrid > *').first();
    await firstCard.waitFor({ state: 'visible', timeout: 8000 });
    await firstCard.click();
    const detail = page.locator('#publicCardDetailModal');
    await detail.waitFor({ state: 'visible', timeout: 8000 });
    const detailText = await detail.innerText();
    assert.match(detailText, /\bTags\b/i);
    assert.match(detailText, /\bDescription\b/i);
    assert.doesNotMatch(detailText, /^(标签|简介)$/m);
    assert.match(detailText, /Author: /);
    assert.equal((await page.locator('#publicDetailImport').innerText()).trim(), 'Import and start chatting');
    assert.equal(await page.locator('#publicDetailClose').getAttribute('aria-label'), 'Close');
    const cardName = (await page.locator('#publicDetailName').innerText()).trim();

    // Import to reach the chat view with message actions, then check the library card controls.
    await page.locator('#publicDetailImport').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#messagesContainer .msg-action-btn').first().waitFor({ state: 'attached', timeout: 8000 });
    const chatLeftovers = await chineseControlLabels(page, cardName);
    assert.deepEqual(chatLeftovers, [], 'English chat view must not keep Chinese control labels');

    await page.locator('#sidebarCloseBtn').click();
    await page.locator('#libraryView').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#tabMy').click();
    const cardDelete = page.locator('#myCardsGrid .char-delete-btn').first();
    await cardDelete.waitFor({ state: 'attached', timeout: 8000 });
    assert.equal(await cardDelete.getAttribute('aria-label'), 'Remove character card');
    const libraryLeftovers = await chineseControlLabels(page, cardName);
    assert.deepEqual(libraryLeftovers, [], 'English library must not keep Chinese control labels');

    // Hover still reveals the card delete control now that CSS no longer matches the title text.
    const cardEl = page.locator('#myCardsGrid .group').first();
    await cardEl.hover();
    assert.equal(await cardDelete.evaluate((el) => getComputedStyle(el).pointerEvents), 'auto');

    console.log('control-labels-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

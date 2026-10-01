/**
 * Browser check (UI-07): chat top bar and sidebar structure.
 * - Desktop top bar shows at most five controls; no language switcher; settings is an icon.
 * - Summary and archive live in a keyboard-operable "more" menu.
 * - A default "Chat with X" title shows just X, keeping the full title as a tooltip.
 * - On a phone the title keeps room for the character name.
 * - Sidebar uses words/icons instead of WI/AN; the storage badge is hidden on IndexedDB.
 * - Interface language is switched from settings.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8807;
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
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
    return { context, page };
}

async function openCardChat(page) {
    await page.locator('#tabPublic').click();
    await page.locator('#publicSeriesGrid > *').first().click();
    await page.locator('#publicCardsGrid > *').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#publicCardsGrid > *').first().click();
    const name = (await page.locator('#publicDetailName').innerText()).trim();
    await page.locator('#publicDetailImport').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
    return name;
}

// Points the API at a mocked endpoint, sends one message and waits for the reply to finish.
async function sendMockedMessage(page) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    await page.route('https://example.test/**', async (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        return route.fulfill({
            status: 200,
            headers: Object.assign({ 'Content-Type': 'application/json' }, cors),
            body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hello back' }, finish_reason: 'stop' }] })
        });
    });
    await page.locator('#topSettingsBtn').click();
    await page.locator('[data-settings-tab="interface"]').first().click();
    if (await page.locator('#streamEnabled').isChecked()) await page.locator('label:has(#streamEnabled)').click();
    await page.locator('[data-settings-tab="connection"]').first().click();
    await page.locator('#apiEndpoint').fill('https://example.test/v1/chat/completions');
    await page.locator('#apiKey').fill('sk-test-topbar');
    await page.locator('#modelName').fill('test-topbar');
    await page.locator('#saveApiKey').check();
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
    await page.waitForFunction(() => !document.getElementById('sendBtn').disabled, null, { timeout: 8000 });
    await page.locator('#messageInput').fill('hi');
    await page.locator('#sendBtn').click();
    await page.locator('#messagesContainer').getByText('hello back').waitFor({ timeout: 10000 });
    await page.waitForFunction(() => !document.getElementById('sendBtn').disabled, null, { timeout: 8000 });
}

// Starts enough new chats with the current character that the sidebar list overflows.
async function fillConversationList(page) {
    for (let i = 0; i < 14; i++) {
        if (!(await page.locator('#sidebar.open').count())) await page.locator('#hamburgerBtn').click();
        await page.locator('#newChatBtn').click();
        await page.locator('#quickNewChatWithCurrentBtn').click();
        await page.locator('#quickNewChatModal').waitFor({ state: 'hidden', timeout: 3000 });
    }
    await page.waitForTimeout(400);
}

const visibleTopBarControls = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#chatTopBar .topbar-actions button'))
    .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]');
    })
    .map((el) => el.id || el.className));

const browser = await chromium.launch({ headless: true });
try {
    {
        const { context, page } = await openContext(browser, { viewport: { width: 1280, height: 800 } });
        assert.equal(await page.locator('#storageStatus').isHidden(), true, 'Storage badge is hidden while IndexedDB is the backend');
        assert.match(await page.locator('#sidebar').innerText(), /提示词/);

        const cardName = await openCardChat(page);
        const sidebarText = await page.locator('#sidebar').innerText();
        assert.doesNotMatch(sidebarText, /^(WI|AN)$/m, 'Sidebar must not use WI/AN abbreviations');
        assert.match(sidebarText, /作者注释/);
        const controls = await visibleTopBarControls(page);
        assert.ok(controls.length <= 5, `Desktop top bar shows at most 5 controls, got ${controls.join(', ')}`);
        assert.equal(await page.locator('#chatView .lang-btn').count(), 0, 'No language switcher in the chat view');
        assert.equal((await page.locator('#topSettingsBtn').innerText()).trim(), '', 'Settings is an icon, not the text "Set"');
        assert.equal(await page.locator('#topSettingsBtn svg').count(), 1);

        assert.equal((await page.locator('#chatTitle').innerText()).trim(), cardName, 'Default title shows the character name');
        assert.match(await page.locator('#chatTitle').getAttribute('title'), new RegExp(cardName.replace(/[()（）]/g, '.')), 'Full title stays available as a tooltip');

        // More menu: keyboard and pointer.
        await page.locator('#chatMoreBtn').focus();
        await page.keyboard.press('Enter');
        const menu = page.locator('#chatMoreMenu');
        await menu.waitFor({ state: 'visible', timeout: 3000 });
        assert.equal(await page.locator('#chatMoreBtn').getAttribute('aria-expanded'), 'true');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'summarizeBtn', 'Opening the menu focuses its first item');
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'archiveBtn');
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden', timeout: 3000 });
        assert.equal(await page.evaluate(() => document.activeElement.id), 'chatMoreBtn', 'Escape returns focus to the menu button');
        await page.locator('#chatMoreBtn').click();
        await page.locator('#summarizeBtn').click();
        // With only a greeting the summary action explains there is nothing to summarize yet.
        await page.locator('#summaryManagerModal:not(.hidden), #appDialogModal:not(.hidden)').first().waitFor({ timeout: 5000 });
        assert.equal(await menu.isHidden(), true, 'Choosing an item closes the menu');
        await page.keyboard.press('Escape');

        // Starting and finishing a generation re-renders the preset panel, which used to re-translate the
        // whole page and reset the header to the empty-chat labels ("新对话" / "未加载角色").
        const subtitle = (await page.locator('#chatSubtitle').innerText()).trim();
        assert.notEqual(subtitle, '未加载角色', 'A character chat shows the character in the subtitle');
        await sendMockedMessage(page);
        assert.equal((await page.locator('#chatTitle').innerText()).trim(), cardName, 'Title survives a generation');
        assert.equal((await page.locator('#chatSubtitle').innerText()).trim(), subtitle, 'Subtitle survives a generation');

        // Language from settings.
        await page.locator('#topSettingsBtn').click();
        await page.locator('[data-settings-tab="interface"]').click();
        await page.locator('#settingsLanguageSwitcher .lang-btn[data-lang="en"]').click();
        assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
        assert.equal(await page.locator('#settingsLanguageSwitcher .lang-btn[data-lang="en"]').getAttribute('aria-pressed'), 'true');
        assert.equal((await page.locator('#chatTitle').innerText()).trim(), cardName, 'Title survives opening settings and switching language');
        assert.equal((await page.locator('#chatSubtitle').innerText()).trim(), subtitle, 'Subtitle survives opening settings and switching language');
        await context.close();
    }

    {
        const { context, page } = await openContext(browser, { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
        const cardName = await openCardChat(page);
        const topBarText = await page.locator('#chatTopBar').innerText();
        assert.doesNotMatch(topBarText, /\bSUM\b|\bSum\b/, 'No English abbreviation in the phone top bar');
        const width = await page.locator('#chatTitle').evaluate((el) => el.getBoundingClientRect().width);
        assert.ok(width >= 110, `Phone title keeps room for about eight characters (got ${Math.round(width)}px)`);
        assert.equal((await page.locator('#chatTitle').innerText()).trim().startsWith('与 '), false, `Phone title drops the "与 " prefix for ${cardName}`);

        // Only the conversation list scrolls; the cards above it stay put.
        await fillConversationList(page);
        if (!(await page.locator('#sidebar.open').count())) await page.locator('#hamburgerBtn').click();
        await page.locator('#sidebar.open').waitFor({ timeout: 3000 });
        await page.waitForTimeout(400);
        const before = await page.locator('#newChatBtn').evaluate((el) => el.getBoundingClientRect().top);
        const list = await page.locator('#convList').evaluate((el) => {
            el.scrollTop = el.scrollHeight;
            return { scrollable: el.scrollHeight > el.clientHeight, scrollTop: el.scrollTop };
        });
        assert.ok(list.scrollable && list.scrollTop > 0, 'Phone conversation list scrolls on its own');
        assert.equal(await page.locator('#sidebarContent').evaluate((el) => getComputedStyle(el).display), 'contents', 'Phone sidebar is not one scroll area');
        assert.equal(await page.locator('#newChatBtn').evaluate((el) => el.getBoundingClientRect().top), before, 'New chat button stays put while the list scrolls');
        await context.close();
    }

    {
        // Landscape phone: too short for fixed cards, so cards and list scroll together.
        const { context, page } = await openContext(browser, { viewport: { width: 740, height: 360 }, hasTouch: true, isMobile: true });
        await openCardChat(page);
        await fillConversationList(page);
        const overflowY = await page.locator('#sidebarContent').evaluate((el) => getComputedStyle(el).overflowY);
        assert.equal(overflowY, 'auto', 'Short viewports fall back to scrolling the whole sidebar body');
        await context.close();
    }

    console.log('top-bar-layout-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

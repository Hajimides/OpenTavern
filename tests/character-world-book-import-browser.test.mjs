/**
 * Browser check: importing a second character card with its own world book
 * must not keep the previous card's book linked on the new chat.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8776;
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

function writeCard(fileName, name, bookName, content, insertionOrder) {
    const filePath = path.join(os.tmpdir(), fileName);
    fs.writeFileSync(filePath, JSON.stringify({
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: name,
            description: name,
            personality: '',
            scenario: '',
            first_mes: 'Hello, I am ' + name + '.',
            mes_example: '',
            system_prompt: '',
            post_history_instructions: '',
            creator_notes: '',
            tags: [],
            alternate_greetings: [],
            extensions: {},
            character_book: {
                name: bookName,
                entries: [
                    { id: 1, keys: [name], content: content, enabled: true, constant: true,
                        ...(insertionOrder == null ? {} : { insertion_order: insertionOrder }) }
                ]
            }
        }
    }));
    return filePath;
}

const cardAPath = writeCard('ot-wb-card-a.json', 'Alpha Lore Card', 'Alpha Lorebook', 'only alpha lore');
const injectedOrder = '<img src=x onerror="globalThis.__orderExecuted=true">';
const cardBPath = writeCard('ot-wb-card-b.json', 'Beta Lore Card', 'Beta Lorebook', 'only beta lore', injectedOrder);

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

async function importCard(page, filePath, cardName) {
    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid').getByText('导入角色卡', { exact: true }).click();
    await page.locator('#importModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#importFileInput').setInputFiles(filePath);
    await page.waitForFunction((name) => {
        const grid = document.getElementById('myCardsGrid');
        const dialog = document.getElementById('appDialogModal');
        const hasCard = !!(grid && grid.textContent && grid.textContent.indexOf(name) !== -1);
        const dialogOpen = !!(dialog && !dialog.classList.contains('hidden'));
        return hasCard || dialogOpen;
    }, cardName, { timeout: 15000 });
    await dismissGlassDialogs(page, 6);
    await page.waitForFunction((name) => {
        const grid = document.getElementById('myCardsGrid');
        return !!(grid && grid.textContent && grid.textContent.indexOf(name) !== -1);
    }, cardName, { timeout: 15000 });
    await page.locator('#importModal').waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
}

async function openCardChat(page, cardName) {
    const chatVisible = await page.locator('#chatView:not(.hidden)').isVisible().catch(() => false);
    if (!chatVisible) {
        await page.locator('#tabMy').click();
    } else {
        await page.evaluate(() => {
            const btn = document.getElementById('sidebarCloseBtn');
            if (btn) btn.click();
        });
        await page.locator('#libraryView:not(.hidden)').waitFor({ timeout: 8000 });
        await page.locator('#tabMy').click();
    }
    await page.locator('#myCardsGrid').getByText(cardName, { exact: false }).first().click();
    await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 15000 });
}

async function openWorldBookList(page) {
    await page.evaluate(() => document.getElementById('worldBookBtn').click());
    await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
    const back = page.locator('#wiEntryList').getByText('返回世界书列表');
    if (await back.isVisible().catch(() => false)) {
        await back.click();
    }
    await page.locator('.world-book-up-btn').first().waitFor({ timeout: 8000 });
}

async function linkedBookNames(page) {
    return page.evaluate(() => {
        const rows = [...document.querySelectorAll('#wiEntryList .world-book-up-btn')].map((btn) => btn.closest('.group'));
        return rows.map((row) => {
            const title = row && row.querySelector('.text-sm.font-medium');
            const name = title ? title.textContent.trim() : '';
            const linked = !!(row && (/已关联/.test(row.textContent || '') || row.querySelector('.world-book-unlink-btn')));
            return { name: name, linked: linked };
        }).filter((row) => row.name);
    });
}

async function closeWorldBook(page) {
    await page.evaluate(() => {
        const btn = document.getElementById('wiCloseBtn');
        if (btn) btn.click();
    });
    await page.locator('#worldBookModal').waitFor({ state: 'hidden', timeout: 8000 });
}

const browser = await chromium.launch({ headless: true });
try {
    async function runViewport(viewport, label) {
        const context = await browser.newContext({ viewport });
        const page = await context.newPage();
        page.on('pageerror', (err) => console.log('[pageerror ' + label + ']', err.message));
        await page.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        });
        await waitForApp(page);
        await page.locator('#myCardsGrid').waitFor({ state: 'visible', timeout: 20000 });

        await importCard(page, cardAPath, 'Alpha Lore Card');
        await importCard(page, cardBPath, 'Beta Lore Card');

        await openCardChat(page, 'Beta Lore Card');
        await openWorldBookList(page);
        let books = await linkedBookNames(page);
        const betaLinked = books.filter((row) => row.linked).map((row) => row.name);
        assert.deepEqual(betaLinked, ['Beta Lorebook'], label + ' second import should link only the new card book');
        assert.equal(books.some((row) => row.name === 'Alpha Lorebook'), true, label + ' previous book stays in the global list');
        await page.locator('#wiEntryList .group').filter({ hasText: 'Beta Lorebook' })
            .getByText('Beta Lorebook', { exact: true }).click();
        const orderText = page.locator('#wiEntryList .tabular-nums').first();
        await orderText.waitFor({ timeout: 8000 });
        assert.equal(await orderText.textContent(), injectedOrder, label + ' imported order is displayed as text');
        assert.equal(await page.locator('#wiEntryList img').count(), 0, label + ' imported order creates no HTML element');
        assert.equal(await page.evaluate(() => window.__orderExecuted === true), false,
            label + ' imported order cannot execute an event handler');
        await closeWorldBook(page);

        await openCardChat(page, 'Alpha Lore Card');
        await openWorldBookList(page);
        books = await linkedBookNames(page);
        const alphaLinked = books.filter((row) => row.linked).map((row) => row.name);
        assert.deepEqual(alphaLinked, ['Alpha Lorebook'], label + ' first card chat should keep only its own book');
        await closeWorldBook(page);

        // Keep Beta as the active chat when its library card is deleted. Its
        // conversation copy is the source of "new chat with current character".
        await openCardChat(page, 'Beta Lore Card');

        await page.evaluate(() => document.getElementById('sidebarCloseBtn').click());
        await page.locator('#libraryView:not(.hidden)').waitFor({ timeout: 8000 });
        await page.locator('#tabMy').click();
        const alphaCard = page.locator('#myCardsGrid .group').filter({ hasText: 'Alpha Lore Card' }).first();
        if (label === 'desktop') await alphaCard.hover();
        await alphaCard.locator('.char-delete-btn').click();
        await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.equal(await page.locator('#appDialogCheckboxes input').isChecked(), true, label + ' keep book is selected by default');
        await page.locator('#appDialogOkBtn').click();
        await alphaCard.waitFor({ state: 'detached', timeout: 8000 });

        await page.evaluate(() => document.getElementById('newChatBtn').click());
        await page.locator('#newChatPickerModal:not(.hidden)').waitFor({ timeout: 8000 });
        const betaCard = page.locator('#newChatPickerList .group').filter({ hasText: 'Beta Lore Card' }).first();
        if (label === 'desktop') await betaCard.hover();
        await betaCard.locator('.char-delete-btn').click();
        await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 8000 });
        await page.locator('#appDialogCheckboxes input').uncheck();
        await page.locator('#appDialogOkBtn').click();
        await betaCard.waitFor({ state: 'detached', timeout: 8000 });
        await page.locator('#newChatPickerCloseBtn').click();

        await page.evaluate(() => document.querySelector('#convList .conv-item.active').click());
        await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 8000 });
        await page.evaluate(() => document.getElementById('newChatBtn').click());
        await page.locator('#quickNewChatModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.match(await page.locator('#quickNewChatWithCurrentBtn').innerText(), /Beta Lore Card/);
        await page.locator('#quickNewChatWithCurrentBtn').click();
        await page.locator('#quickNewChatModal').waitFor({ state: 'hidden', timeout: 8000 });

        await openWorldBookList(page);
        books = await linkedBookNames(page);
        assert.equal(books.some(row => row.name === 'Alpha Lorebook'), true, label + ' default keeps the book');
        assert.equal(books.some(row => row.name === 'Beta Lorebook'), false, label + ' explicit choice deletes the exclusive book');
        await closeWorldBook(page);

        await waitForApp(page);
        await openWorldBookList(page);
        books = await linkedBookNames(page);
        assert.equal(books.some(row => row.name === 'Alpha Lorebook'), true, label + ' retained book survives reload');
        assert.equal(books.some(row => row.name === 'Beta Lorebook'), false, label + ' deleted book stays deleted after reload');
        await closeWorldBook(page);

        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop');
    await runViewport({ width: 390, height: 844 }, 'mobile');
    console.log('character-world-book-import-browser: ok / all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    try { fs.unlinkSync(cardAPath); } catch (_) {}
    try { fs.unlinkSync(cardBPath); } catch (_) {}
}

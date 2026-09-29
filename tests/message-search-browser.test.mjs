/**
 * Browser check: navbar search finds bubbles in the current chat and across all chats,
 * then jumps to the matching bubble. Background import lives in Settings.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8772;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp'
};

function createStaticServer(rootDir) {
    return http.createServer((req, res) => {
        try {
            const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
            let rel = decodeURIComponent(url.pathname);
            if (rel.includes('\0') || rel.includes('..')) {
                res.writeHead(400);
                res.end('bad path');
                return;
            }
            if (rel.endsWith('/')) rel += 'index.html';
            const filePath = path.join(rootDir, rel);
            if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
                res.writeHead(404);
                res.end('not found');
                return;
            }
            res.writeHead(200, {
                'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
                'Cache-Control': 'no-store'
            });
            res.end(fs.readFileSync(filePath));
        } catch (error) {
            res.writeHead(500);
            res.end(String(error && error.message || error));
        }
    });
}

const server = createStaticServer(root);
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('#libraryMessageSearchBtn', { state: 'attached', timeout: 15000 });

    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }

    await assert.equal(await page.locator('#libraryMessageSearchBtn').isVisible(), true);
    await assert.equal(await page.locator('#backgroundImportBtn').count(), 1);

    await page.locator('#sidebarSettingsBtn').click();
    await page.waitForSelector('#settingsModal:not(.hidden), #settingsDialog[open]', { timeout: 8000 }).catch(() => {});
    const interfaceTab = page.locator('[data-settings-tab="interface"]').first();
    await interfaceTab.click();
    await assert.equal(await page.locator('#backgroundImportBtn').isVisible(), true);
    await page.keyboard.press('Escape');

    await page.locator('#myCardsGrid').getByText('导入角色卡', { exact: true }).click();
    await page.locator('#importModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#importFileInput').setInputFiles(path.join(root, 'tests', 'fixtures', 'phase0-card-v3.json'));

    const diagnosticsOk = page.locator('#appDialogOkBtn');
    await diagnosticsOk.waitFor({ state: 'visible', timeout: 15000 });
    await diagnosticsOk.click();
    if (await diagnosticsOk.isVisible().catch(() => false)) {
        await diagnosticsOk.click();
    }

    const importedCard = page.locator('#myCardsGrid').getByText('Phase Zero', { exact: false }).first();
    const importedConv = page.locator('.conv-item').filter({ hasText: 'Phase Zero' }).first();
    try {
        await Promise.race([
            importedCard.waitFor({ state: 'visible', timeout: 15000 }),
            importedConv.waitFor({ state: 'visible', timeout: 15000 })
        ]);
    } catch (error) {
        const dump = await page.evaluate(() => ({
            myCards: document.getElementById('myCardsGrid') && document.getElementById('myCardsGrid').innerText,
            importStatus: document.getElementById('importStatus') && document.getElementById('importStatus').textContent,
            convList: document.getElementById('convList') && document.getElementById('convList').innerText
        }));
        console.log('[debug]', dump);
        throw error;
    }
    if (await importedConv.isVisible().catch(() => false)) {
        await importedConv.click();
    } else {
        await importedCard.click();
    }

    await page.waitForSelector('#chatView:not(.hidden)', { timeout: 15000 });
    await page.waitForSelector('#chatMessageSearchBtn', { state: 'visible', timeout: 8000 });
    await assert.equal(await page.locator('#chatTopBar #backgroundImportBtn').count(), 0);

    await page.locator('#chatMessageSearchBtn').click();
    await page.waitForSelector('#messageSearchDialog[open] #messageSearchInput, #messageSearchDialog.is-fallback-open #messageSearchInput', { timeout: 8000 });
    const titleCurrent = (await page.locator('#messageSearchTitle').innerText()).trim();
    assert.match(titleCurrent, /当前|目前|this chat/i);
    await page.locator('#messageSearchInput').fill('Hello');
    await page.locator('#messageSearchInput').press('Enter');
    await page.waitForSelector('#messageSearchList .msg-search-item', { timeout: 8000 });
    await page.locator('#messageSearchList .msg-search-item').first().click();
    await page.waitForFunction(() => {
        const dialog = document.getElementById('messageSearchDialog');
        return dialog && !dialog.open && !dialog.classList.contains('is-fallback-open');
    }, null, { timeout: 8000 });
    await page.waitForSelector('.mes.msg-search-flash', { state: 'attached', timeout: 8000 });
    const greetingInView = await page.locator('.mes.msg-search-flash, #messagesContainer .mes').first().evaluate((el) => {
        const mes = el.closest('.mes') || el;
        const rect = mes.getBoundingClientRect();
        return rect.top >= -40 && rect.bottom <= (window.innerHeight + 40);
    });
    assert.equal(greetingInView, true, 'Current-chat search should scroll to the matching bubble');

    // Archive lives in the top bar's "more" menu (UI-07).
    await page.locator('#chatMoreBtn').click();
    await page.locator('#archiveBtn').click();
    await page.locator('#messagesContainer .msg-wrapper').first().hover();
    await page.locator('.msg-action-btn.edit-btn').first().click();
    const editor = page.locator('.msg-edit-textarea');
    await editor.waitFor({ state: 'visible', timeout: 8000 });
    const originalText = await editor.inputValue();
    await editor.fill(originalText + ' unique-token-beta');
    await page.locator('.msg-edit-btn.primary').click();
    await page.waitForFunction(() => {
        const bubble = document.querySelector('#messagesContainer .msg-bubble');
        return bubble && /unique-token-beta/.test(bubble.innerText || '');
    }, null, { timeout: 8000 });

    const copyConv = page.locator('.conv-item').filter({ hasText: /副本|copy of|\(copy\)/i }).first();
    await copyConv.waitFor({ state: 'visible', timeout: 8000 });
    await copyConv.click();
    await page.waitForFunction(() => {
        const bubble = document.querySelector('#messagesContainer .msg-bubble');
        return bubble && !/unique-token-beta/.test(bubble.innerText || '');
    }, null, { timeout: 8000 });

    await page.locator('#newChatBtn').click();
    await page.locator('#quickNewChatModal:not(.hidden) #quickReturnToLibraryBtn').waitFor({ timeout: 8000 });
    await page.locator('#quickReturnToLibraryBtn').click();

    await page.waitForSelector('#libraryView:not(.hidden)', { timeout: 8000 });
    await page.locator('#libraryMessageSearchBtn').click();
    await page.waitForSelector('#messageSearchDialog[open] #messageSearchInput, #messageSearchDialog.is-fallback-open #messageSearchInput', { timeout: 8000 });
    const titleAll = (await page.locator('#messageSearchTitle').innerText()).trim();
    assert.match(titleAll, /所有|all chats/i);
    await page.locator('#messageSearchInput').fill('unique-token-beta');
    await page.locator('#messageSearchInput').press('Enter');
    const matchItem = page.locator('#messageSearchList .msg-search-item').filter({ hasText: /unique-token-beta/i }).first();
    await matchItem.waitFor({ state: 'visible', timeout: 8000 });
    const matchItemText = (await matchItem.innerText()).trim();
    assert.match(matchItemText, /unique-token-beta/i);
    assert.doesNotMatch(matchItemText, /副本|copy of|\(copy\)/i);
    await matchItem.click();
    await page.waitForSelector('#chatView:not(.hidden)', { timeout: 15000 });
    await page.waitForFunction(() => {
        const dialog = document.getElementById('messageSearchDialog');
        return dialog && !dialog.open && !dialog.classList.contains('is-fallback-open');
    }, null, { timeout: 8000 });
    await page.waitForSelector('.mes.msg-search-flash', { state: 'attached', timeout: 8000 });
    const title = (await page.locator('#chatTitle').innerText()).trim();
    assert.match(title, /Phase Zero/i);
    assert.doesNotMatch(title, /副本|copy of|\(copy\)/i);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await assert.equal(await page.locator('#chatMessageSearchBtn').isVisible(), true);

    console.log('message-search-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

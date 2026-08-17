/**
 * Browser check: star a greeting bubble, inspect it in the manager, jump back.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8768;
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
    '.webp': 'image/webp',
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
    await page.waitForSelector('#favoritesManagerBtn', { state: 'attached', timeout: 15000 });

    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }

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
            convList: document.getElementById('convList') && document.getElementById('convList').innerText,
            libraryHidden: document.getElementById('libraryView') && document.getElementById('libraryView').className,
            chatHidden: document.getElementById('chatView') && document.getElementById('chatView').className
        }));
        console.log('[debug]', dump);
        throw error;
    }
    if (await importedConv.isVisible().catch(() => false)) {
        await importedConv.click();
    } else {
        await importedCard.click();
    }
    await page.waitForSelector('#chatView:not(.hidden) .msg-actions .msg-fav-btn', { state: 'attached', timeout: 15000 });
    const star = page.locator('.msg-actions .msg-fav-btn').first();
    await page.locator('#messagesContainer .msg-wrapper').first().hover();
    await star.click();
    await assert.equal(await star.getAttribute('aria-pressed'), 'true');
    assert.equal(await star.evaluate((el) => !!el.closest('.msg-actions')), true);

    await page.locator('#favoritesManagerBtn').click();
    await page.waitForSelector('#favoritesManagerDialog[open] .fav-manager-jump', { timeout: 8000 });
    const preview = (await page.locator('.fav-manager-preview').first().innerText()).trim();
    assert.match(preview, /Hello|Phase Zero|I am/i);

    await page.locator('.fav-manager-jump').first().click();
    await page.waitForFunction(() => {
        const dialog = document.getElementById('favoritesManagerDialog');
        return dialog && !dialog.open && !dialog.classList.contains('is-fallback-open');
    }, null, { timeout: 8000 });

    const target = page.locator('.mes.msg-fav-flash, .mes:has(.msg-fav-btn.is-on)').first();
    await target.waitFor({ state: 'attached', timeout: 8000 });
    const inView = await page.locator('.msg-fav-btn.is-on').first().evaluate((el) => {
        const mes = el.closest('.mes') || el;
        const rect = mes.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= (window.innerHeight + 40);
    });
    assert.equal(inView, true, 'Favorited bubble should be scrolled into view');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await assert.equal(await page.locator('#favoritesManagerBtn').isVisible(), true);
    await assert.equal(await page.locator('.msg-fav-btn.is-on').first().isVisible(), true);
    await page.locator('#favoritesManagerBtn').click();
    await page.waitForSelector('#favoritesManagerDialog[open] .fav-manager-jump', { timeout: 8000 });
    await page.locator('.fav-manager-jump').first().click();
    await page.waitForFunction(() => {
        const dialog = document.getElementById('favoritesManagerDialog');
        return dialog && !dialog.open;
    }, null, { timeout: 8000 });
    await assert.equal(await page.locator('.msg-fav-btn.is-on').first().isVisible(), true);

    console.log('message-favorites-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

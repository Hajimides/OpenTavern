/**
 * Browser check: deleting a chat bubble asks for confirmation first.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8774;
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

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });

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
    await Promise.race([
        importedCard.waitFor({ state: 'visible', timeout: 15000 }),
        importedConv.waitFor({ state: 'visible', timeout: 15000 })
    ]);
    if (await importedConv.isVisible().catch(() => false)) {
        await importedConv.click();
    } else {
        await importedCard.click();
    }

    await page.waitForSelector('#chatView:not(.hidden) .msg-action-btn.del-btn', { timeout: 15000 });
    const greeting = page.locator('#messagesContainer .mes').filter({ hasText: /Hello|I am|Phase Zero/i }).first();
    await greeting.locator('.msg-wrapper').hover();

    const dialog = page.locator('#appDialogModal');
    await greeting.locator('.msg-action-btn.del-btn').click();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await page.locator('#appDialogMessage').innerText(), /确定删除这条消息/);
    assert.equal(await page.locator('#appDialogTitle').innerText(), '删除消息');

    await page.locator('#appDialogCancelBtn').click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    await assert.equal(await greeting.isVisible(), true, 'Cancel must keep the bubble');

    await greeting.locator('.msg-wrapper').hover();
    await greeting.locator('.msg-action-btn.del-btn').click();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#appDialogBackdrop').click({ position: { x: 8, y: 8 } });
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    await assert.equal(await greeting.isVisible(), true, 'Backdrop dismiss must keep the bubble');

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileGreeting = page.locator('#messagesContainer .mes').first();
    await mobileGreeting.locator('.msg-action-btn.del-btn').click();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await page.locator('#appDialogMessage').innerText(), /确定删除这条消息/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    await assert.equal(await mobileGreeting.isVisible(), true, 'Escape must keep the mobile bubble');

    await mobileGreeting.locator('.msg-action-btn.del-btn').click();
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#appDialogOkBtn').click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    await page.waitForFunction(() => document.querySelectorAll('#messagesContainer .mes').length === 0, null, { timeout: 8000 });

    console.log('message-delete-confirm-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

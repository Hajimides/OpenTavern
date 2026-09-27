/**
 * Browser check: editing a card keeps a user-uploaded cover on the library tile and chat avatar.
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
const PORT = 8783;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png'
};
const coverPath = path.join(os.tmpdir(), 'opentavern-editor-cover.png');
fs.writeFileSync(coverPath, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
));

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

async function coverSrc(page, selector) {
    return page.locator(selector).first().getAttribute('src');
}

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
    await page.locator('#myCardsGrid').getByText('Phase Zero', { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });

    const card = page.locator('#myCardsGrid .group').filter({ hasText: 'Phase Zero' });
    const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        card.locator('.char-img-btn').click({ force: true })
    ]);
    await chooser.setFiles(coverPath);
    await page.waitForFunction(() => {
        const img = document.querySelector('#myCardsGrid .group img');
        return !!(img && String(img.getAttribute('src') || '').startsWith('data:image/'));
    }, null, { timeout: 15000 });
    const uploadedSrc = await coverSrc(page, '#myCardsGrid .group img');
    assert.match(uploadedSrc, /^data:image\//);

    await page.locator('#myCardsGrid').getByText('Phase Zero', { exact: false }).first().click();
    await page.waitForSelector('#chatView:not(.hidden)', { timeout: 10000 });
    await page.locator('#charAvatar img').waitFor({ state: 'visible', timeout: 8000 });
    assert.match(await coverSrc(page, '#charAvatar img'), /^data:image\//);

    await page.locator('#charEditBtn').click();
    await page.locator('#charEditorModal:not(.hidden)').waitFor({ timeout: 8000 });
    assert.match(await page.locator('#charEditorModal h2').innerText(), /编辑角色卡|Edit Character Card/);
    await page.fill('#charEditDescription', 'Edited without replacing the cover');
    await page.locator('#charEditorSaveBtn').click();
    await page.locator('#charEditorModal').waitFor({ state: 'hidden', timeout: 8000 });

    const desktopAvatar = await coverSrc(page, '#charAvatar img');
    const desktopCard = await coverSrc(page, '#charCardAvatar img');
    const desktopLibrary = await coverSrc(page, '#myCardsGrid .group img');
    assert.match(desktopAvatar, /^data:image\//);
    assert.match(desktopCard, /^data:image\//);
    assert.match(desktopLibrary, /^data:image\//);
    assert.equal(desktopAvatar, uploadedSrc);
    assert.equal(desktopLibrary, uploadedSrc);
    await page.locator('#charAvatar img').waitFor({ state: 'visible', timeout: 8000 });

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileAvatar = page.locator('#charAvatar img');
    await mobileAvatar.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await mobileAvatar.getAttribute('src'), uploadedSrc);
    const avatarBox = await mobileAvatar.boundingBox();
    assert.ok(avatarBox && avatarBox.width > 16 && avatarBox.height > 16);
    assert.ok(avatarBox.x >= 0 && avatarBox.x < 390);

    await page.locator('#hamburgerBtn').click();
    await page.locator('#sidebar.open').waitFor({ timeout: 8000 });
    await page.locator('#sidebarCloseBtn').click();
    await page.locator('#libraryView:not(.hidden)').waitFor({ timeout: 8000 });
    const mobileLibrary = page.locator('#myCardsGrid .group img').first();
    await mobileLibrary.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await mobileLibrary.getAttribute('src'), uploadedSrc);
    const box = await mobileLibrary.boundingBox();
    assert.ok(box && box.width > 20 && box.height > 20);
    assert.ok(box.x >= 0 && box.x < 390);

    console.log('character-editor-image-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    try { fs.unlinkSync(coverPath); } catch (_) {}
}

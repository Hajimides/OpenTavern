/**
 * Browser check: world book manager list can be reordered and the order survives reload.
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
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.json': 'application/json; charset=utf-8'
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
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(fs.readFileSync(filePath));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

function appUrl() {
    return `http://127.0.0.1:${PORT}/index.html`;
}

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

async function openWorldBook(page) {
    await page.evaluate(() => document.getElementById('worldBookBtn').click());
    await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
}

async function backToBookList(page) {
    const back = page.locator('#wiEntryList').getByText('返回世界书列表');
    await back.waitFor({ timeout: 8000 });
    await back.click();
    await page.locator('.world-book-up-btn').first().waitFor({ timeout: 8000 });
}

async function createNamedBook(page, name) {
    await page.locator('#wiNewBookBtn').click();
    await page.locator('#wiBookName').waitFor({ state: 'visible', timeout: 8000 });
    await page.fill('#wiBookName', name);
    await backToBookList(page);
}

async function visibleBookNames(page) {
    return page.evaluate(() => {
        const rows = [...document.querySelectorAll('#wiEntryList .world-book-up-btn')].map((btn) => btn.closest('.group'));
        return rows.map((row) => {
            const title = row && row.querySelector('.text-sm.font-medium');
            return title ? title.textContent.trim() : '';
        }).filter(Boolean);
    });
}

async function visibleEntryNames(page) {
    return page.locator('#wiEntryList .wi-list-del').evaluateAll(buttons =>
        buttons.map(button => button.closest('.group')?.querySelector('.text-xs.font-medium')?.textContent?.trim() || '')
    );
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
        await page.locator('#worldBookBtn').waitFor({ state: 'attached', timeout: 15000 });

        await openWorldBook(page);
        await createNamedBook(page, 'Alpha Book');
        await createNamedBook(page, 'Beta Book');

        let names = await visibleBookNames(page);
        assert.deepEqual(names.slice(0, 2), ['Beta Book', 'Alpha Book'], label + ' newest book should be first');

        await page.locator('.world-book-down-btn').first().click();
        names = await visibleBookNames(page);
        assert.deepEqual(names.slice(0, 2), ['Alpha Book', 'Beta Book'], label + ' down button should swap the first two books');

        await page.locator('#wiEntryList .group').filter({ hasText: 'Alpha Book' }).first().click();
        await page.locator('#wiAddEntryBtn').click();
        await page.locator('#wiComment').fill('First Entry');
        await page.locator('#wiAddEntryBtn').click();
        await page.locator('#wiComment').fill('Second Entry');
        if (label === 'mobile') await page.locator('#wiBackToEntriesBtn').click();
        assert.deepEqual(await visibleEntryNames(page), ['First Entry', 'Second Entry']);
        await page.locator('#wiEntryList .wi-entry-up').nth(1).click();
        assert.deepEqual(await visibleEntryNames(page), ['Second Entry', 'First Entry']);
        assert.equal(await page.locator('#wiOrder').inputValue(), '100', label + ' display move keeps insertion order');

        await page.locator('#wiCloseBtn').click();
        await page.locator('#worldBookModal').waitFor({ state: 'hidden', timeout: 8000 });

        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await waitForApp(page);
        await openWorldBook(page);
        await page.locator('.world-book-up-btn').first().waitFor({ timeout: 8000 });
        names = await visibleBookNames(page);
        assert.deepEqual(names.slice(0, 2), ['Alpha Book', 'Beta Book'], label + ' order must survive reload');
        await page.locator('#wiEntryList .group').filter({ hasText: 'Alpha Book' }).first().click();
        assert.deepEqual(await visibleEntryNames(page), ['Second Entry', 'First Entry'],
            label + ' entry display order must survive reload: ' + await page.locator('#wiEntryList').innerText());

        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop');
    await runViewport({ width: 390, height: 844 }, 'mobile');
    console.log('world-book-order-browser: ok / all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

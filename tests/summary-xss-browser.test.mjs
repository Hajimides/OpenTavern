/**
 * Browser check: an imported summary id and a message preview cannot
 * become live HTML. Edit and delete still apply to that summary.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8795;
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

const hostileId = '"><img id="xss-summary" src=x onerror="window.__xss=1">';
const previewBody = '<img id="xss-preview" src=x>';
const snapshot = {
    lastSaved: Date.now(),
    stateSchemaVersion: 4,
    messageHistoryVersion: 3,
    settings: { lang: 'zh-CN', saveApiKey: false, apiKey: '', saveTtsApiKey: false, ttsApiKey: '' },
    conversations: {
        'chat-1': {
            id: 'chat-1',
            title: 'XSS Chat',
            schemaVersion: 2,
            character: { name: 'Tester' },
            messages: [
                { role: 'user', content: previewBody },
                { role: 'assistant', content: 'reply body' }
            ],
            summaries: [{
                id: hostileId,
                text: 'KEEP-SUMMARY-BODY',
                coveredStart: '<img id="xss-range">',
                coveredEnd: '<img id="xss-range-end">',
                created: Date.now()
            }]
        }
    },
    conversationOrder: ['chat-1'],
    activeConvId: 'chat-1',
    characters: { tester: { name: 'Tester' } },
    worldBooks: {},
    charactersMigrated: true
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

async function waitForApp(page) {
    const storageReady = page.waitForEvent('console', {
        predicate: (msg) => String(msg.text() || '').includes('[Storage] Final load state after init'),
        timeout: 20000
    }).catch(() => null);
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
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

const browser = await chromium.launch({ headless: true });
try {
    async function runViewport(viewport, label) {
        const context = await browser.newContext({ viewport });
        const page = await context.newPage();
        page.on('pageerror', (err) => console.log('[pageerror ' + label + ']', err.message));
        await page.addInitScript((raw) => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern-data-v1', raw);
        }, JSON.stringify(snapshot));
        await waitForApp(page);
        const dialog = page.locator('#appDialogModal');
        if (await dialog.isVisible().catch(() => false)) {
            await page.locator('#appDialogOkBtn').click().catch(() => {});
            await dialog.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
        }
        const hamburger = page.locator('#hamburgerBtn');
        if (await hamburger.isVisible().catch(() => false)) {
            const sidebarOpen = await page.evaluate(() => document.getElementById('sidebar')?.classList.contains('open'));
            if (!sidebarOpen) await hamburger.click();
        }
        await page.locator('.conv-item[data-conv-id="chat-1"]').waitFor({ state: 'attached', timeout: 15000 });
        await page.evaluate(() => {
            const item = document.querySelector('.conv-item[data-conv-id="chat-1"]');
            if (!item) throw new Error('missing XSS chat');
            item.click();
        });
        await page.locator('#chatView:not(.hidden)').waitFor({ timeout: 15000 });
        // Summary lives in the top bar's "more" menu (UI-07).
        await page.locator('#chatMoreBtn').waitFor({ state: 'visible', timeout: 15000 });
        await page.locator('#chatMoreBtn').click();
        await page.locator('#summarizeBtn').click();
        await page.locator('#summaryManagerModal:not(.hidden)').waitFor({ timeout: 8000 });
        const list = page.locator('#summaryManagerList');
        await list.getByText('KEEP-SUMMARY-BODY').waitFor({ timeout: 8000 });
        const listHtml = await list.innerHTML();
        assert.equal(listHtml.includes('xss-summary'), false, label + ': summary id must not be parsed as markup');
        assert.equal(listHtml.includes('onerror'), false, label + ': summary id handler must not be in HTML');
        assert.equal(await page.locator('#xss-summary').count(), 0, label + ': injected summary node absent');
        assert.equal(await page.evaluate(() => window.__xss), undefined, label + ': summary payload did not run');
        assert.match(await list.innerText(), /历史摘要（已压缩）/);

        await page.locator('#modeRangeBtn').click();
        await page.locator('#previewRangeBtn').click();
        const preview = page.locator('#rangePreview');
        await preview.waitFor({ timeout: 8000 });
        assert.equal(await preview.locator('img').count(), 0, label + ': preview must not parse message HTML');
        assert.match(await preview.innerText(), /<img id="xss-preview"/);

        const card = list.locator('.group').first();
        await card.hover();
        await card.locator('.summary-edit-btn').click();
        const area = card.locator('textarea');
        await area.waitFor({ timeout: 8000 });
        await area.fill('EDITED-SUMMARY-BODY');
        await area.blur();
        await list.getByText('EDITED-SUMMARY-BODY').waitFor({ timeout: 8000 });

        await card.hover();
        await list.locator('.summary-del-btn').click();
        await page.locator('#appDialogOkBtn').click();
        await list.getByText('暂无总结记录').waitFor({ timeout: 8000 });
        assert.equal(await list.getByText('EDITED-SUMMARY-BODY').count(), 0, label + ': deleted summary is gone');
        await page.locator('#summaryManagerCloseBtn').click();
        await page.locator('#summaryManagerModal').waitFor({ state: 'hidden', timeout: 8000 });
        await context.close();
    }

    await runViewport({ width: 1280, height: 800 }, 'desktop');
    await runViewport({ width: 390, height: 844 }, 'mobile');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

console.log('summary-xss-browser.test.mjs: ok');

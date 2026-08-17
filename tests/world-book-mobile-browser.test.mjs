/**
 * Browser check: world book entry list uses the remaining viewport on phones
 * instead of a 160px strip, and switches to a full-height editor when an entry is opened.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8773;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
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

async function dismissOverlays(page) {
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        const skip = page.locator('#announceDontShow');
        if (await skip.count()) await skip.check().catch(() => {});
        await page.locator('#announceGotItBtn').click().catch(() => {});
    }
}

async function openWorldBookAndCreateEntries(page) {
    await page.evaluate(() => document.getElementById('worldBookBtn').click());
    await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#wiNewBookBtn').click();
    await page.locator('#wiEntryList').getByText('返回世界书列表').waitFor({ timeout: 5000 });
    await page.locator('#wiAddEntryBtn').click();
    await page.locator('#wiEditorForm:not(.hidden)').waitFor({ timeout: 5000 });
    for (let i = 0; i < 11; i++) {
        await page.locator('#wiDuplicateBtn').click();
    }
    const backBtn = page.locator('#wiBackToEntriesBtn');
    if (await backBtn.isVisible().catch(() => false)) {
        await backBtn.click();
    }
    await page.locator('#wiEntryList').getByText('New Entry', { exact: false }).first().waitFor({ timeout: 5000 });
}

const browser = await chromium.launch({ headless: true });
try {
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', (err) => console.log('[mobile pageerror]', err.message));
    await mobile.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await mobile.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await mobile.locator('#worldBookBtn').waitFor({ state: 'attached', timeout: 15000 });
    await mobile.locator('#myCardsGrid').waitFor({ state: 'visible', timeout: 20000 });
    await dismissOverlays(mobile);
    await openWorldBookAndCreateEntries(mobile);

    const listMetrics = await mobile.evaluate(() => {
        const listPane = document.getElementById('wiListPane');
        const entryList = document.getElementById('wiEntryList');
        const editor = document.getElementById('wiEditorContainer');
        const modal = document.getElementById('worldBookModal');
        const listBox = listPane.getBoundingClientRect();
        const scrollBox = entryList.getBoundingClientRect();
        return {
            listHeight: Math.round(listBox.height),
            scrollHeight: Math.round(scrollBox.height),
            editorDisplay: getComputedStyle(editor).display,
            editing: modal.classList.contains('wi-mobile-editing'),
            visibleEntryRows: Array.from(entryList.querySelectorAll('.cursor-pointer')).filter((el) => {
                const r = el.getBoundingClientRect();
                return r.bottom > scrollBox.top && r.top < scrollBox.bottom;
            }).length
        };
    });

    assert.equal(listMetrics.editorDisplay, 'none', 'Editor pane must stay hidden while browsing entries on mobile');
    assert.equal(listMetrics.editing, false, 'Modal must not be in editing mode on the entry list');
    assert.ok(listMetrics.listHeight >= 420, 'List pane should fill the remaining phone screen, got height=' + listMetrics.listHeight);
    assert.ok(listMetrics.scrollHeight >= 280, 'Scrollable entry area should be tall enough to browse, got height=' + listMetrics.scrollHeight);
    assert.ok(listMetrics.visibleEntryRows >= 6, 'Several entries should be visible at once, got ' + listMetrics.visibleEntryRows);

    await mobile.locator('#wiEntryList').getByText('New Entry', { exact: false }).first().click();
    await mobile.locator('#wiEditorForm').waitFor({ state: 'visible', timeout: 5000 });
    await mobile.locator('#wiBackToEntriesBtn').waitFor({ state: 'visible', timeout: 5000 });

    const editorMetrics = await mobile.evaluate(() => {
        const listPane = document.getElementById('wiListPane');
        const editor = document.getElementById('wiEditorContainer');
        const form = document.getElementById('wiEditorForm');
        const modal = document.getElementById('worldBookModal');
        return {
            listDisplay: getComputedStyle(listPane).display,
            editorHeight: Math.round(editor.getBoundingClientRect().height),
            formVisible: !form.classList.contains('hidden'),
            editing: modal.classList.contains('wi-mobile-editing')
        };
    });

    assert.equal(editorMetrics.listDisplay, 'none', 'List pane must hide while editing an entry on mobile');
    assert.equal(editorMetrics.formVisible, true, 'Entry editor form must be visible after tapping an entry');
    assert.equal(editorMetrics.editing, true, 'Modal must enter mobile editing mode');
    assert.ok(editorMetrics.editorHeight >= 420, 'Editor should fill the remaining phone screen, got height=' + editorMetrics.editorHeight);

    await mobile.locator('#wiBackToEntriesBtn').click();
    await mobile.locator('#wiEntryList').getByText('New Entry', { exact: false }).first().waitFor({ state: 'visible', timeout: 5000 });
    const backMetrics = await mobile.evaluate(() => {
        const listPane = document.getElementById('wiListPane');
        const editor = document.getElementById('wiEditorContainer');
        return {
            listDisplay: getComputedStyle(listPane).display,
            editorDisplay: getComputedStyle(editor).display,
            listHeight: Math.round(listPane.getBoundingClientRect().height)
        };
    });
    assert.notEqual(backMetrics.listDisplay, 'none', 'List must return after tapping back');
    assert.equal(backMetrics.editorDisplay, 'none', 'Editor must hide again after tapping back');
    assert.ok(backMetrics.listHeight >= 420, 'List must be full height again after back, got height=' + backMetrics.listHeight);
    await mobile.close();

    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    desktop.on('pageerror', (err) => console.log('[desktop pageerror]', err.message));
    await desktop.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await desktop.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await desktop.locator('#worldBookBtn').waitFor({ state: 'attached', timeout: 15000 });
    await desktop.locator('#myCardsGrid').waitFor({ state: 'visible', timeout: 20000 });
    await dismissOverlays(desktop);
    await openWorldBookAndCreateEntries(desktop);
    await desktop.locator('#wiEntryList').getByText('New Entry', { exact: false }).first().click();

    const desktopMetrics = await desktop.evaluate(() => {
        const listPane = document.getElementById('wiListPane');
        const editor = document.getElementById('wiEditorContainer');
        const backBtn = document.getElementById('wiBackToEntriesBtn');
        const listBox = listPane.getBoundingClientRect();
        const editorBox = editor.getBoundingClientRect();
        return {
            listDisplay: getComputedStyle(listPane).display,
            editorDisplay: getComputedStyle(editor).display,
            backDisplay: getComputedStyle(backBtn).display,
            sideBySide: Math.abs(listBox.top - editorBox.top) < 8 && editorBox.left >= listBox.right - 2,
            listWidth: Math.round(listBox.width)
        };
    });
    assert.notEqual(desktopMetrics.listDisplay, 'none', 'Desktop must keep the entry list visible');
    assert.notEqual(desktopMetrics.editorDisplay, 'none', 'Desktop must keep the editor visible');
    assert.equal(desktopMetrics.backDisplay, 'none', 'Back-to-entries control is mobile-only');
    assert.equal(desktopMetrics.sideBySide, true, 'Desktop must keep the list and editor side by side');
    assert.ok(desktopMetrics.listWidth >= 250 && desktopMetrics.listWidth <= 320, 'Desktop list width should stay near 18rem, got ' + desktopMetrics.listWidth);
    await desktop.close();

    console.log('world-book-mobile-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

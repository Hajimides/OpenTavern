import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const hookTail = /(\r?\n\}\)\(\);\r?\n<\/script>\r?\n<\/body>)/;
assert.match(originalHtml, hookTail);
const testHtml = originalHtml.replace(hookTail,
    '\nwindow.__presetTest = { StorageService, state, persistState, getSafeSettingsForPersist, getActiveId: () => ensureSillyTavernPresetLibrary().activeId, getActiveContent: () => getActiveSillyTavernPreset().prompts[0]?.content, getDraft: () => pendingPresetDraft };$1');
const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const filename = path.resolve(root, relative);
    if (!filename.startsWith(root + path.sep) || !fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(filename);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' :
        ext === '.js' || ext === '.mjs' ? 'text/javascript; charset=utf-8' : 'application/octet-stream' });
    res.end(path.basename(filename) === 'index.html' ? testHtml : fs.readFileSync(filename));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ acceptDownloads: true });
    const errors = [];
    const dialogChoices = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialogChoices.shift() === false ? dialog.dismiss() : dialog.accept());
    async function loadApp() {
        const ready = page.waitForEvent('console', {
            predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 20000
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: 'domcontentloaded' });
        await ready;
        await page.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
        await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length > 0);
    }
    await loadApp();

    for (const name of ['A', 'B']) {
        const preset = { name, prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: name,
            enabled: true }], prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }] };
        await page.locator('#stPresetImportFile').setInputFiles({
            name: name + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(preset))
        });
        await page.waitForFunction(expected => document.querySelectorAll('#stPresetSelect option').length === expected,
            name === 'A' ? 2 : 3, { timeout: 15000 });
    }
    assert.deepEqual((await page.locator('#stPresetSelect option').allTextContents()).slice(1), ['A', 'B']);
    assert.equal(await page.locator('#stPresetSelect').inputValue(),
        await page.locator('#stPresetSelect option').nth(2).getAttribute('value'));

    const firstId = await page.locator('#stPresetSelect option').nth(1).getAttribute('value');
    await page.evaluate(id => {
        const select = document.getElementById('stPresetSelect');
        select.value = id;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, firstId);
    await page.waitForFunction(id => document.getElementById('stPresetSelect').value === id &&
        document.getElementById('stPresetStatus').textContent.includes('A'), firstId);
    await page.evaluate(() => {
        document.querySelector('#stPresetList [data-st-action="edit"][data-index="0"]').click();
        document.getElementById('stPromptEditorContent').value = 'A edited';
        document.getElementById('stPromptEditorSaveBtn').click();
    });
    await page.waitForFunction(() => window.__presetTest.getActiveContent() === 'A edited' &&
        !window.__presetTest.getDraft());

    const secondId = await page.locator('#stPresetSelect option').nth(2).getAttribute('value');
    await page.evaluate(() => {
        window.__originalPresetSave = window.__presetTest.StorageService.saveAll;
        window.__failedPresetSnapshots = [];
        window.__presetTest.StorageService.saveAll = async data => {
            window.__failedPresetSnapshots.push(data);
            return false;
        };
    });
    await page.evaluate(id => {
        const select = document.getElementById('stPresetSelect');
        select.value = id;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, secondId);
    await page.waitForFunction(() => window.__presetTest.getDraft()?.status === 'failed');
    assert.deepEqual(await page.evaluate(async () => {
        const ordinarySave = await window.__presetTest.persistState(true);
        return {
            ordinarySave,
            committedId: window.__presetTest.getActiveId(),
            draftId: window.__presetTest.getDraft().library.activeId,
            snapshotIds: window.__failedPresetSnapshots.map(data => data.settings.sillyTavernPresetLibrary.activeId)
        };
    }), { ordinarySave: false, committedId: firstId, draftId: secondId,
        snapshotIds: [secondId, firstId] }, 'failed switch stays a draft and ordinary saves use committed preset');
    await page.evaluate(() => {
        window.__presetTest.StorageService.saveAll = window.__originalPresetSave;
        document.getElementById('stPresetDraftRetryBtn').click();
    });
    await page.waitForFunction(id => window.__presetTest.getActiveId() === id &&
        !window.__presetTest.getDraft(), secondId);
    assert.equal(await page.evaluate(() => window.__presetTest.getActiveContent()), 'B',
        'switching to B does not inherit edits to A');
    await page.evaluate(id => {
        const select = document.getElementById('stPresetSelect');
        select.value = id;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, firstId);
    await page.waitForFunction(id => window.__presetTest.getActiveId() === id, firstId);
    assert.equal(await page.evaluate(() => window.__presetTest.getActiveContent()), 'A edited');

    const downloadPromise = page.waitForEvent('download');
    await page.evaluate(() => document.getElementById('stPresetLibraryExportBtn').click());
    const download = await downloadPromise;
    const archive = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.equal(archive.type, 'opentavern-preset-library');
    assert.equal(archive.library.items.length, 3);
    assert.equal(archive.library.activeId, firstId);
    const libraryUpload = { name: 'library.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(archive)) };
    dialogChoices.push(false);
    await page.locator('#stPresetLibraryImportFile').setInputFiles(libraryUpload);
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 5);
    assert.equal(await page.locator('#stPresetSelect option').nth(3).textContent() !== 'A', true,
        'merged presets receive distinct display names');
    await page.locator('#stPresetLibraryImportFile').setInputFiles(libraryUpload);
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 3);
    assert.equal(await page.evaluate(() => window.__presetTest.getActiveContent()), 'A edited');
    const fullDownloadPromise = page.waitForEvent('download');
    await page.evaluate(() => document.getElementById('exportAllBtn').click());
    const fullDownload = await fullDownloadPromise;
    const fullBackup = JSON.parse(fs.readFileSync(await fullDownload.path(), 'utf8'));
    assert.equal(fullBackup.type, 'opentavern-full-export');
    assert.equal(fullBackup.conversations.length, 0);
    assert.equal(fullBackup.settings.sillyTavernPresetLibrary.items.length, 3);

    await loadApp();
    await page.waitForFunction(id => document.querySelectorAll('#stPresetSelect option').length === 3 &&
        document.getElementById('stPresetSelect').value === id, firstId);
    assert.equal(await page.evaluate(() => window.__presetTest.getActiveContent()), 'A edited',
        'edited preset remains separate after reload');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => {
        document.getElementById('chatView').classList.remove('hidden');
        document.getElementById('composerPlusPresetItem').click();
    });
    assert.equal(await page.locator('#chatPresetSwitchMenu[hidden]').count(), 0);
    assert.equal(await page.locator('#chatPresetSwitchMenu [data-preset-id]').count(), 3);
    await page.evaluate(() => {
        document.getElementById('chatPresetSwitchMenu').hidden = true;
        const filter = document.getElementById('stPresetFilter');
        filter.value = 'B';
        filter.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.equal(await page.locator('#stPresetLibraryList .preset-library-row').count(), 1);
    await page.evaluate(() => document.querySelector('#stPresetLibraryList [data-library-action="delete"]').click());
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 2);
    assert.equal(await page.locator('#stPresetSelect').inputValue(), firstId, 'deleting inactive preset keeps the active one');
    await page.evaluate(() => {
        const filter = document.getElementById('stPresetFilter');
        filter.value = '';
        filter.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('stPresetDeleteBtn').click();
    });
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 1);
    await loadApp();
    assert.equal(await page.locator('#stPresetSelect option').count(), 1, 'last confirmed deletion stays deleted after reload');
    await page.evaluate(() => {
        document.getElementById('stPresetAddBtn').click();
        document.getElementById('stPromptEditorContent').value = 'Built-in custom prompt';
        document.getElementById('stPromptEditorSaveBtn').click();
    });
    await page.waitForFunction(() => !document.getElementById('stPresetExportBtn').disabled);
    await page.evaluate(() => {
        document.querySelector('#stPresetList [data-st-action="edit"][data-index="0"]').click();
        document.getElementById('stPromptEditorDeleteBtn').click();
    });
    await page.waitForFunction(() => document.getElementById('stPresetExportBtn').disabled &&
        document.getElementById('stPresetDraftControls').classList.contains('hidden'));
    await loadApp();
    assert.equal(await page.locator('#stPresetExportBtn').isDisabled(), true,
        'confirmed removal of the last built-in prompt survives reload');
    assert.deepEqual(errors, []);
    console.log('multi-preset-library-browser: passed');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

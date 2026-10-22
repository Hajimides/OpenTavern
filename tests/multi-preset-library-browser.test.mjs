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
    '\nwindow.__presetTest = { backupAccessCoordinator, activatePreset, StorageService, OPFSStorage, state, persistState, getSafeSettingsForPersist, importLibrary: importPresetLibraryFile, installLibrary: library => { state.settings.sillyTavernPresetLibrary = library; renderSillyTavernPresetSettings(); }, isReadOnly: () => presetLibraryIsReadOnly(), getActiveId: () => ensureSillyTavernPresetLibrary().activeId, getActiveContent: () => getActiveSillyTavernPreset().prompts[0]?.content, getDraft: () => pendingPresetDraft };$1');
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

// Preset and backup questions are page dialogs since UI-12. This answers confirm/prompt-style
// dialogs (those with a Cancel button) from a queue, exactly as the old native dialog handler
// did: false cancels, anything else (including an empty queue) confirms. Alerts (no Cancel) are
// acknowledged without using the queue; left open they would hold back the next page dialog.
async function answerPageDialogs(target, choices) {
    await target.exposeFunction('__nextDialogChoice', () => (choices.length ? choices.shift() : true));
    await target.addInitScript(() => {
        setInterval(async () => {
            const modal = document.getElementById('appDialogModal');
            const cancel = document.getElementById('appDialogCancelBtn');
            if (!modal || modal.classList.contains('hidden') || !cancel) return;
            if (modal.dataset.autoAnswer === 'busy') return;
            modal.dataset.autoAnswer = 'busy';
            const isAlert = cancel.style.display === 'none' || cancel.classList.contains('hidden');
            const choice = isAlert ? true : await window.__nextDialogChoice();
            (choice === false ? cancel : document.getElementById('appDialogOkBtn')).click();
            setTimeout(() => { modal.dataset.autoAnswer = ''; }, 150);
        }, 40);
    });
}

// The page makes everything behind an open dialog inert (UI-01), so scripted clicks must wait
// until the auto-answered dialog has closed.
async function settleOpenDialog(target) {
    await target.waitForFunction(() => {
        const modal = document.getElementById("appDialogModal");
        return !modal || modal.classList.contains("hidden");
    });
}

// Page dialogs are answered asynchronously: wait until the queued answers are used and no dialog is open.
async function settlePageDialogs(target, choices) {
    while (choices.length) await target.waitForTimeout(40);
    await target.waitForFunction(() => {
        const modal = document.getElementById('appDialogModal');
        return !modal || modal.classList.contains('hidden');
    });
}

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ acceptDownloads: true });
    const errors = [];
    const dialogChoices = [];
    page.on('pageerror', error => errors.push(error.message));
    await answerPageDialogs(page, dialogChoices);
    async function loadApp() {
        const ready = page.waitForEvent('console', {
            predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 20000
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: 'domcontentloaded' });
        await ready;
        await settleOpenDialog(page);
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
    await page.evaluate(async id => {
        const app = window.__presetTest;
        await app.persistState(true);
        const before = app.getActiveId();
        const lease = await app.backupAccessCoordinator.acquireRead();
        const switching = app.activatePreset(id);
        if (app.getActiveId() !== before || app.getDraft()) throw new Error('preset changed during read');
        lease.release();
        if (await switching !== true || app.getActiveId() !== id) throw new Error('queued activation failed');
    }, firstId);
    await page.evaluate(id => {
        const select = document.getElementById('stPresetSelect');
        select.value = id;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, firstId);
    await page.waitForFunction(id => document.getElementById('stPresetSelect').value === id &&
        document.getElementById('stPresetStatus').textContent.includes('A'), firstId);
    await settleOpenDialog(page);
    await page.evaluate(() => {
        document.querySelector('#stPresetList [data-st-action="edit"][data-index="0"]').click();
        document.getElementById('stPromptEditorContent').value = 'A edited';
        document.getElementById('stPromptEditorSaveBtn').click();
    });
    await page.waitForFunction(() => window.__presetTest.getActiveContent() === 'A edited' &&
        !window.__presetTest.getDraft());

    await settleOpenDialog(page);
    await page.evaluate(() => {
        document.querySelector('#stPresetList [data-st-action="edit"][data-index="0"]').click();
        document.getElementById('stPromptEditorContent').value = 'Unsaved editor text';
    });
    const extraPreset = { name: 'C', prompts: [{ identifier: 'main', content: 'C' }] };
    dialogChoices.push(false, false);
    await page.locator('#stPresetImportFile').setInputFiles({
        name: 'C.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(extraPreset))
    });
    await page.waitForFunction(() => document.getElementById('stPresetImportFile').value === '');
    assert.equal(await page.locator('#stPresetSelect option').count(), 3,
        'canceling the editor decision does not import a new active preset');
    assert.equal(await page.locator('#stPromptEditorContent').inputValue(), 'Unsaved editor text');
    await settleOpenDialog(page);
    await page.evaluate(() => document.getElementById('stPromptEditorCancelBtn').click());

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
    await settleOpenDialog(page);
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
    await settleOpenDialog(page);
    await page.evaluate(() => document.getElementById('stPresetLibraryExportBtn').click());
    const download = await downloadPromise;
    const archive = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.equal(archive.type, 'opentavern-preset-library');
    assert.equal(archive.library.items.length, 3);
    assert.equal(archive.library.activeId, firstId);
    const libraryUpload = { name: 'library.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(archive)) };
    await settleOpenDialog(page);
    await page.evaluate(() => {
        document.querySelector('#stPresetList [data-st-action="edit"][data-index="0"]').click();
        document.getElementById('stPromptEditorContent').value = 'Unsaved before library import';
    });
    dialogChoices.push(false, false, false);
    await settleOpenDialog(page);
    await page.evaluate(async json => window.__presetTest.importLibrary(new File([json], 'library.json',
        { type: 'application/json' })), JSON.stringify(archive));
    assert.equal(await page.locator('#stPresetSelect option').count(), 3,
        'canceling the editor decision does not merge the library');
    assert.equal(await page.locator('#stPromptEditorContent').inputValue(), 'Unsaved before library import');
    await settleOpenDialog(page);
    await page.evaluate(() => document.getElementById('stPromptEditorCancelBtn').click());
    dialogChoices.push(false);
    await page.locator('#stPresetLibraryImportFile').setInputFiles(libraryUpload);
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 5);
    assert.equal(await page.locator('#stPresetSelect option').nth(3).textContent() !== 'A', true,
        'merged presets receive distinct display names');
    await page.locator('#stPresetLibraryImportFile').setInputFiles(libraryUpload);
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 3);
    assert.equal(await page.evaluate(() => window.__presetTest.getActiveContent()), 'A edited');
    const fullDownloadPromise = page.waitForEvent('download');
    await settleOpenDialog(page);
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
    await settleOpenDialog(page);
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
    await settleOpenDialog(page);
    await page.evaluate(() => document.querySelector('#stPresetLibraryList [data-library-action="delete"]').click());
    try {
        await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 2, null, { timeout: 30000 });
    } catch (error) {
        console.error('Inactive preset deletion did not complete:', await page.evaluate(() => ({ draft: window.__presetTest.getDraft()?.status,
            count: document.querySelectorAll('#stPresetSelect option').length,
            editorHidden: document.getElementById('stPromptEditor').classList.contains('hidden'),
            armed: window.__presetTest.StorageService._savesArmed,
            code: window.__presetTest.StorageService._lastSaveErrorCode,
            status: window.__presetTest.StorageService._loadStatus,
            deletionButtonDisabled: document.querySelector('#stPresetLibraryList [data-library-action="delete"]')?.disabled,
            activeId: window.__presetTest.getActiveId(),
            filter: document.getElementById('stPresetFilter').value })), { dialogs: dialogChoices, errors });
        throw error;
    }
    assert.equal(await page.locator('#stPresetSelect').inputValue(), firstId, 'deleting inactive preset keeps the active one');
    // Deleting is disabled while the previous deletion is still saving.
    await page.waitForFunction(() => !window.__presetTest.getDraft() && !document.getElementById('stPresetDeleteBtn').disabled);
    await settleOpenDialog(page);
    await page.evaluate(() => {
        const filter = document.getElementById('stPresetFilter');
        filter.value = '';
        filter.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('stPresetDeleteBtn').click();
    });
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 1);
    await loadApp();
    assert.equal(await page.locator('#stPresetSelect option').count(), 1, 'last confirmed deletion stays deleted after reload');
    await settleOpenDialog(page);
    await page.evaluate(() => {
        document.getElementById('stPresetAddBtn').click();
        document.getElementById('stPromptEditorContent').value = 'Built-in custom prompt';
        document.getElementById('stPromptEditorSaveBtn').click();
    });
    await page.waitForFunction(() => !document.getElementById('stPresetExportBtn').disabled);
    await settleOpenDialog(page);
    await page.evaluate(() => {
        document.querySelector('#stPresetList [data-st-action="edit"][data-index="0"]').click();
        document.getElementById('stPromptEditorDeleteBtn').click();
    });
    await page.waitForFunction(() => document.getElementById('stPresetExportBtn').disabled &&
        document.getElementById('stPresetDraftControls').classList.contains('hidden'));
    await loadApp();
    assert.equal(await page.locator('#stPresetExportBtn').isDisabled(), true,
        'confirmed removal of the last built-in prompt survives reload');

    const futureLibrary = { version: 2, activeId: 'future', items: [
        { id: 'future', preset: { name: 'Future preset', prompts: [{ content: 'Do not erase me' }] } }
    ] };
    assert.equal(await page.evaluate(async library => {
        window.__presetTest.installLibrary(library);
        return await window.__presetTest.persistState(true);
    }, futureLibrary), true);
    await loadApp();
    assert.equal(await page.evaluate(() => window.__presetTest.isReadOnly()), true);
    assert.match(await page.locator('#stPresetStatus').textContent(), /原始数据已保留/);
    assert.equal(await page.locator('#stPresetNewBtn').isDisabled(), true);
    assert.equal(await page.locator('#stPresetLibraryImportBtn').isDisabled(), false);
    assert.deepEqual(await page.evaluate(() => ({
        version: window.__presetTest.getSafeSettingsForPersist().sillyTavernPresetLibrary.version,
        content: window.__presetTest.getSafeSettingsForPersist().sillyTavernPresetLibrary.items[0].preset.prompts[0].content
    })), { version: 2, content: 'Do not erase me' });
    const unreadableExport = page.waitForEvent('download');
    await settleOpenDialog(page);
    await page.evaluate(() => document.getElementById('stPresetLibraryExportBtn').click());
    const unreadableArchive = JSON.parse(fs.readFileSync(await (await unreadableExport).path(), 'utf8'));
    assert.equal(unreadableArchive.library.version, 2);
    assert.equal(unreadableArchive.library.items[0].preset.prompts[0].content, 'Do not erase me');
    dialogChoices.push(true);
    assert.equal(await page.evaluate(async json => window.__presetTest.importLibrary(new File([json], 'library.json',
        { type: 'application/json' })), JSON.stringify(archive)), true);
    assert.equal(await page.evaluate(() => window.__presetTest.isReadOnly()), false,
        'confirmed replacement restores normal preset controls');

    const singlePresetArchive = { ...archive, library: { ...archive.library,
        activeId: archive.library.items[1].id,
        items: archive.library.items.slice(0, 2) } };
    dialogChoices.push(true);
    assert.equal(await page.evaluate(async json => window.__presetTest.importLibrary(new File([json], 'single.json',
        { type: 'application/json' })), JSON.stringify(singlePresetArchive)), true);
    assert.equal(await page.locator('#stPresetSelect option').count(), 2);
    await page.evaluate(() => {
        const originalSet = Storage.prototype.setItem;
        const originalRemove = Storage.prototype.removeItem;
        window.__presetMarkerAttemptCount = 0;
        window.__presetRemovedCopies = [];
        Storage.prototype.setItem = function(key, value) {
            if (key === 'opentavern-preset-delete-commit-v1' && ++window.__presetMarkerAttemptCount === 1) {
                throw new DOMException('simulated quota', 'QuotaExceededError');
            }
            return originalSet.call(this, key, value);
        };
        Storage.prototype.removeItem = function(key) {
            window.__presetRemovedCopies.push(key);
            return originalRemove.call(this, key);
        };
        window.__restoreStorageMethods = () => {
            Storage.prototype.setItem = originalSet;
            Storage.prototype.removeItem = originalRemove;
        };
    });
    await settleOpenDialog(page);
    await page.evaluate(() => document.getElementById('stPresetDeleteBtn').click());
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 1 &&
        !window.__presetTest.getDraft());
    assert.deepEqual(await page.evaluate(() => {
        const marker = JSON.parse(localStorage.getItem('opentavern-preset-delete-commit-v1'));
        const current = window.__presetTest.StorageService._idbExpectedMeta;
        const result = {
            attempts: window.__presetMarkerAttemptCount,
            removedCurrent: window.__presetRemovedCopies.includes('opentavern-data-v1'),
            removedLite: window.__presetRemovedCopies.includes('opentavern-data-v1-lite'),
            markerMatches: marker.generationId === current.generationId && marker.revision === current.revision,
            recoveryUnsafe: !!window.__presetTest.StorageService._deletionRecoveryUnsafe
        };
        window.__restoreStorageMethods();
        return result;
    }), { attempts: 2, removedCurrent: true, removedLite: true,
        markerMatches: true, recoveryUnsafe: false });
    await loadApp();
    assert.equal(await page.locator('#stPresetSelect option').count(), 1,
        'failed first marker write does not resurrect the deleted preset');

    dialogChoices.push(true);
    assert.equal(await page.evaluate(async json => window.__presetTest.importLibrary(new File([json], 'single.json',
        { type: 'application/json' })), JSON.stringify(singlePresetArchive)), true);
    await page.evaluate(() => {
        const originalSet = Storage.prototype.setItem;
        const originalClear = window.__presetTest.OPFSStorage.clear;
        Storage.prototype.setItem = function(key, value) {
            if (key === 'opentavern-preset-delete-commit-v1') {
                throw new DOMException('simulated persistent quota', 'QuotaExceededError');
            }
            return originalSet.call(this, key, value);
        };
        window.__presetTest.OPFSStorage.clear = async () => { throw new Error('simulated OPFS failure'); };
        window.__restoreFailedDeletionMocks = () => {
            Storage.prototype.setItem = originalSet;
            window.__presetTest.OPFSStorage.clear = originalClear;
        };
    });
    await settleOpenDialog(page);
    await page.evaluate(() => document.getElementById('stPresetDeleteBtn').click());
    await page.waitForFunction(() => document.querySelectorAll('#stPresetSelect option').length === 1 &&
        !window.__presetTest.getDraft());
    assert.equal(await page.evaluate(() => window.__presetTest.StorageService._deletionRecoveryUnsafe), true);
    assert.match(await page.locator('#ot-storage-save-problem').textContent(), /旧应急副本未能确认清除/);
    await page.evaluate(() => window.__restoreFailedDeletionMocks());

    const legacyContext = await browser.newContext();
    const legacyPage = await legacyContext.newPage();
    const legacyErrors = [];
    const legacyDialogChoices = [];
    legacyPage.on('pageerror', error => legacyErrors.push(error.message));
    await answerPageDialogs(legacyPage, legacyDialogChoices);
    await legacyPage.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await legacyPage.waitForFunction(() => window.__presetTest && window.__presetTest.StorageService._idbExpectedKnown);
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
    const oldFullBackup = { type: 'opentavern-full-export', settings: { sillyTavernPreset: {
        name: 'Old backup', prompts: [{ identifier: 'main', name: 'Main', role: 'system',
            content: 'Legacy prompt survives', enabled: true }], promptOrder: []
    } } };
    assert.equal(await legacyPage.evaluate(async json => window.__presetTest.importLibrary(
        new File([json], 'old-full-backup.json', { type: 'application/json' })),
    JSON.stringify(oldFullBackup)), true, 'full exports made before preset libraries can be imported');
    assert.equal(await legacyPage.evaluate(() => window.__presetTest.getActiveContent()), 'Legacy prompt survives');
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => {
        document.getElementById('stPresetAddBtn').click();
        document.getElementById('stPromptEditorName').value = 'Exported draft name';
        document.getElementById('stPromptEditorRole').value = 'user';
        document.getElementById('stPromptEditorPlacement').value = 'in_chat';
        document.getElementById('stPromptEditorDepth').value = '3';
        document.getElementById('stPromptEditorContent').value = 'Unsaved export body';
    });
    const beforeDraftExport = await legacyPage.evaluate(() => JSON.stringify({
        draft: window.__presetTest.getDraft(), library: window.__presetTest.state.settings.sillyTavernPresetLibrary,
        meta: window.__presetTest.StorageService._idbExpectedMeta
    }));
    const draftDownloadPromise = legacyPage.waitForEvent('download');
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('stPresetDraftExportBtn').click());
    const draftDownload = await draftDownloadPromise;
    const exportedDraft = JSON.parse(fs.readFileSync(await draftDownload.path(), 'utf8')).library;
    const exportedPrompt = exportedDraft.items.find(item => item.id === exportedDraft.activeId).preset.prompts.at(-1);
    assert.deepEqual({ name: exportedPrompt.name, role: exportedPrompt.role, content: exportedPrompt.content,
        position: exportedPrompt.position, injection_position: exportedPrompt.injection_position,
        depth: exportedPrompt.depth, injection_depth: exportedPrompt.injection_depth },
    { name: 'Exported draft name', role: 'user', content: 'Unsaved export body',
        position: 'in_chat', injection_position: 'in_chat', depth: 3, injection_depth: 3 });
    assert.equal(await legacyPage.evaluate(() => JSON.stringify({
        draft: window.__presetTest.getDraft(), library: window.__presetTest.state.settings.sillyTavernPresetLibrary,
        meta: window.__presetTest.StorageService._idbExpectedMeta
    })), beforeDraftExport, 'export copies editor fields without modifying or committing the live draft');
    assert.equal(await legacyPage.locator('#stPromptEditor').evaluate(editor => editor.classList.contains('hidden')), false);
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('stPresetDraftDiscardBtn').click());
    assert.equal(await legacyPage.locator('#stPromptEditor').evaluate(editor => editor.classList.contains('hidden')), true,
        'direct discard closes the editor for the removed prompt');
    assert.equal(await legacyPage.evaluate(() => window.__presetTest.getDraft()), null);
    assert.equal(await legacyPage.locator('#stPresetAddBtn').isDisabled(), false);
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('stPromptEditorSaveBtn').click());
    assert.equal(await legacyPage.evaluate(() => window.__presetTest.getDraft()), null,
        'discard clears the editing index so stale editor actions cannot create a new draft');
    assert.equal(await legacyPage.evaluate(() => {
        const library = window.__presetTest.state.settings.sillyTavernPresetLibrary;
        return library.items.find(item => item.id === library.activeId).preset.prompts.length;
    }), 1, 'direct discard preserves the committed preset');
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => {
        document.getElementById('stPresetAddBtn').click();
        document.getElementById('stPromptEditorContent').value = 'Draft prompt body';
    });
    assert.match(await legacyPage.locator('#stPresetDraftStatus').textContent(), /正在编辑|編輯中|Editing/);
    assert.equal(await legacyPage.locator('#stPresetDraftRetryBtn').isDisabled(), true);
    assert.equal(await legacyPage.locator('#stPresetList [data-st-action="toggle"]').first().isDisabled(), true);
    assert.equal(await legacyPage.locator('#stPresetList [data-st-action="up"]').first().isDisabled(), true);
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('stPresetDraftRetryBtn').click());
    assert.equal(await legacyPage.evaluate(() => window.__presetTest.getDraft()?.status), 'editing',
        'retry cannot commit editor text that has not been copied into the draft');
    legacyDialogChoices.push(false, false);
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('stPresetRefreshBtn').click());
    await settlePageDialogs(legacyPage, legacyDialogChoices);
    assert.equal(await legacyPage.locator('#stPromptEditor').evaluate(editor => editor.classList.contains('hidden')), false,
        'cancelling refresh keeps the editor open');
    assert.equal(await legacyPage.locator('#stPromptEditorContent').inputValue(), 'Draft prompt body');
    assert.equal(await legacyPage.evaluate(() => window.__presetTest.getDraft()?.status), 'editing');
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('stPresetRefreshBtn').click());
    await legacyPage.waitForFunction(() => !window.__presetTest.getDraft());
    assert.equal(await legacyPage.evaluate(() => {
        const library = window.__presetTest.state.settings.sillyTavernPresetLibrary;
        return library.items.find(item => item.id === library.activeId).preset.prompts.some(prompt =>
            prompt.content === 'Draft prompt body');
    }), true);
    assert.equal(await legacyPage.locator('#stPromptEditor').evaluate(editor => editor.classList.contains('hidden')), true,
        'refresh saves editor text before closing it');

    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => {
        document.getElementById('stPresetAddBtn').click();
        document.getElementById('stPromptEditorContent').value = 'Discard this refresh draft';
    });
    legacyDialogChoices.push(false, true);
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => document.getElementById('stPresetRefreshBtn').click());
    await legacyPage.waitForFunction(() => !window.__presetTest.getDraft() &&
        document.getElementById('stPromptEditor').classList.contains('hidden'));
    assert.equal(await legacyPage.evaluate(() => {
        const library = window.__presetTest.state.settings.sillyTavernPresetLibrary;
        return library.items.find(item => item.id === library.activeId).preset.prompts.some(prompt =>
            prompt.content === 'Discard this refresh draft');
    }), false, 'confirmed discard leaves no stranded editing draft');

    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => {
        document.getElementById('stPresetAddBtn').click();
        document.getElementById('stPromptEditorContent').value = 'Retry this refresh draft';
        window.__originalRefreshSave = window.__presetTest.StorageService.saveAll;
        window.__presetTest.StorageService.saveAll = async () => false;
        document.getElementById('stPresetRefreshBtn').click();
    });
    await legacyPage.waitForFunction(() => window.__presetTest.getDraft()?.status === 'failed');
    assert.equal(await legacyPage.evaluate(() => window.__presetTest.getDraft().library.items.find(item =>
        item.id === window.__presetTest.getDraft().library.activeId).preset.prompts.some(prompt =>
        prompt.content === 'Retry this refresh draft')), true, 'failed refresh preserves text in the retryable draft');
    assert.equal(await legacyPage.evaluate(() => {
        const library = window.__presetTest.state.settings.sillyTavernPresetLibrary;
        return library.items.find(item => item.id === library.activeId).preset.prompts.some(prompt =>
            prompt.content === 'Retry this refresh draft');
    }), false, 'failed refresh does not publish the draft');
    await settleOpenDialog(legacyPage);
    await legacyPage.evaluate(() => {
        window.__presetTest.StorageService.saveAll = window.__originalRefreshSave;
        document.getElementById('stPresetDraftRetryBtn').click();
    });
    await legacyPage.waitForFunction(() => !window.__presetTest.getDraft());
    const legacyReloadReady = legacyPage.waitForEvent('console', {
        predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 20000
    });
    await legacyPage.reload();
    await legacyReloadReady;
    assert.equal(await legacyPage.evaluate(() => {
        const library = window.__presetTest.state.settings.sillyTavernPresetLibrary;
        return library.items.find(item => item.id === library.activeId).preset.prompts.some(prompt =>
            prompt.content === 'Retry this refresh draft');
    }), true, 'retried refresh draft survives reload');
    assert.deepEqual(legacyErrors, []);
    await legacyContext.close();
    assert.deepEqual(errors, []);
    console.log('multi-preset-library-browser: passed');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

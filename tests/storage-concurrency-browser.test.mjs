import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 8797;
const marker = '\r\n})();\r\n</script>\r\n</body>';
const originalHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.ok(originalHtml.includes(marker), 'test hook insertion point must exist');
const testHtml = originalHtml.replace(marker, '\r\nwindow.__storageTest = { StorageService, IDBStorage, state, persistState, restoreFromStorageCandidate, pendingTimer: () => !!_persistTimeout, flushQueue: () => _persistQueue, setConfirm: fn => { showGlassConfirm = fn; } };' + marker);
const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', `http://${req.headers.host}`).pathname;
    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
    res.end(path.basename(file) === 'index.html' ? testHtml : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));

const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    const address = `http://127.0.0.1:${port}/index.html`;
    const a = await context.newPage();
    const b = await context.newPage();
    const c = await context.newPage();
    for (const page of [a, b, c]) page.on('pageerror', error => console.error('[pageerror]', error.message));
    await Promise.all([a.goto(address), b.goto(address), c.goto(address)]);
    await Promise.all([a, b, c].map(page => page.waitForFunction(() =>
        window.__storageTest && __storageTest.StorageService._idbExpectedKnown && __storageTest.StorageService._loadStatus !== 'pending'
    )));

    const snapshot = (name, time) => ({
        settings: { lang: 'zh-CN' },
        conversations: { [name]: { id: name, title: name, messages: [{ role: 'user', content: name }] } },
        characters: {}, worldBooks: {}, conversationOrder: [name], worldBookOrder: [],
        activeConvId: name, lastSaved: time
    });
    const first = await a.evaluate(data => __storageTest.StorageService.saveAll(data), snapshot('newer', 1000));
    assert.equal(first, true);
    const staleMirror = await b.evaluate(() => __storageTest.StorageService._withMirrorLock(
        __storageTest.StorageService._idbExpectedMeta,
        () => { localStorage.setItem('opentavern-data-v1', '{"conversations":{"stale":{}}}'); return true; }
    ));
    assert.equal(staleMirror, false, 'an older tab must not overwrite a shared emergency copy');
    const restoreFailure = await b.evaluate(async data => {
        __storageTest.setConfirm(async () => true);
        const alerts = [];
        window.alert = message => alerts.push(message);
        await __storageTest.restoreFromStorageCandidate({
            backend: 'localStorage', data, lastSaved: data.lastSaved,
            convCount: 1, charCount: 0, wbCount: 0
        });
        return { alerts, conversations: Object.keys(__storageTest.state.conversations || {}) };
    }, snapshot('restore-stale', 5000));
    assert.match(restoreFailure.alerts.join(' '), /恢复失败|failed/i);
    assert.ok(!restoreFailure.conversations.includes('restore-stale'),
        'failed restore must leave the current in-memory state intact');

    await b.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const untouchedArchive = await a.evaluate(async () =>
        __storageTest.IDBStorage.loadAll({ fresh: true, throwOnError: true }));
    assert.deepEqual(Object.keys(untouchedArchive.conversations), ['newer'],
        'leaving an unmodified tab must not rewrite the archive');
    const staleClear = await c.evaluate(async () => {
        try { await __storageTest.StorageService.clearAllData(); return { cleared: true }; }
        catch (e) { return { error: e.code }; }
    });
    assert.equal(staleClear.error, 'STORAGE_CONFLICT', 'a stale page cannot clear a newer archive');

    const stale = await b.evaluate(async data => {
        try {
            return { saved: await __storageTest.StorageService.saveAll(data, { force: true }), status: __storageTest.StorageService._loadStatus };
        } catch (e) {
            return { error: e.code, status: __storageTest.StorageService._loadStatus, armed: __storageTest.StorageService._savesArmed };
        }
    }, snapshot('stale', 9000));
    assert.equal(stale.error, 'STORAGE_CONFLICT');
    assert.equal(stale.armed, false);
    const blocked = await b.evaluate(async () => {
        const saved = await __storageTest.persistState(true);
        return { saved, text: document.getElementById('ot-storage-save-problem')?.textContent || '' };
    });
    assert.equal(blocked.saved, false);
    assert.match(blocked.text, /另一个页面|Another page/);
    const retained = await a.evaluate(async () => (await __storageTest.IDBStorage.loadAll({ fresh: true, throwOnError: true })).conversations);
    assert.deepEqual(Object.keys(retained), ['newer'], 'later timestamp from a stale page cannot replace the archive');

    await a.evaluate(() => __storageTest.StorageService.clearAllData());
    const afterClear = await b.evaluate(async data => {
        try { return { saved: await __storageTest.StorageService.saveAll(data, { force: true }) }; }
        catch (e) { return { error: e.code }; }
    }, snapshot('resurrected', 12000));
    assert.equal(afterClear.error, 'STORAGE_CONFLICT', 'clear must change the archive generation');
    const tombstone = await a.evaluate(async () => __storageTest.IDBStorage.loadAll({ fresh: true, throwOnError: true }));
    assert.deepEqual(Object.keys(tombstone.conversations || {}), []);
    await a.evaluate(data => {
        localStorage.setItem('opentavern-data-v1', JSON.stringify(data));
    }, snapshot('old-fallback', 99999));
    const afterClearPage = await context.newPage();
    await afterClearPage.goto(address);
    await afterClearPage.waitForFunction(() => window.__storageTest && __storageTest.StorageService._loadStatus !== 'pending');
    const afterClearLoad = await afterClearPage.evaluate(() => ({
        conversations: Object.keys(__storageTest.state.conversations || {}),
        loadedBackend: __storageTest.StorageService._lastLoadedBackend,
        status: __storageTest.StorageService._loadStatus,
        armed: __storageTest.StorageService._savesArmed
    }));
    assert.equal(afterClearLoad.loadedBackend, 'idb', 'an old fallback must not supersede a clear tombstone');
    assert.equal(afterClearLoad.status, 'empty');
    assert.equal(afterClearLoad.armed, true, 'a stale fallback must not block new saves after an explicit clear');
    assert.ok(!afterClearLoad.conversations.includes('old-fallback'));
    const queued = await afterClearPage.evaluate(async ([firstData, secondData]) =>
        Promise.all([
            __storageTest.StorageService.saveAll(firstData),
            __storageTest.StorageService.saveAll(secondData)
        ]), [snapshot('queued-1', 11000), snapshot('queued-2', 12000)]);
    assert.deepEqual(queued, [true, true], 'each queued save must have its own completion result');
    const queuedArchive = await afterClearPage.evaluate(async () =>
        __storageTest.IDBStorage.loadAll({ fresh: true, throwOnError: true }));
    assert.deepEqual(Object.keys(queuedArchive.conversations), ['queued-2'],
        'a newer queued edit must remain the last committed snapshot');
    await afterClearPage.close();

    const legacyContext = await browser.newContext();
    const legacyA = await legacyContext.newPage();
    await legacyA.goto(address);
    await legacyA.waitForFunction(() => window.__storageTest && __storageTest.StorageService._idbExpectedKnown);
    const legacyB = await legacyContext.newPage();
    await legacyB.goto(address);
    await legacyB.waitForFunction(() => window.__storageTest && __storageTest.StorageService._idbExpectedKnown);
    await legacyA.evaluate(async data => {
        const db = await __storageTest.IDBStorage._open();
        await new Promise((resolve, reject) => {
            const tx = db.transaction('snapshots', 'readwrite');
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.objectStore('snapshots').put({ data, lastSaved: data.lastSaved }, 'main');
        });
    }, { ...snapshot('legacy', 1000), charactersMigrated: true });
    await Promise.all([legacyA, legacyB].map(page => page.evaluate(async () => {
        await __storageTest.IDBStorage.loadAll({ fresh: true, throwOnError: true });
        __storageTest.StorageService._idbExpectedKnown = true;
        __storageTest.StorageService._idbExpectedMeta = __storageTest.IDBStorage._lastReadMeta;
        __storageTest.StorageService._savesArmed = true;
    })));
    assert.equal(await legacyB.evaluate(() => __storageTest.StorageService._idbExpectedMeta), null);
    assert.equal(await legacyA.evaluate(data => __storageTest.StorageService.saveAll(data), snapshot('upgraded', 2000)), true);
    const legacyConflict = await legacyB.evaluate(async data => {
        try { return { saved: await __storageTest.StorageService.saveAll(data, { force: true }) }; }
        catch (e) { return { error: e.code }; }
    }, snapshot('old-page', 3000));
    assert.equal(legacyConflict.error, 'STORAGE_CONFLICT', 'only one page may upgrade a legacy archive');
    await legacyContext.close();

    const readFailureContext = await browser.newContext();
    await readFailureContext.addInitScript(() => {
        const original = Storage.prototype.getItem;
        Storage.prototype.getItem = function(key) {
            if (key === 'opentavern-data-v1') throw new Error('simulated Safari localStorage read failure');
            return original.call(this, key);
        };
    });
    const readFailurePage = await readFailureContext.newPage();
    await readFailurePage.goto(address);
    await readFailurePage.waitForFunction(() => window.__storageTest && __storageTest.StorageService._loadStatus !== 'pending');
    const readFailure = await readFailurePage.evaluate(() => ({
        status: __storageTest.StorageService._loadStatus,
        armed: __storageTest.StorageService._savesArmed
    }));
    assert.deepEqual(readFailure, { status: 'uncertain', armed: false });
    await readFailureContext.close();

    const fallbackContext = await browser.newContext();
    await fallbackContext.addInitScript(data => {
        localStorage.setItem('opentavern-data-v1', JSON.stringify(data));
    }, snapshot('fallback-only', 5000));
    const fallbackPage = await fallbackContext.newPage();
    await fallbackPage.goto(address);
    await fallbackPage.waitForFunction(() =>
        window.__storageTest && __storageTest.StorageService._lastLoadedBackend === 'localStorage');
    const fallbackStartup = await fallbackPage.evaluate(async () => ({
        armed: __storageTest.StorageService._savesArmed,
        status: __storageTest.StorageService._loadStatus,
        displayed: Object.keys(__storageTest.state.conversations || {}),
        canonical: await __storageTest.IDBStorage.loadAll({ fresh: true, throwOnError: true })
    }));
    assert.equal(fallbackStartup.armed, false, 'a fallback must require explicit promotion');
    assert.equal(fallbackStartup.status, 'uncertain');
    assert.ok(fallbackStartup.displayed.includes('fallback-only'));
    assert.equal(fallbackStartup.canonical, null, 'startup must not silently promote an emergency copy');
    await fallbackContext.close();

    const noChannelContext = await browser.newContext();
    await noChannelContext.addInitScript(() => {
        Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
    });
    const noChannelA = await noChannelContext.newPage();
    const noChannelB = await noChannelContext.newPage();
    await Promise.all([noChannelA.goto(address), noChannelB.goto(address)]);
    await Promise.all([noChannelA, noChannelB].map(page =>
        page.waitForFunction(() => window.__storageTest && __storageTest.StorageService._idbExpectedKnown)));
    assert.equal(await noChannelA.evaluate(data => __storageTest.StorageService.saveAll(data),
        snapshot('without-channel', 100)), true);
    const noChannelConflict = await noChannelB.evaluate(async data => {
        try { return { saved: await __storageTest.StorageService.saveAll(data) }; }
        catch (e) { return { error: e.code }; }
    }, snapshot('stale-without-channel', 999));
    assert.equal(noChannelConflict.error, 'STORAGE_CONFLICT',
        'IndexedDB transaction must enforce the revision even without BroadcastChannel');
    await noChannelContext.close();

    const hideContext = await browser.newContext();
    const hidePage = await hideContext.newPage();
    await hidePage.goto(address);
    await hidePage.waitForFunction(() => window.__storageTest && __storageTest.StorageService._idbExpectedKnown);
    const hiddenFlush = await hidePage.evaluate(async () => {
        __storageTest.state.settings.lang = 'zh-TW';
        await __storageTest.persistState();
        const pendingBeforeHide = __storageTest.pendingTimer();
        window.dispatchEvent(new Event('pagehide'));
        await __storageTest.flushQueue();
        const saved = await __storageTest.IDBStorage.loadAll({ fresh: true, throwOnError: true });
        return { pendingBeforeHide, pendingAfterHide: __storageTest.pendingTimer(), lang: saved.settings.lang };
    });
    assert.deepEqual(hiddenFlush, { pendingBeforeHide: true, pendingAfterHide: false, lang: 'zh-TW' },
        'pagehide must flush a change before the debounce timer fires');
    const staleSignal = await hidePage.evaluate(async () => {
        const service = __storageTest.StorageService;
        const baseline = service._idbExpectedMeta;
        service._crossPageChannel.onmessage({ data: { writerId: 'older-page', meta: {
            ...baseline, revision: baseline.revision - 1, commitId: 'older-commit'
        } } });
        const armedAfterOldSignal = service._savesArmed;
        const savedAfterOldSignal = await __storageTest.persistState(true);
        const current = service._idbExpectedMeta;
        service._crossPageChannel.onmessage({ data: { writerId: 'newer-page', meta: {
            ...current, revision: current.revision + 1, commitId: 'newer-commit'
        } } });
        return { armedAfterOldSignal, savedAfterOldSignal, armedAfterNewSignal: service._savesArmed };
    });
    assert.deepEqual(staleSignal, { armedAfterOldSignal: true, savedAfterOldSignal: true,
        armedAfterNewSignal: false }, 'older broadcasts must not block saves while newer ones still do');
    await hideContext.close();

    const restoreContext = await browser.newContext();
    const restorePage = await restoreContext.newPage();
    await restorePage.goto(address);
    await restorePage.waitForFunction(() => window.__storageTest && __storageTest.StorageService._idbExpectedKnown);
    const oldPreset = { name: 'Archived preset', prompts: [{ identifier: 'archived',
        name: 'Archived', content: 'Restore this prompt', enabled: true }], promptOrder: [] };
    const legacyCandidate = { ...snapshot('legacy-restore', 4000),
        settings: { lang: 'zh-CN', sillyTavernPreset: oldPreset } };
    const restoreAttempt = await restorePage.evaluate(async data => {
        const service = __storageTest.StorageService;
        const originalSave = service.saveAll;
        let captured;
        __storageTest.state.settings.sillyTavernPresetLibrary = undefined;
        __storageTest.state.settings.sillyTavernPreset = { name: 'Current preset', prompts: [] };
        service.saveAll = async next => { captured = next; return false; };
        __storageTest.setConfirm(async () => true);
        window.alert = () => {};
        await __storageTest.restoreFromStorageCandidate({ backend: 'localStorage', data,
            lastSaved: data.lastSaved, convCount: 1, charCount: 0, wbCount: 0 });
        service.saveAll = originalSave;
        const library = captured.settings.sillyTavernPresetLibrary;
        return { archivedContent: library.items.find(item => item.id === library.activeId).preset.prompts[0].content,
            savedLegacyField: 'sillyTavernPreset' in captured.settings,
            currentLibrary: __storageTest.state.settings.sillyTavernPresetLibrary,
            currentName: __storageTest.state.settings.sillyTavernPreset.name };
    }, legacyCandidate);
    assert.deepEqual(restoreAttempt, { archivedContent: 'Restore this prompt', savedLegacyField: false,
        currentLibrary: undefined, currentName: 'Current preset' },
    'legacy recovery must save the candidate preset and leave memory unchanged when saving fails');
    await restoreContext.close();
    console.log('storage-concurrency-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

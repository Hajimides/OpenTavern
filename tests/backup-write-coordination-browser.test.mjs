import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const original = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = '\r\n})();\r\n</script>\r\n</body>';
assert.ok(original.includes(tail));
const html = original.replace(tail, `
window.__backupWriteTest = { state, StorageService, backupAccessCoordinator,
    queueStatePersistence, commitImportChanges, runImportExclusively, commitPresetDraft,
    ensureSillyTavernPresetLibrary,
    setDraft: value => { pendingPresetDraft = value; }, getDraft: () => pendingPresetDraft,
    settle: () => _persistQueue, inFlight: () => _persistInFlight };
` + tail);
const server = http.createServer((req, res) => {
    const name = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
    if (!name.startsWith(root + path.sep) || !fs.existsSync(name) || fs.statSync(name).isDirectory()) {
        res.writeHead(404); res.end(); return;
    }
    res.setHeader('Content-Type', name.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream');
    res.end(name.endsWith('/index.html') ? html : fs.readFileSync(name));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(() => window.__backupWriteTest?.StorageService._savesArmed);
    await page.evaluate(() => __backupWriteTest.settle());

    // Real persistence and preset commit must not even begin their state preparation.
    const held = await page.evaluate(async () => {
        const api = __backupWriteTest;
        const library = structuredClone(api.ensureSillyTavernPresetLibrary());
        library.items[0].preset.name = 'coordinated-preset';
        api.setDraft({ status: 'editing', library });
        window.lease = await api.backupAccessCoordinator.acquireRead();
        window.saved = api.queueStatePersistence(null, null, null, {
            apply() { api.state.settings._coordinationProbe = 'saved'; },
            undo() { delete api.state.settings._coordinationProbe; }
        });
        window.preset = api.commitPresetDraft();
        return { status: api.backupAccessCoordinator.getState(), draft: api.getDraft().status,
            value: api.state.settings._coordinationProbe || null, inFlight: api.inFlight() };
    });
    assert.equal(held.status.phase, 'reading');
    assert.equal(held.status.deferredWrites, 2);
    assert.equal(held.value, null);
    assert.equal(held.draft, 'editing');
    assert.equal(held.inFlight, 0);
    const saved = await page.evaluate(async () => {
        lease.release();
        const results = await Promise.all([window.saved, window.preset]);
        return { results, name: __backupWriteTest.state.settings.sillyTavernPresetLibrary.items[0].preset.name,
            value: __backupWriteTest.state.settings._coordinationProbe,
            status: __backupWriteTest.backupAccessCoordinator.getState(), draft: __backupWriteTest.getDraft() };
    });
    assert.deepEqual(saved.results, [true, true]);
    assert.equal(saved.name, 'coordinated-preset');
    assert.equal(saved.value, 'saved');
    assert.equal(saved.draft, null);
    assert.equal(saved.status.phase, 'idle');

    // A failed staged import must finish undo and rendering before the read lease.
    await page.evaluate(() => {
        const api = __backupWriteTest;
        window.originalSave = api.StorageService.saveAll;
        api.StorageService.saveAll = () => new Promise(resolve => { window.resolveSave = resolve; });
        window.importing = api.commitImportChanges(changes => {
            const conv = { id: 'uncommitted-lease', title: 'pending', messages: [] };
            api.state.conversations[conv.id] = conv;
            api.state.conversationOrder.push(conv.id);
            changes.conversations.push(conv);
        });
    });
    await page.waitForFunction(() => !!window.resolveSave);
    await page.evaluate(() => {
        window.readGranted = false;
        window.reading = __backupWriteTest.backupAccessCoordinator.acquireRead().then(value => {
            window.readGranted = true; window.lease = value;
        });
    });
    assert.equal(await page.evaluate(() => window.readGranted), false);
    const rolledBack = await page.evaluate(async () => {
        window.resolveSave(false);
        const result = await window.importing;
        await window.reading;
        const api = __backupWriteTest;
        const absent = !api.state.conversations['uncommitted-lease'] && !api.state.conversationOrder.includes('uncommitted-lease');
        api.StorageService.saveAll = window.originalSave;
        window.lease.release();
        return { result, absent, status: api.backupAccessCoordinator.getState() };
    });
    assert.equal(rolledBack.result, false);
    assert.equal(rolledBack.absent, true);
    assert.equal(rolledBack.status.activeWrites, 0);

    // Import -> queued persistence is a real nested path, not two unrelated locks.
    await page.evaluate(() => {
        const api = __backupWriteTest;
        window.startImport = new Promise(resolve => { window.resumeImport = resolve; });
        window.nested = api.runImportExclusively(async () => {
            await window.startImport;
            return api.queueStatePersistence(null, null, null, {
                apply() { api.state.settings._coordinationProbe = 'nested'; }, undo() {}
            });
        });
        window.nextRead = api.backupAccessCoordinator.acquireRead();
    });
    assert.equal(await page.evaluate(() => __backupWriteTest.backupAccessCoordinator.getState().phase), 'waiting');
    const nested = await page.evaluate(async () => {
        window.resumeImport();
        const result = await window.nested;
        const held = await window.nextRead;
        const value = __backupWriteTest.state.settings._coordinationProbe;
        let planned = false;
        const later = __backupWriteTest.runImportExclusively(() => { planned = true; });
        const deferred = !planned;
        held.release();
        await later;
        return { result, value, deferred, planned, status: __backupWriteTest.backupAccessCoordinator.getState() };
    });
    assert.deepEqual([nested.result, nested.value, nested.deferred, nested.planned], [true, 'nested', true, true]);
    assert.deepEqual(nested.status, { phase: 'idle', activeWrites: 0, deferredWrites: 0 });
    assert.deepEqual(errors, []);
    console.log('backup write coordination: real page persistence, preset, rollback and nested import paths passed');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

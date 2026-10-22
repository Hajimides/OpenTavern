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
    ensureSillyTavernPresetLibrary, handleFrontendRuntimeData, persistState,
    importCustomBackgroundFile, clearCustomBackgroundImage, importComfyWorkflowFile,
    triggerCardImageUpload, handleWIFileImport, importSillyTavernPresetFile,
    newConversation, getActiveConv, renderAll, renderMessagesOnly, updateInputState, updateFavoritesManagerButton, renderFavoritesManagerList,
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

    // The actual RPC transport must defer lazy MVU reads as well as writes and
    // must recheck capabilities/runtime state when the queued request resumes.
    await page.evaluate(async () => {
        const api = __backupWriteTest;
        const conv = { id: 'rpc-lease', messages: [{ id: 'assistant', role: 'assistant', content: '<initvar>{"gold":10}</initvar>hello' }] };
        api.state.conversations[conv.id] = conv;
        api.state.conversationOrder.push(conv.id);
        window.rpcEntry = { token: 'rpc-frame', convId: conv.id, messageId: 'assistant', capabilities: {
            'variables.read': true, 'variables.write.current': true, 'input.write': true
        } };
        window.revokedEntry = { ...rpcEntry, token: 'revoked', capabilities: { 'input.write': true } };
        window.stoppedEntry = { ...rpcEntry, token: 'stopped' };
        window.rpcReplies = [];
        window.lease = await api.backupAccessCoordinator.acquireRead();
        const send = (entry, id, method, ...args) => api.handleFrontendRuntimeData(entry,
            { type: 'ot-frontend-rpc', token: entry.token, id, method, args }, reply => rpcReplies.push(reply));
        send(rpcEntry, 'read', 'getVariables');
        send(rpcEntry, 'replace', 'replaceMvuData', { stat_data: { gold: 100 } });
        send(rpcEntry, 'patch', 'patchMvuData', [{ op: 'replace', path: '/gold', value: 80 }]);
        send(rpcEntry, 'slash', 'triggerSlash', '/setvar key=counter value=1 | /addvar key=counter value=2');
        send(revokedEntry, 'revoked', 'triggerSlash', '/setvar key=forbidden value=yes');
        send(stoppedEntry, 'stopped', 'replaceVariables', { stat_data: { gold: 0 } });
        // A malformed token never reaches the coordinator or gets a response.
        api.handleFrontendRuntimeData(rpcEntry, { type: 'ot-frontend-rpc', token: 'wrong', method: 'getVariables' },
            reply => rpcReplies.push(reply));
    });
    await page.waitForFunction(() => __backupWriteTest.backupAccessCoordinator.getState().deferredWrites === 6);
    const rpcHeld = await page.evaluate(() => {
        const conv = __backupWriteTest.state.conversations['rpc-lease'];
        return { replies: rpcReplies.length, mvu: !!conv.mvu, vars: conv.stLocalVars || null };
    });
    assert.deepEqual(rpcHeld, { replies: 0, mvu: false, vars: null });
    await page.evaluate(() => {
        revokedEntry.capabilities = {};
        stoppedEntry.runtimeStopped = true;
        lease.release();
    });
    await page.waitForFunction(() => rpcReplies.length === 6);
    const rpcDone = await page.evaluate(() => ({
        replies: rpcReplies, vars: __backupWriteTest.state.conversations['rpc-lease'].stLocalVars,
        gold: __backupWriteTest.state.conversations['rpc-lease'].mvu.current.stat_data.gold,
        status: __backupWriteTest.backupAccessCoordinator.getState()
    }));
    const replies = Object.fromEntries(rpcDone.replies.map(reply => [reply.id, reply]));
    for (const id of ['read', 'replace', 'patch', 'slash']) assert.equal(replies[id].ok, true, JSON.stringify(replies[id]));
    assert.equal(replies.revoked.ok, false);
    assert.match(replies.revoked.error, /capability denied/);
    assert.equal(replies.stopped.ok, false);
    assert.match(replies.stopped.error, /runtime has been stopped/);
    assert.equal(rpcDone.gold, 80);
    assert.deepEqual(rpcDone.vars, { counter: 3 });
    assert.equal(rpcDone.status.activeWrites, 0);
    assert.equal(rpcDone.status.deferredWrites, 0);

    // A card stops waiting after 6 s. Expired queued writes must be removed
    // before that deadline and must never run when a long backup finishes.
    await page.evaluate(async () => {
        const api = __backupWriteTest;
        await api.persistState(true);
        window.expiredReply = null;
        window.lease = await api.backupAccessCoordinator.acquireRead();
        api.handleFrontendRuntimeData(rpcEntry, { type: 'ot-frontend-rpc', token: rpcEntry.token,
            id: 'expired', method: 'triggerSlash', args: ['/setvar key=expired value=yes'] }, reply => { expiredReply = reply; });
    });
    await page.waitForFunction(() => !!window.expiredReply, null, { timeout: 5800 });
    const expired = await page.evaluate(() => {
        const api = __backupWriteTest;
        const remaining = api.backupAccessCoordinator.getState().deferredWrites;
        lease.release();
        return { reply: expiredReply, remaining, value: api.state.conversations['rpc-lease'].stLocalVars.expired || null };
    });
    assert.equal(expired.reply.ok, false);
    assert.match(expired.reply.error, /Backup is in progress/);
    assert.equal(expired.remaining, 0);
    assert.equal(expired.value, null);

    // File imports are admitted before decoding/applying. A pending file dialog
    // itself is not a write; its later change callback is the coordinated entry.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await page.evaluate(async png => {
        const api = __backupWriteTest;
        await api.persistState(true);
        window.lease = await api.backupAccessCoordinator.acquireRead();
        const file = new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'background.png', { type: 'image/png' });
        window.backgroundImport = api.importCustomBackgroundFile(file);
    }, png);
    assert.equal(await page.evaluate(() => __backupWriteTest.backupAccessCoordinator.getState().deferredWrites), 1);
    assert.equal(await page.evaluate(() => !!__backupWriteTest.state.settings.customBackgroundImage), false);
    await page.evaluate(async () => { lease.release(); await backgroundImport; });
    assert.match(await page.evaluate(() => __backupWriteTest.state.settings.customBackgroundImage), /^data:image\/jpeg;base64,/);
    await page.evaluate(async () => {
        window.lease = await __backupWriteTest.backupAccessCoordinator.acquireRead();
        window.clearingBackground = __backupWriteTest.clearCustomBackgroundImage({ skipConfirm: true, silent: true });
    });
    assert.match(await page.evaluate(() => __backupWriteTest.state.settings.customBackgroundImage), /^data:image/);
    assert.equal(await page.evaluate(async () => { lease.release(); return clearingBackground; }), true);
    assert.equal(await page.evaluate(() => __backupWriteTest.state.settings.customBackgroundImage), '');

    await page.evaluate(() => {
        window.workflowImport = __backupWriteTest.importComfyWorkflowFile({ name: 'coordinated-workflow.json',
            text: () => new Promise(resolve => { window.readWorkflow = resolve; }) });
        window.workflowReadGranted = false;
        window.workflowRead = __backupWriteTest.backupAccessCoordinator.acquireRead().then(value => {
            window.lease = value; window.workflowReadGranted = true;
        });
    });
    assert.equal(await page.evaluate(() => workflowReadGranted), false);
    const workflow = await page.evaluate(async () => {
        readWorkflow('{"1":{"class_type":"FixtureNode","inputs":{}}}');
        await workflowImport;
        await workflowRead;
        const result = __backupWriteTest.state.settings.comfyWorkflow;
        lease.release();
        return result;
    });
    assert.equal(workflow['1'].class_type, 'FixtureNode');

    await page.evaluate(async () => {
        const api = __backupWriteTest;
        const char = { name: 'Lease Cover' };
        api.state.characters['lease cover'] = char;
        await api.persistState(true);
        api.triggerCardImageUpload(char);
        window.coverInput = document.querySelector('body > input[type=file]:last-child');
        if (!coverInput) throw Error('cover input missing');
        coverInput.id = 'backup-cover-input';
        window.lease = await api.backupAccessCoordinator.acquireRead();
    });
    await page.locator('#backup-cover-input').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    assert.equal(await page.evaluate(() => __backupWriteTest.state.characters['lease cover'].previewImage || null), null);
    await page.evaluate(() => lease.release());
    await page.waitForFunction(() => !!__backupWriteTest.state.characters['lease cover'].previewImage);
    await page.waitForFunction(() => !document.getElementById('backup-cover-input'));
    assert.match(await page.evaluate(() => __backupWriteTest.state.characters['lease cover'].previewImage), /^data:image\/jpeg;base64,/);

    const filesHeld = await page.evaluate(async () => {
        const api = __backupWriteTest;
        await api.persistState(true);
        window.lease = await api.backupAccessCoordinator.acquireRead();
        const books = Object.keys(api.state.worldBooks).length;
        const presets = api.state.settings.sillyTavernPresetLibrary.items.length;
        const world = new File([JSON.stringify({ name: 'Lease World', entries: { 0: { uid: 0, key: ['fixture'], content: 'queued lore' } } })], 'lease-world.json');
        api.handleWIFileImport({ target: { files: [world] } });
        const preset = new File([JSON.stringify({ name: 'Lease Preset', prompts: [
            { identifier: 'main', name: 'Main', role: 'system', content: 'queued prompt', enabled: true }
        ] })], 'lease-preset.json');
        api.importSillyTavernPresetFile(preset);
        return { books, presets };
    });
    await page.waitForFunction(() => __backupWriteTest.backupAccessCoordinator.getState().deferredWrites === 2);
    assert.equal(await page.evaluate(() => Object.keys(__backupWriteTest.state.worldBooks).length), filesHeld.books);
    assert.equal(await page.evaluate(() => __backupWriteTest.state.settings.sillyTavernPresetLibrary.items.length), filesHeld.presets);
    await page.evaluate(() => lease.release());
    await page.waitForFunction(() => Object.values(__backupWriteTest.state.worldBooks).some(book => book.name === 'Lease World'));
    await page.waitForFunction(() => __backupWriteTest.state.settings.sillyTavernPresetLibrary.items.some(item => item.preset.name === 'Lease Preset'));
    await page.evaluate(() => __backupWriteTest.settle());
    const renderedUnderRead = await page.evaluate(async () => {
        const api = __backupWriteTest;
        api.newConversation(null);
        const conv = api.getActiveConv();
        conv.messages = [{ role: 'assistant', id: 'render-lease', content: 'Read-only rendering fixture' }];
        await api.persistState(true);
        delete conv.messages[0].responseVersions;
        delete conv.messages[0].activeResponseVersion;
        window.lease = await api.backupAccessCoordinator.acquireRead();
        api.renderMessagesOnly(); api.renderMessagesOnly();
        api.renderAll(); api.renderAll();
        api.updateInputState(); api.updateInputState();
        return { versions: conv.messages[0].responseVersions || null,
            queued: api.backupAccessCoordinator.getState().deferredWrites };
    });
    assert.equal(renderedUnderRead.versions, null, 'rendering cannot initialize response history during a read');
    assert.equal(renderedUnderRead.queued, 3, 'repeat calls coalesce per root render function');
    await page.evaluate(() => lease.release());
    assert.ok(await page.evaluate(() => __backupWriteTest.getActiveConv().messages[0].responseVersions.length >= 1));
    const favoriteRead = await page.evaluate(async () => {
        const api = __backupWriteTest;
        const conv = api.getActiveConv();
        conv.favoriteMessageIds = ['stale-message'];
        const lease = await api.backupAccessCoordinator.acquireRead();
        api.updateFavoritesManagerButton(); api.updateFavoritesManagerButton();
        api.renderFavoritesManagerList();
        const during = conv.favoriteMessageIds.slice();
        lease.release();
        return { during, after: conv.favoriteMessageIds.slice() };
    });
    assert.deepEqual(favoriteRead, { during: ['stale-message'], after: [] });
    const guardedSettings = await page.evaluate(async () => {
        document.getElementById('sidebarSettingsBtn').click();
        const api = __backupWriteTest;
        await api.persistState(true);
        const before = JSON.stringify(api.state.settings);
        const lease = await api.backupAccessCoordinator.acquireRead();
        const name = document.getElementById('userName');
        name.value = 'Kept draft while reading';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('settingsDoneBtn').click();
        const unchanged = JSON.stringify(api.state.settings) === before;
        const open = !document.getElementById('settingsModal').classList.contains('hidden');
        const draft = name.value;
        lease.release();
        document.getElementById('settingsDoneBtn').click();
        await api.persistState(true);
        return { unchanged, open, draft, saved: api.state.settings.userName };
    });
    assert.deepEqual(guardedSettings, { unchanged: true, open: true,
        draft: 'Kept draft while reading', saved: 'Kept draft while reading' });
    assert.deepEqual(errors, []);
    console.log('backup write coordination: persistence, preset, rollback, nested import, RPC and image/workflow files passed');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

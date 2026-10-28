/** Opt-in record storage mode: migration from the snapshot database, shell state and record saves in the real page. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const original = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = /(\r?\n\}\)\(\);\r?\n<\/script>\r?\n<\/body>)/;
assert.match(original, tail);
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, IDBStorage, StorageService, getActiveConv, dom, renderMessages, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' : ['.js', '.mjs'].includes(ext) ? 'text/javascript; charset=utf-8' :
        ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? html : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/index.html`;
const browser = await chromium.launch({ headless: true });
const errors = [];
async function load(page) {
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(() => window.__recordModeTest);
}
async function settle(page) { await page.waitForFunction(() => window.__recordModeTest.saved(), null, { timeout: 20000 }); }
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await load(page);
    // Legacy mode: create real data in the snapshot database.
    const big = 'B'.repeat(200000);
    await page.evaluate(async big => {
        const api = window.__recordModeTest;
        api.state.settings.contextLength = 37;
        const conv = api.getActiveConv();
        conv.title = 'Migrated chat';
        conv.messages = [{ id: 'u1', role: 'user', content: 'hello ' + big, createdAt: 1, userVersions: [{ id: 'v1', content: 'hello ' + big, createdAt: 1 }], activeUserVersion: 0 }];
        api.state.characters.alpha = { name: 'Alpha', description: 'card' };
        await api.persistState(true);
    }, big);
    await settle(page);
    assert.equal(await page.evaluate(() => !!window.__recordModeTest.runtime()), false, 'legacy mode must not open the record store');

    await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
    await load(page);
    const migrated = await page.evaluate(() => {
        const api = window.__recordModeTest, conv = api.getActiveConv();
        return { mode: !!api.runtime()?.application, status: api.runtime().application.status().migration.status, user: api.state.settings.contextLength,
            title: conv.title, messages: conv.messages, alpha: api.state.characters.alpha };
    });
    assert.deepEqual({ ...migrated, messages: undefined }, { mode: true, status: 'migrated', user: 37, title: 'Migrated chat', messages: undefined,
        alpha: { name: 'Alpha', description: 'card' } });
    assert.ok(!migrated.messages || migrated.messages.length === 0, 'message histories stay in records');
    // The chat area is the record pane: the stored history is displayed and an
    // edit made there commits through the record planner and refreshes the shell.
    // Opening starts record work that continues after it; waiting outside the
    // page keeps a long-lived evaluate promise out of that work.
    await page.evaluate(() => { window.__recordModeTest.renderMessages(); });
    await page.waitForFunction(async () => { await window.__recordModeTest.runtime().paneOpening; return true; });
    const shown = await page.evaluate(() => {
        const api = window.__recordModeTest;
        const rows = api.dom.messagesContainer.querySelectorAll('.ot-message');
        return { rows: rows.length, text: rows[0] && rows[0].textContent.slice(0, 20) };
    });
    assert.equal(shown.rows, 1, 'record pane rows');
    assert.ok(shown.text.includes('hello'), 'record pane text ' + shown.text);
    await page.evaluate(async () => {
        const api = window.__recordModeTest, runtime = api.runtime(), container = api.dom.messagesContainer;
        const idle = async () => { const start = performance.now(); while (container.getAttribute('aria-busy') === 'true' || runtime.controller.current().busy || runtime.controller.current().pending) {
            if (performance.now() - start > 15000) throw Error('Pane remained busy'); await new Promise(resolve => setTimeout(resolve, 20)); } };
        container.querySelector('[data-action="record-edit"]').click(); await idle();
        const textarea = container.querySelector('textarea'); textarea.value = 'edited in record pane'; textarea.dispatchEvent(new Event('input', { bubbles: true }));
        const saveOnly = Array.from(container.querySelectorAll('button')).find(button => /Save only|仅保存/.test(button.textContent));
        saveOnly.click(); await idle();
        await new Promise(resolve => setTimeout(resolve, 200));
    });
    const afterEdit = await page.evaluate(async () => {
        const api = window.__recordModeTest, application = api.runtime().application, key = api.state.activeConvId;
        const lease = await application.acquireRead(), snapshot = lease.snapshot;
        const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key);
        const data = (await snapshot.readFields(conv, ['messages', 'updated'], { maxBytes: 4 * 1024 * 1024 })).data; await lease.release();
        return { content: data.messages[0].content, storedUpdated: data.updated, shellUpdated: api.state.conversations[key].updated,
            dom: api.dom.messagesContainer.querySelector('.ot-message').textContent.slice(0, 40) };
    });
    assert.equal(afterEdit.content, 'edited in record pane');
    assert.equal(afterEdit.shellUpdated, afterEdit.storedUpdated, 'shell refreshed after planner commit');
    assert.ok(afterEdit.dom.includes('edited in record pane'), 'pane refreshed ' + afterEdit.dom);
    // Edits save through record operations; the history is untouched.
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        api.state.settings.contextLength = 41;
        api.getActiveConv().title = 'Renamed in record mode';
        delete api.state.characters.alpha;
        await api.persistState(true);
    });
    await settle(page);
    const legacyBlocked = await page.evaluate(async () => {
        try { await window.__recordModeTest.IDBStorage._open(); return false; } catch (error) { return error.code; }
    });
    assert.equal(legacyBlocked, 'RECORD_MODE');
    await load(page);
    const reloaded = await page.evaluate(async () => {
        const api = window.__recordModeTest, conv = api.getActiveConv(), application = api.runtime().application;
        const lease = await application.acquireRead(), snapshot = lease.snapshot;
        const stored = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), api.state.activeConvId);
        const history = (await snapshot.readFields(stored, ['messages'], { maxBytes: 4 * 1024 * 1024 })).data.messages;
        await lease.release();
        const db = await new Promise((resolve, reject) => { const req = indexedDB.open('OpenTavernSnapshotDB'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const info = { version: db.version, stores: [...db.objectStoreNames].sort() }; db.close();
        return { status: application.status().migration.status, user: api.state.settings.contextLength, title: conv.title, alpha: api.state.characters.alpha,
            history: history.length, firstLength: history[0].content.length, info };
    });
    assert.equal(reloaded.status, 'current', 'second boot reads the record head');
    assert.equal(reloaded.user, 41);
    assert.equal(reloaded.title, 'Renamed in record mode');
    assert.equal(reloaded.alpha, undefined);
    assert.equal(reloaded.history, 1);
    assert.equal(reloaded.firstLength, 'edited in record pane'.length);
    assert.equal(reloaded.info.version, 3);
    assert.ok(reloaded.info.stores.includes('control') && reloaded.info.stores.includes('snapshots'));
    // A fresh profile that starts in record mode initializes an empty record head.
    const freshContext = await browser.newContext();
    await freshContext.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', '1');
    });
    const fresh = await freshContext.newPage();
    fresh.on('pageerror', error => errors.push(error.message));
    await load(fresh);
    const first = await fresh.evaluate(async () => {
        const api = window.__recordModeTest;
        api.state.settings.contextLength = 23; await api.persistState(true);
        return api.runtime().application.status().migration.status;
    });
    await settle(fresh); await load(fresh);
    const second = await fresh.evaluate(() => ({ status: window.__recordModeTest.runtime().application.status().migration.status,
        context: window.__recordModeTest.state.settings.contextLength, active: !!window.__recordModeTest.getActiveConv() }));
    assert.equal(first, 'initialized');
    assert.deepEqual(second, { status: 'current', context: 23, active: true });
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage mode:', JSON.stringify({ migrated: migrated.status, reloaded: reloaded.status, db: reloaded.info.version }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

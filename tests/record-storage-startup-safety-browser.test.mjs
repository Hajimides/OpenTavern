/** Record-mode first startup: an unreadable fallback source is not confirmed empty, and a fallback snapshot is published in one head. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, StorageService, runtime: () => recordStorageRuntime };$1');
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
const legacy = { settings: { contextLength: 29 }, characters: {}, worldBooks: {}, worldBookOrder: [], conversationOrder: ['c-legacy'], activeConvId: 'c-legacy',
    conversations: { 'c-legacy': { id: 'c-legacy', title: 'Legacy chat', created: 1, updated: 2,
        messages: [{ id: 'm1', role: 'user', content: 'legacy hello', createdAt: 1 }] } } };
async function load(page) {
    const ready = page.waitForEvent('console', { predicate: message => /\[Storage\] Final load state after init|\[init\] initState failed/.test(message.text()), timeout: 30000 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(() => window.__recordModeTest);
}
// Faults apply to the first page load of the context only.
async function open(fault) {
    const context = await browser.newContext();
    await context.addInitScript(({ legacy, fault }) => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', '1');
        if (sessionStorage.getItem('ot-test-booted')) return;
        sessionStorage.setItem('ot-test-booted', '1');
        localStorage.setItem('opentavern-data-v1', JSON.stringify(legacy));
        if (fault.read) {
            const getItem = Storage.prototype.getItem;
            let failed = false;
            Storage.prototype.getItem = function(key) {
                if (!failed && key === 'opentavern-data-v1') { failed = true; throw new Error('injected read failure'); }
                return getItem.call(this, key);
            };
        }
        if (fault.publish) {
            const put = IDBObjectStore.prototype.put;
            let count = 0;
            IDBObjectStore.prototype.put = function(value, key) {
                if (this.name === 'control' && key === 'active' && ++count === fault.publish) throw new DOMException('injected quota', 'QuotaExceededError');
                return put.call(this, value, key);
            };
        }
    }, { legacy, fault });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    return { context, page };
}
function inspect(page) {
    return page.evaluate(async () => {
        const api = window.__recordModeTest, application = api.runtime()?.application;
        const db = await new Promise((resolve, reject) => { const req = indexedDB.open('OpenTavernSnapshotDB'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const head = db.objectStoreNames.contains('control') ? await new Promise((resolve, reject) => {
            const get = db.transaction('control').objectStore('control').get('active'); get.onsuccess = () => resolve(!!get.result); get.onerror = () => reject(get.error);
        }) : false;
        db.close();
        return { record: !!application, migration: application ? application.status().migration.status : null, head,
            loadStatus: api.StorageService._loadStatus, armed: api.StorageService._savesArmed,
            titles: Object.values(api.state.conversations).map(conv => conv.title).filter(Boolean), contextLength: api.state.settings.contextLength };
    });
}
async function storedHistory(page) {
    return page.evaluate(async () => {
        const api = window.__recordModeTest, lease = await api.runtime().application.acquireRead(), snapshot = lease.snapshot;
        const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'c-legacy');
        const messages = (await snapshot.readFields(conv, ['messages'], { maxBytes: 1024 * 1024 })).data.messages;
        await lease.release();
        return messages.map(message => message.content);
    });
}
try {
    // An unreadable fallback leaves startup unconfirmed: no empty head, no saves.
    {
        const { context, page } = await open({ read: true });
        await load(page);
        const first = await inspect(page);
        assert.equal(first.head, false, 'no head is published while a source is unreadable');
        assert.equal(first.record, false);
        assert.equal(first.loadStatus, 'uncertain');
        assert.equal(first.armed, false);
        assert.equal(await page.evaluate(() => window.__recordModeTest.persistState(true)), false, 'saves stay blocked');
        assert.equal(await page.evaluate(() => !!document.getElementById('ot-storage-uncertain-banner')), true, 'uncertain banner');
        await load(page);
        const second = await inspect(page);
        assert.deepEqual({ ...second, titles: undefined }, { record: true, migration: 'imported', head: true, loadStatus: 'hydrated', armed: true,
            titles: undefined, contextLength: 29 });
        assert.ok(second.titles.includes('Legacy chat'), 'legacy chat loaded: ' + second.titles);
        assert.deepEqual(await storedHistory(page), ['legacy hello']);
        await context.close();
    }
    // The fallback is imported in the head's first publication; a failure there
    // leaves no head, so the next startup inspects the sources again.
    {
        const { context, page } = await open({ publish: 1 });
        await load(page);
        const first = await inspect(page);
        assert.equal(first.head, false, 'failed first publication leaves no head');
        assert.equal(first.record, false);
        assert.equal(first.armed, false);
        await load(page);
        const second = await inspect(page);
        assert.equal(second.migration, 'imported');
        assert.ok(second.titles.includes('Legacy chat'), 'legacy chat loaded after retry: ' + second.titles);
        assert.deepEqual(await storedHistory(page), ['legacy hello']);
        await context.close();
    }
    // A failure after the import (normalization) keeps the imported head.
    {
        const { context, page } = await open({ publish: 2 });
        await load(page);
        await load(page);
        const second = await inspect(page);
        assert.equal(second.record, true);
        assert.ok(second.titles.includes('Legacy chat'), 'legacy chat kept: ' + second.titles);
        assert.deepEqual(await storedHistory(page), ['legacy hello']);
        await context.close();
    }
    // A readable, empty profile still initializes an empty head.
    {
        const context = await browser.newContext();
        await context.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern_record_storage_v1', '1');
        });
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        await load(page);
        const fresh = await inspect(page);
        assert.deepEqual({ record: fresh.record, migration: fresh.migration, head: fresh.head, armed: fresh.armed }, { record: true, migration: 'initialized', head: true, armed: true });
        await context.close();
    }
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage startup safety: unreadable source and interrupted import keep recovery');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

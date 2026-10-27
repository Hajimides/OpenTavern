/** Record mode: a save that fails takes its edits back, so a reverted staged change is never committed by a later flush. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, setWorldBookBinding, runtime: () => recordStorageRuntime };$1');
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
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', '1');
        // Publications fail while the test asks for it (not with a quota error,
        // whose export prompt waits for the user).
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(value, key) {
            if (window.__failPublish && this.name === 'control' && key === 'active') throw new DOMException('injected write failure', 'UnknownError');
            return put.call(this, value, key);
        };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(() => window.__recordModeTest?.runtime()?.application);
    // The failed binding reports itself in an alert; dismiss it as a user would.
    const dismiss = (async () => {
        await page.waitForSelector('#appDialogModal:not(.hidden) #appDialogOkBtn', { state: 'visible', timeout: 60000 });
        await page.click('#appDialogOkBtn');
    })();
    const result = await page.evaluate(async () => {
        const api = window.__recordModeTest, application = api.runtime().application;
        const stored = async () => {
            const lease = await application.acquireRead(), snapshot = lease.snapshot;
            const settings = await snapshot.field(snapshot.root, 'settings'), ids = settings && await snapshot.field(settings, 'globalWorldBookIds');
            const value = ids ? (await snapshot.readFields(settings, ['globalWorldBookIds'])).data.globalWorldBookIds : undefined;
            await lease.release(); return value;
        };
        api.state.worldBooks['audit-book'] = { id: 'audit-book', name: 'Audit', entries: [] };
        api.state.worldBookOrder = ['audit-book'];
        api.state.settings.globalWorldBookIds = [];
        if (await api.persistState(true) !== true) throw Error('setup save failed');
        window.__failPublish = true;
        const bound = await api.setWorldBookBinding('audit-book', 'global', true);
        const memory = api.state.settings.globalWorldBookIds.slice();
        window.__failPublish = false;
        const later = await api.persistState(true);
        const pending = application.status().pendingOperations;
        const afterRead = await stored();
        // Only the failed save's own batch is taken back; an earlier failed batch stays queued.
        window.__failPublish = true;
        const first = application.enqueue([{ op: 'set', path: ['settings', 'auditFirst'], value: 53 }], { expectedRevision: application.status().revision });
        let firstFailed = false;
        try { await application.flush(); } catch (_) { firstFailed = true; }
        const second = application.enqueue([{ op: 'set', path: ['settings', 'auditSecond'], value: 777 }], { expectedRevision: application.status().revision });
        let secondFailed = false;
        try { await application.flush(); } catch (_) { secondFailed = true; }
        if (typeof application.withdraw !== 'function') return { bound, memory, later, pending, afterRead };
        const withdrawnFirst = application.withdraw(first);
        const withdrawnSecond = application.withdraw(second);
        const remaining = application.status().pendingOperations;
        window.__failPublish = false;
        await application.flush();
        const lease = await application.acquireRead(), snapshot = lease.snapshot;
        const data = (await snapshot.readFields(await snapshot.field(snapshot.root, 'settings'), ['auditFirst', 'auditSecond'])).data;
        const settings = { first: data.auditFirst, second: data.auditSecond ?? null };
        await lease.release();
        return { bound, memory, later, pending, afterRead, firstFailed, secondFailed, withdrawnFirst, withdrawnSecond, remaining, settings };
    });
    await dismiss;
    assert.deepEqual(result, { bound: false, memory: [], later: true, pending: 0, afterRead: [], firstFailed: true, secondFailed: true,
        withdrawnFirst: false, withdrawnSecond: true, remaining: 1, settings: { first: 53, second: null } });
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage failed save: reverted edits are withdrawn');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

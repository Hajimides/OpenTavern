/** Record mode: the emergency export (save-problem bar) carries stored histories and the unsaved in-memory sections, without flushing. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, exportCurrentStorageSnapshot, normalizeConversation, runtime: () => recordStorageRuntime };$1');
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
async function load(page, record = true) {
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(record => window.__recordModeTest && !!window.__recordModeTest.runtime()?.application === record, record);
}
try {
    const context = await browser.newContext({ acceptDownloads: true });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(value, key) {
            if (window.__failPublish && this.name === 'control' && key === 'active') throw new DOMException('injected write failure', 'UnknownError');
            return put.call(this, value, key);
        };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    // Snapshot mode creates the history; the record startup migrates it.
    await load(page, false);
    const key = await page.evaluate(async () => {
        const api = window.__recordModeTest, conv = api.getActiveConv();
        conv.title = 'Stored chat';
        conv.messages = [{ id: 'u1', role: 'user', content: 'stored question', createdAt: 1 }, { id: 'a1', role: 'assistant', content: 'stored answer', createdAt: 2 }];
        conv.summaries = [{ id: 's1', text: 'A summary', summaryVersion: 2, status: 'valid', sourceMessages: [] }];
        api.normalizeConversation(conv);
        api.state.characters.ada = { name: 'Ada', description: 'Fixture Ada' };
        if (await api.persistState(true) !== true) throw Error('setup save failed');
        localStorage.setItem('opentavern_record_storage_v1', '1');
        return conv.id;
    });
    await load(page);
    async function download() {
        const waiting = page.waitForEvent('download', { timeout: 30000 });
        await page.evaluate(() => { window.__recordModeTest.exportCurrentStorageSnapshot(); });
        const file = await waiting;
        return JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
    }
    const stored = await download();
    const conv = stored.conversations.find(item => item.id === key);
    assert.deepEqual(conv.messages.map(message => message.content), ['stored question', 'stored answer'], 'stored history exported');
    assert.equal(conv.summaries.length, 1);
    assert.equal(conv.title, 'Stored chat');
    assert.deepEqual(stored.characters.ada, { name: 'Ada', description: 'Fixture Ada' });
    assert.equal(stored.type, 'opentavern-full-export');
    assert.deepEqual(stored.conversationOrder, stored.conversations.map(item => item.id));
    // Saves now fail: the unsaved memory edits are exported with the stored history.
    const failed = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        window.__failPublish = true;
        api.getActiveConv().title = 'Unsaved title';
        api.state.settings.contextLength = 61;
        api.state.characters.bea = { name: 'Bea', description: 'Unsaved card' };
        return api.persistState(true);
    });
    assert.equal(failed, false);
    const unsaved = await download();
    const unsavedConv = unsaved.conversations.find(item => item.id === key);
    assert.equal(unsavedConv.title, 'Unsaved title');
    assert.deepEqual(unsavedConv.messages.map(message => message.content), ['stored question', 'stored answer']);
    assert.equal(unsaved.settings.contextLength, 61);
    assert.deepEqual(unsaved.characters.bea, { name: 'Bea', description: 'Unsaved card' });
    assert.equal(unsaved.settings.apiKey || '', '', 'no API key in an emergency copy');
    // Memory edits made after the export started are not in it: the copy is
    // the page at the moment it began, not a mix of two moments.
    const waiting = page.waitForEvent('download', { timeout: 30000 });
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        api.exportCurrentStorageSnapshot();
        await new Promise(resolve => setTimeout(resolve, 0));
        api.getActiveConv().title = 'Edited during export';
        api.state.characters.bea.description = 'Edited during export';
    });
    const moment = JSON.parse(fs.readFileSync(await (await waiting).path(), 'utf8'));
    assert.deepEqual({ title: moment.conversations.find(item => item.id === key).title, card: moment.characters.bea.description },
        { title: 'Unsaved title', card: 'Unsaved card' });
    // The Android shell streams the copy into the native export: the legacy
    // whole-file interface and its size limit are not used. However the export
    // ends, the full backup button it marked busy comes back.
    async function nativeExport(mode) {
        const run = await page.evaluate(async mode => {
            const button = document.getElementById('exportAllBtn'), label = button.textContent;
            const mock = window.__nativeMock = { streams: 0, legacy: 0, cancels: 0, finishes: 0, chunks: [], written: 0, busy: null };
            let unblock = null;
            window.OpenTavernNative = {
                async getExportCapabilities() { return { protocolVersion: 4, streamExportVersion: 1, streamChunkBytes: 8192, chunkBytes: 8192, maxExportBytes: 1024 }; },
                async beginStreamExport() { mock.streams++; return { success: true, exportId: 'emergency' }; },
                async beginExport() { mock.legacy++; return { success: true, exportId: 'legacy' }; },
                async appendExportChunk(id, chunk, offset) {
                    mock.busy = { disabled: button.disabled, text: button.textContent };
                    if (mode === 'fail') return { success: false, code: 'EXPORT_WRITE_FAILED' };
                    if (mode === 'cancel') await new Promise(resolve => { unblock = resolve; });
                    if (offset !== mock.written) throw new Error('bad offset');
                    mock.chunks.push(chunk); mock.written += atob(chunk).length; return { success: true, writtenBytes: mock.written };
                },
                async finishStreamExport(id, total) { mock.finishes++; mock.total = total; return { success: true }; },
                async finishExport() { return { success: true }; },
                async getExportStatus() { return { state: 'completed', result: { success: true, verified: true, where: 'downloads', filename: 'unsaved.json' } }; },
                async cancelExport() { mock.cancels++; if (unblock) unblock(); return { success: true }; }
            };
            const running = window.__recordModeTest.exportCurrentStorageSnapshot();
            if (mode === 'cancel') {
                while (!unblock) await new Promise(resolve => setTimeout(resolve, 10));
                document.querySelector('#ot-stream-backup-progress button').click();
            }
            const result = await running;
            const bytes = Uint8Array.from(mock.chunks.flatMap(chunk => Array.from(atob(chunk), char => char.charCodeAt(0))));
            return { success: !!(result && result.success), code: result && result.code || null, streams: mock.streams, legacy: mock.legacy,
                cancels: mock.cancels, finishes: mock.finishes, total: mock.total, size: bytes.length,
                data: mode === 'ok' ? JSON.parse(new TextDecoder().decode(bytes)) : null, busy: mock.busy,
                panel: !!document.getElementById('ot-stream-backup-progress'), button: { disabled: button.disabled, text: button.textContent }, label };
        }, mode);
        assert.equal(run.busy.disabled, true, mode + ': the full backup button is busy during the export');
        assert.equal(run.panel, false, mode + ': progress panel closed');
        assert.deepEqual(run.button, { disabled: false, text: run.label }, mode + ': full backup button restored');
        // A failure or cancel leaves a glass alert open; close it before the next run.
        await page.evaluate(() => { const ok = document.getElementById('appDialogOkBtn'); if (ok && ok.offsetParent) ok.click(); });
        return run;
    }
    const native = await nativeExport('ok');
    assert.equal(native.success, true);
    assert.deepEqual({ streams: native.streams, legacy: native.legacy }, { streams: 1, legacy: 0 });
    assert.ok(native.size > 1024 && native.total === native.size, 'larger than the legacy limit: ' + native.size);
    const nativeConv = native.data.conversations.find(item => item.id === key);
    assert.deepEqual(nativeConv.messages.map(message => message.content), ['stored question', 'stored answer']);
    assert.equal(nativeConv.title, 'Edited during export');
    const writeFailed = await nativeExport('fail');
    assert.deepEqual({ success: writeFailed.success, code: writeFailed.code, cancels: writeFailed.cancels, finishes: writeFailed.finishes },
        { success: false, code: 'EXPORT_WRITE_FAILED', cancels: 1, finishes: 0 });
    const cancelled = await nativeExport('cancel');
    assert.deepEqual({ success: cancelled.success, code: cancelled.code, cancels: cancelled.cancels, finishes: cancelled.finishes },
        { success: false, code: 'EXPORT_CANCELLED', cancels: 1, finishes: 0 });
    assert.equal(await page.evaluate(async () => window.__recordModeTest.runtime().application.status().activeLeases), 0, 'read leases released');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage emergency export: stored histories with unsaved sections');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

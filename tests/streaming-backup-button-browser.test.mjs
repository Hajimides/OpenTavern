import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const original = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = '\r\n})();\r\n</script>\r\n</body>';
const html = original.replace(tail, `
let legacyBuilds = 0; const legacyBuild = buildFullBackupBlob;
buildFullBackupBlob = function(value) { legacyBuilds++; return legacyBuild(value); };
window.__streamTest = { state, StorageService, IDBStorage, backupAccessCoordinator,
    persistState, newConversation, getActiveConv, exportAllConversations,
    running: () => activeFullBackupRun, legacyBuilds: () => legacyBuilds,
    pending: readPendingNativeExports, setLanguage, settle: () => _persistQueue };
` + tail);
const server = http.createServer((req, res) => {
    const name = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
    if (!name.startsWith(root + path.sep) || !fs.existsSync(name) || fs.statSync(name).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', name.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream');
    res.end(name.endsWith('/index.html') ? html : fs.readFileSync(name));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const url = `http://127.0.0.1:${server.address().port}/index.html`;
async function fixture(mode, lang = 'en', width = 390) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await context.newPage(); const errors = []; const alerts = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', async dialog => { alerts.push(dialog.message()); await dialog.accept(); });
    await page.goto(url); await page.waitForFunction(() => window.__streamTest?.StorageService._savesArmed);
    await page.evaluate(async ({ mode, lang }) => {
        const api = __streamTest; await api.settle();
        api.newConversation(null); const conv = api.getActiveConv();
        conv.title = 'Stream fixture'; conv.messages = [
            { id: 'u', role: 'user', content: 'before export', createdAt: 1000 },
            { id: 'a', role: 'assistant', content: '正文😀'.repeat(5000), createdAt: 1000 }
        ];
        api.state.settings.apiKey = 'must-not-leak'; api.state.settings.saveApiKey = true;
        api.state.settings.backupIncludeApiKeys = false; api.setLanguage(lang);
        await api.persistState(true); localStorage.removeItem('opentavern-last-backup');
        window.mock = { chunks: [], streams: 0, legacy: 0, finishes: 0, cancels: 0, written: 0,
            terminal: mode === 'saving' || mode === 'commitCancel' ? 'active' : 'completed', mode };
        window.OpenTavernNative = {
            async getExportCapabilities() {
                if (mode === 'capFailure') throw new Error('capability unavailable');
                if (mode === 'capHang') return new Promise(() => {});
                return { protocolVersion: mode === 'legacy' ? 3 : 4, streamExportVersion: mode === 'legacy' ? undefined : 1,
                    streamChunkBytes: 8192, chunkBytes: 8192, maxExportBytes: 512 * 1024 * 1024 };
            },
            async beginStreamExport() { mock.streams++; return { success: true, exportId: 'stream' }; },
            async beginExport() { mock.legacy++; return { success: true, exportId: 'legacy' }; },
            async appendExportChunk(id, chunk, offset) {
                if (offset !== mock.written) throw new Error('bad offset');
                mock.chunks.push(chunk); mock.written += atob(chunk).length;
                if ((mode === 'held' || mode === 'cancel') && mock.chunks.length === 1) await new Promise(resolve => { mock.release = resolve; });
                if (mode === 'appendFailure') return { success: false, code: 'EXPORT_WRITE_FAILED' };
                return { success: true, writtenBytes: mock.written };
            },
            async finishStreamExport(id, total) {
                mock.finishes++; mock.finalBytes = total; mock.phaseAtFinish = api.backupAccessCoordinator.getState().phase;
                if (mode === 'unconfirmed') throw new Error('lost finish reply');
                return { success: true };
            },
            async finishExport() { mock.finishes++; return { success: true }; },
            async getExportStatus() {
                if (mock.terminal === 'active') return { state: 'active', phase: 'awaiting_picker' };
                return { state: mock.terminal, result: mock.terminal === 'completed'
                    ? { success: true, verified: true, where: 'downloads', filename: 'backup.json' }
                    : { success: false, code: 'EXPORT_CANCELLED' } };
            },
            async cancelExport() { mock.cancels++; if (mode !== 'commitCancel') mock.terminal = 'cancelled';
                else mock.terminal = 'completed'; return { success: true }; }
        };
    }, { mode, lang });
    return { context, page, errors, alerts };
}
async function click(page) {
    await page.evaluate(() => { document.getElementById('exportAllBtn').click(); window.exportResult = __streamTest.running(); });
}
async function completed(page) {
    const result = await page.evaluate(() => window.exportResult);
    assert.equal(await page.locator('#ot-stream-backup-progress').count(), 0);
    assert.equal(await page.evaluate(() => document.getElementById('exportAllBtn').disabled), false);
    return result;
}
try {
    // Genuine button dispatch, backpressure, read-only edits, shared source and release-before-save.
    for (const [lang, width] of [['en', 390], ['zh-CN', 1280], ['zh-TW', 390]]) {
        const f = await fixture('held', lang, width); const { page } = f;
        await click(page); await page.waitForFunction(() => !!mock.release);
        const during = await page.evaluate(() => {
            const api = __streamTest; const input = document.getElementById('userName');
            input.value = 'unsaved draft'; input.dispatchEvent(new Event('input', { bubbles: true }));
            window.later = api.backupAccessCoordinator.write(() => { api.getActiveConv().messages[0].content = 'later write'; });
            return { phase: api.backupAccessCoordinator.getState().phase, source: api.getActiveConv().messages[0].content,
                userName: api.state.settings.userName, draft: input.value,
                sameRun: api.exportAllConversations() === api.running(), text: document.getElementById('ot-stream-backup-progress').textContent };
        });
        assert.equal(during.phase, 'reading'); assert.equal(during.source, 'before export');
        assert.notEqual(during.userName, 'unsaved draft'); assert.equal(during.draft, 'unsaved draft'); assert.equal(during.sameRun, true);
        assert.match(during.text, lang === 'en' ? /Reading|Written/ : lang === 'zh-CN' ? /读取|写入/ : /讀取|寫入/);
        const panel = await page.locator('#ot-stream-backup-progress').boundingBox();
        assert.ok(panel.x >= 0 && panel.x + panel.width <= width);
        await page.evaluate(() => mock.release()); assert.equal((await completed(page)).success, true);
        const after = await page.evaluate(async () => { await later; return { ...mock, release: undefined,
            legacyBuilds: __streamTest.legacyBuilds(), backup: localStorage.getItem('opentavern-last-backup'), pending: __streamTest.pending(),
            content: __streamTest.getActiveConv().messages[0].content }; });
        const bytes = Buffer.concat(after.chunks.map(value => Buffer.from(value, 'base64')));
        const data = JSON.parse(bytes.toString());
        assert.equal(data.type, 'opentavern-full-export'); assert.equal(data.conversations[0].messages[0].content, 'before export');
        assert.equal(data.settings.apiKey, ''); assert.equal(after.content, 'later write');
        assert.equal(after.finalBytes, bytes.length); assert.equal(after.phaseAtFinish, 'idle');
        assert.equal(after.streams, 1); assert.equal(after.legacyBuilds, 0); assert.ok(after.backup); assert.deepEqual(after.pending, []);
        assert.deepEqual(f.errors, []); await f.context.close();
    }
    for (const mode of ['legacy', 'capFailure', 'capHang', 'appendFailure', 'unconfirmed', 'cancel', 'commitCancel', 'saving', 'waiting']) {
        const f = await fixture(mode); const { page } = f;
        if (mode === 'waiting') await page.evaluate(() => {
            window.busy = __streamTest.backupAccessCoordinator.write(() => new Promise(resolve => { window.endBusy = resolve; }));
        });
        await click(page);
        if (mode === 'capHang') await page.locator('#ot-stream-backup-progress button').click();
        if (mode === 'cancel') {
            await page.waitForFunction(() => !!mock.release);
            await page.locator('#ot-stream-backup-progress button').click(); await page.evaluate(() => mock.release());
        }
        if (mode === 'waiting') {
            await page.waitForFunction(() => __streamTest.backupAccessCoordinator.getState().phase === 'waiting');
            await page.locator('#ot-stream-backup-progress button').click();
        }
        if (mode === 'saving' || mode === 'commitCancel') {
            await page.waitForFunction(() => mock.finishes > 0);
            assert.equal(await page.evaluate(() => __streamTest.backupAccessCoordinator.getState().phase), 'idle');
            if (mode === 'commitCancel') await page.locator('#ot-stream-backup-progress button').click();
            else await page.evaluate(() => { mock.terminal = 'completed'; });
        }
        const result = await completed(page);
        const after = await page.evaluate(() => ({ ...mock, release: undefined, builds: __streamTest.legacyBuilds(),
            pending: __streamTest.pending(), backup: localStorage.getItem('opentavern-last-backup') }));
        if (mode === 'legacy' || mode === 'capFailure') { assert.equal(after.streams, 0); assert.equal(after.legacy, 1); assert.equal(after.builds, 1); assert.ok(after.backup); }
        else if (mode === 'appendFailure') { assert.equal(result.code, 'EXPORT_WRITE_FAILED'); assert.equal(after.finishes, 0); assert.equal(after.cancels, 1); assert.equal(after.backup, null); }
        else if (mode === 'unconfirmed') { assert.equal(result.code, 'EXPORT_SAVE_UNCONFIRMED'); assert.equal(after.pending.length, 1); assert.equal(after.backup, null); assert.equal(after.builds, 0); }
        else if (mode === 'waiting' || mode === 'cancel' || mode === 'capHang') { assert.equal(result.code, 'EXPORT_CANCELLED'); assert.equal(after.finishes, 0); assert.equal(after.backup, null); if (mode === 'waiting') await page.evaluate(() => endBusy()); }
        else { assert.equal(result.success, true); assert.ok(after.backup); }
        assert.deepEqual(f.errors, []); await f.context.close();
    }
    for (const accept of [false, true]) {
        const f = await fixture('keys'); const { page } = f;
        await page.evaluate(async () => { __streamTest.state.settings.backupIncludeApiKeys = true; await __streamTest.persistState(true); });
        await click(page);
        await page.waitForFunction(() => !document.getElementById('appDialogModal').classList.contains('hidden'));
        assert.match(await page.locator('#appDialogMessage').textContent(), /API Keys|plaintext/);
        assert.equal(await page.evaluate(() => mock.streams), 0);
        await page.locator(accept ? '#appDialogOkBtn' : '#appDialogCancelBtn').click();
        await completed(page);
        const data = await page.evaluate(() => ({ streams: mock.streams, chunks: mock.chunks }));
        assert.equal(data.streams, accept ? 1 : 0);
        if (accept) assert.equal(JSON.parse(Buffer.concat(data.chunks.map(v => Buffer.from(v, 'base64')))).settings.apiKey, 'must-not-leak');
        assert.deepEqual(f.errors, []); await f.context.close();
    }
    console.log('streaming backup button: three locales, narrow/wide layout, isolation, legacy fallback, cancellation, native save and uncertainty passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

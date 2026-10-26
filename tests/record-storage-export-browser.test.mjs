/** Record storage mode: full and single-conversation exports read the records and match the snapshot-mode exports of the same data. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, IDBStorage, StorageService, getActiveConv, dom, renderMessages, exportAllConversations, exportConversation, normalizeConversation, syncActiveResponseVersion, acquireFullBackupSource, backupAccessCoordinator, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
    const context = await browser.newContext({ acceptDownloads: true });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    const ids = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        api.state.settings.lang = 'en';
        const conv = api.getActiveConv();
        conv.title = 'Exported chat';
        conv.character = { name: 'Ada', description: 'Fixture Ada', first_mes: 'Hi' };
        conv.messages = [{ id: 'g1', role: 'assistant', content: 'Hi', createdAt: 1, speaker: 'Ada' },
            { id: 'u1', role: 'user', content: 'Question <b>one</b>', createdAt: 2, userVersions: [{ id: 'uv1', content: 'Question <b>one</b>', createdAt: 2 }], activeUserVersion: 0 },
            { id: 'a1', role: 'assistant', content: 'Answer ' + 'x'.repeat(5000), createdAt: 3, responseVersions: [{ id: 'rv1', createdAt: 3, userMessageId: 'u1', userVersionId: 'uv1',
                message: { role: 'assistant', content: 'Answer ' + 'x'.repeat(5000), createdAt: 3 } }], activeResponseVersion: 0 }];
        conv.summaries = [{ id: 's1', text: 'A summary', summaryVersion: 2, status: 'valid', sourceMessages: [] }];
        conv.favoriteMessageIds = ['a1'];
        api.state.characters.ada = { name: 'Ada', description: 'Fixture Ada' };
        // Stored conversations are normalized, as the app saves them after loading.
        api.normalizeConversation(conv);
        conv.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(conv, message); });
        await api.persistState(true);
        return { conv: conv.id };
    });
    await settle(page);
    async function download(run, arg) {
        const waiting = page.waitForEvent('download', { timeout: 30000 });
        // The export promise settles after the save; only the download matters here.
        await page.evaluate(({ source, arg }) => { (0, eval)('(' + source + ')')(arg); }, { source: run.toString(), arg });
        const file = await waiting;
        return JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
    }
    const strip = data => { const copy = structuredClone(data); delete copy.exported_at; return copy; };
    const legacyFull = await download(() => window.__recordModeTest.exportAllConversations(true));
    const legacyOne = await download(id => window.__recordModeTest.exportConversation(id), ids.conv);
    await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
    await load(page);
    assert.equal(await page.evaluate(() => window.__recordModeTest.runtime().application.status().migration.status), 'migrated');
    const recordFull = await download(() => window.__recordModeTest.exportAllConversations(true));
    const recordOne = await download(id => window.__recordModeTest.exportConversation(id), ids.conv);
    assert.equal(recordFull.conversations[0].messages.length, 3, 'record export carries the stored history');
    assert.deepEqual(strip(recordFull), strip(legacyFull));
    assert.deepEqual(strip(recordOne), strip(legacyOne));
    // The native stream path reads the same pinned source; writers stay open.
    const native = await page.evaluate(async () => {
        const api = window.__recordModeTest, source = await api.acquireFullBackupSource(null, false, () => {});
        const access = api.backupAccessCoordinator.getState().phase, parts = [];
        try { for await (const bytes of source.createByteStream()) parts.push(new TextDecoder().decode(bytes, { stream: true })); return { text: parts.join(''), valid: await source.validate(), access }; }
        finally { await source.release(); }
    });
    assert.equal(native.valid, true); assert.equal(native.access, 'idle', 'record export does not block writers');
    assert.deepEqual(strip(JSON.parse(native.text)), strip(recordFull));
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage export:', JSON.stringify({ conversations: recordFull.conversations.length, bytes: JSON.stringify(recordFull).length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

/** Record storage mode: the prompt viewer previews the first and second stage from records, exactly as snapshot mode previews them from memory. */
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
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', twoStageEnabled: true, twoStageIncludeRecentContext: true, contextLength: 3 });
        const conv = api.getActiveConv();
        conv.title = 'Preview chat';
        conv.character = { name: 'Ada', description: 'Fixture Ada, a cartographer.', personality: 'Calm', first_mes: 'Hi' };
        conv.messages = [{ id: 'g1', role: 'assistant', content: 'Hi, I am Ada.', createdAt: 1 },
            { id: 'u1', role: 'user', content: 'Where are we?', createdAt: 2 },
            { id: 'a1', role: 'assistant', content: 'On the old map.', createdAt: 3 },
            { id: 's1', role: 'assistant', content: '<options>north</options>', createdAt: 4, stage: 'second', parentId: 'a1' },
            { id: 'u2', role: 'user', content: 'Show me the river.', createdAt: 5 },
            { id: 'a2', role: 'assistant', content: 'The river bends east.', createdAt: 6 }];
        api.normalizeConversation(conv);
        conv.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(conv, message); });
        await api.persistState(true);
    });
    await settle(page);
    async function preview() {
        const read = async () => {
            await page.waitForFunction(() => { const text = document.getElementById('promptViewerContent').textContent; return text && !text.includes('…'); });
            await page.waitForTimeout(300);
            return page.evaluate(() => ({ content: document.getElementById('promptViewerContent').textContent,
                diagnostics: document.getElementById('promptViewerDiagnostics').textContent }));
        };
        await page.evaluate(() => { document.getElementById('promptViewerContent').textContent = ''; document.getElementById('viewPromptBtn').click(); });
        const first = await read();
        await page.evaluate(() => { document.getElementById('promptViewerContent').textContent = ''; document.getElementById('promptStageSecondBtn').click(); });
        const second = await read();
        await page.evaluate(() => document.getElementById('promptViewerModal').classList.add('hidden'));
        return { first, second };
    }
    const snapshot = await preview();
    assert.ok(snapshot.first.content.includes('Show me the river.') && snapshot.second.content.includes('The river bends east.'), 'snapshot preview has the history');
    await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
    await load(page);
    assert.equal(await page.evaluate(() => window.__recordModeTest.runtime().application.status().migration.status), 'migrated');
    const record = await preview();
    assert.deepEqual(record.first, snapshot.first, 'first-stage preview');
    assert.deepEqual(record.second, snapshot.second, 'second-stage preview');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage prompt viewer:', JSON.stringify({ first: record.first.content.length, second: record.second.content.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

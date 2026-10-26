/** Record storage mode: restoring a full backup merges it into the records exactly as the snapshot-mode restore merges it into memory. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, importConversations, exportAllConversations, normalizeConversation, syncActiveResponseVersion, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
// The backup: one new and one existing conversation (raw histories), a new and
// an existing card, a new world book, settings with a key and a new global regex.
const backup = {
    version: 4, type: 'opentavern-full-export', stateSchemaVersion: 5, messageHistoryVersion: 3, exported_at: '2026-01-01T00:00:00.000Z',
    settings: { lang: 'en', contextLength: 33, apiKey: 'backup-key', regexScripts: [{ id: 'rx-new', scriptName: 'Backup regex', findRegex: 'a', replaceString: 'b' }] },
    conversations: [
        { id: 'restored', title: 'Restored chat', character: { name: 'Bea', description: 'Backup Bea' }, messages: [
            { id: 'r1', role: 'assistant', content: 'Hello from Bea', createdAt: 1 }, { id: 'r2', role: 'user', content: 'Hi Bea', createdAt: 2 },
            { id: 'r3', role: 'assistant', content: 'Reply', createdAt: 3 }, { id: 'r4', role: 'assistant', content: '<options/>', createdAt: 4, stage: 'second', parentId: 'r3' }] },
        { id: 'local1', title: 'Should not replace', messages: [{ id: 'x', role: 'user', content: 'ignored', createdAt: 9 }] },
        { id: 'bad', title: 'No messages' }],
    conversationOrder: ['restored', 'local1', 'bad'],
    characters: { bea: { name: 'Bea', description: 'Backup Bea' }, ada: { name: 'Ada', description: 'Backup Ada' } },
    worldBooks: { wb: { name: 'Backup book', entries: { e1: { keys: ['dragon'], content: 'Dragons' } } } },
    worldBookOrder: ['wb'], charactersMigrated: true
};
const known = new Set(['restored', 'local1', 'r1', 'r2', 'r3', 'r4', 'l1', 'l2', 'wb', 'wl', 'rx-new']);
function mask(value) {
    if (Array.isArray(value)) return value.map(mask);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value).sort()) {
        const item = value[key];
        // Runtime-only fields (the snapshot export keeps a render counter).
        if (key.startsWith('_')) continue;
        if ((key === 'id' || key === 'userVersionId' || key === 'activeConvId' || /PersonaId$/.test(key)) && typeof item === 'string' && !known.has(item)) out[key] = '<generated>';
        else if (typeof item === 'number' && item > 1e12) out[key] = '<time>';
        else if (typeof item === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(item)) out[key] = '<time>';
        else out[key] = mask(item);
    }
    return out;
}
async function run(recordMode) {
    const context = await browser.newContext({ acceptDownloads: true });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push((recordMode ? 'record: ' : 'snapshot: ') + error.message));
    await load(page);
    // The same local data on both devices, saved by the snapshot app.
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        api.state.settings.lang = 'en';
        const conv = api.getActiveConv();
        conv.id = 'local1'; api.state.conversations = { local1: conv }; api.state.conversationOrder = ['local1']; api.state.activeConvId = 'local1';
        conv.title = 'Local chat'; conv.character = { name: 'Ada', description: 'Local Ada' };
        conv.messages = [{ id: 'l1', role: 'assistant', content: 'Local hello', createdAt: 5 }, { id: 'l2', role: 'user', content: 'Local question', createdAt: 6 }];
        api.normalizeConversation(conv);
        conv.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(conv, message); });
        api.state.characters = { ada: { name: 'Ada', description: 'Local Ada' } };
        api.state.worldBooks = { wl: { name: 'Local book', entries: {} } }; api.state.worldBookOrder = ['wl'];
        await api.persistState(true);
    });
    await settle(page);
    if (recordMode) {
        await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
        await load(page);
        assert.equal(await page.evaluate(() => window.__recordModeTest.runtime().application.status().migration.status), 'migrated');
    }
    // Answers: restore settings yes, API keys no, new global regex yes, reload later.
    const answers = ['ok', 'cancel', 'ok', 'cancel'];
    const importing = page.evaluate(text => { window.__restoreDone = window.__recordModeTest.importConversations(new File([text], 'backup.json', { type: 'application/json' })).then(() => true); },
        JSON.stringify(backup));
    await importing;
    const seen = [];
    for (const answer of answers) {
        await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 30000 });
        seen.push((await page.locator('#appDialogMessage').textContent()).slice(0, 60));
        await page.locator(answer === 'ok' ? '#appDialogOkBtn' : '#appDialogCancelBtn').click();
        await page.waitForTimeout(150);
    }
    await page.waitForFunction(() => window.__restoreDone, null, { timeout: 30000 });
    await page.evaluate(() => window.__restoreDone);
    await settle(page);
    const waiting = page.waitForEvent('download', { timeout: 30000 });
    await page.evaluate(() => { window.__recordModeTest.exportAllConversations(true); });
    const file = await waiting;
    const exported = JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
    delete exported.exported_at;
    const inMemory = await page.evaluate(() => Array.isArray(window.__recordModeTest.state.conversations.restored?.messages) && window.__recordModeTest.state.conversations.restored.messages.length > 0);
    const memory = await page.evaluate(() => ({ order: window.__recordModeTest.state.conversationOrder, characters: Object.keys(window.__recordModeTest.state.characters).sort(),
        books: Object.keys(window.__recordModeTest.state.worldBooks).sort(), contextLength: window.__recordModeTest.state.settings.contextLength,
        apiKey: window.__recordModeTest.state.settings.apiKey || '' }));
    await context.close();
    return { exported, memory, seen, inMemory };
}
try {
    const snapshot = await run(false);
    const record = await run(true);
    assert.deepEqual(record.seen, snapshot.seen, 'the same questions in the same order');
    assert.deepEqual(record.memory, snapshot.memory, 'memory after restore');
    assert.deepEqual(record.memory.order, ['restored', 'local1']);
    assert.equal(record.memory.apiKey, '', 'declined API keys are not restored'); assert.equal(record.memory.contextLength, 33, 'accepted settings applied');
    assert.equal(snapshot.inMemory, true); assert.equal(record.inMemory, false, 'record restore keeps histories out of memory');
    assert.equal(record.exported.conversations.find(conv => conv.id === 'restored').messages.length, 4);
    assert.equal(record.exported.settings.apiKey, snapshot.exported.settings.apiKey);
    assert.deepEqual(mask(record.exported), mask(snapshot.exported));
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage restore:', JSON.stringify({ conversations: record.exported.conversations.length, questions: record.seen.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

/** Record storage mode: conversation create, prune, rename, switch and delete keep record histories intact. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, dom, renderMessages, newConversation, renameConversation, deleteConversation, loadConversation, applyTranslations, updateInputState, isPlaceholderConversation, switchView, refreshRecordConversationShell, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
        localStorage.setItem('opentavern_record_storage_v1', '1');
    });
    await context.route('https://api.record-conversations.test/**', route => route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ choices: [{ message: { content: 'Blank reply' }, finish_reason: 'stop' }] }) }));
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    const blank = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: 'https://api.record-conversations.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: false, twoStageEnabled: false, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
        api.applyTranslations(); await api.persistState(true); api.updateInputState();
        const conv = api.getActiveConv();
        api.switchView('chat'); api.renderMessages(); await api.runtime().paneOpening;
        return { id: conv.id, auto: conv.autoPlaceholder === true };
    });
    assert.equal(blank.auto, true, 'startup creates an automatic placeholder');
    await settle(page);
    async function stored() {
        return page.evaluate(async () => {
            const application = window.__recordModeTest.runtime().application;
            const lease = await application.acquireRead(), snapshot = lease.snapshot, result = {};
            try {
                const collection = await snapshot.field(snapshot.root, 'conversations');
                for (const { key, handle } of (await snapshot.objectEntries(collection, { maxEntries: 100, maxBytes: 1024 * 1024 })).items) {
                    const data = (await snapshot.readFields(handle, ['title', 'messages'], { maxBytes: 4 * 1024 * 1024 })).data;
                    result[key] = { title: data.title, messages: (data.messages || []).map(m => m.content) };
                }
                result.order = await snapshot.read(await snapshot.field(snapshot.root, 'conversationOrder'));
                result.active = await snapshot.read(await snapshot.field(snapshot.root, 'activeConvId'));
            } finally { await lease.release(); }
            return result;
        });
    }
    // Writing in the automatic blank chat makes it a real conversation even
    // though its shell holds no messages.
    await page.locator('#messageInput').fill('Hello blank'); await page.locator('#sendBtn').click();
    for (let i = 0; i < 200 && ((await stored())[blank.id]?.messages.length || 0) < 2; i++) await page.waitForTimeout(100);
    await settle(page);
    assert.deepEqual((await stored())[blank.id].messages, ['Hello blank', 'Blank reply']);
    assert.equal(await page.evaluate(id => window.__recordModeTest.isPlaceholderConversation(window.__recordModeTest.state.conversations[id]), blank.id), false);
    // Starting a character chat prunes only unused placeholders.
    const ada = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        api.newConversation({ name: 'Ada', description: 'Fixture Ada', first_mes: 'Hi from Ada' });
        await api.persistState(true);
        return api.state.activeConvId;
    });
    await settle(page);
    let data = await stored();
    assert.ok(data[blank.id], 'the used blank chat survived the placeholder prune');
    assert.deepEqual(data[blank.id].messages, ['Hello blank', 'Blank reply']);
    assert.deepEqual(data[ada].messages, ['Hi from Ada']);
    assert.deepEqual(data.order, [ada, blank.id]);
    // Rename, then switch back: the pane shows the record history.
    await page.evaluate(async id => { const api = window.__recordModeTest; api.renameConversation(id, 'Renamed blank'); await api.persistState(true); }, blank.id);
    await page.evaluate(async id => { const api = window.__recordModeTest; await api.loadConversation(id); await api.runtime().paneOpening; }, blank.id);
    await page.waitForFunction(id => window.__recordModeTest.runtime().paneKey === id && document.querySelectorAll('#messagesContainer .ot-message').length === 2, blank.id);
    assert.ok((await page.locator('#messagesContainer').textContent()).includes('Blank reply'));
    await settle(page);
    data = await stored();
    assert.equal(data[blank.id].title, 'Renamed blank'); assert.equal(data.active, blank.id);
    // Delete the character chat through the confirmation dialog.
    const deleting = page.evaluate(id => window.__recordModeTest.deleteConversation(id), ada);
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    // A stray error alert would be queued in front of the confirmation.
    assert.equal(await page.locator('#appDialogTitle').textContent(), '删除对话');
    await page.locator('#appDialogModal #appDialogActions button').last().click();
    await deleting; await settle(page);
    data = await stored();
    assert.equal(data[ada], undefined); assert.deepEqual(data.order, [blank.id]);
    await load(page);
    const after = await page.evaluate(() => ({ active: window.__recordModeTest.state.activeConvId, ids: Object.keys(window.__recordModeTest.state.conversations),
        title: window.__recordModeTest.getActiveConv().title, status: window.__recordModeTest.runtime().application.status().migration.status }));
    assert.deepEqual(after, { active: blank.id, ids: [blank.id], title: 'Renamed blank', status: 'current' });
    // Startup reads the stored message counts.
    assert.equal(await page.evaluate(id => window.__recordModeTest.isPlaceholderConversation(window.__recordModeTest.state.conversations[id]), blank.id), false);
    assert.deepEqual((await stored())[blank.id].messages, ['Hello blank', 'Blank reply']);
    // An unused automatic placeholder (deleting the last chat creates one) is
    // still pruned once its empty history has been saved.
    const deletingLast = page.evaluate(id => window.__recordModeTest.deleteConversation(id), blank.id);
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    await page.locator('#appDialogModal #appDialogActions button').last().click();
    await deletingLast; await settle(page);
    const placeholder = await page.evaluate(() => window.__recordModeTest.state.activeConvId);
    assert.ok((await stored())[placeholder], 'placeholder saved');
    const bea = await page.evaluate(async () => { const api = window.__recordModeTest; api.newConversation({ name: 'Bea', first_mes: 'Hi from Bea' }); await api.persistState(true); return api.state.activeConvId; });
    await settle(page);
    data = await stored();
    assert.equal(data[placeholder], undefined, 'unused placeholder pruned'); assert.deepEqual(data.order, [bea]);
    async function confirmDelete(id) {
        const deleting = page.evaluate(key => window.__recordModeTest.deleteConversation(key), id);
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        await page.locator('#appDialogModal #appDialogActions button').last().click();
        await deleting; await settle(page);
        return page.evaluate(() => window.__recordModeTest.state.activeConvId);
    }
    async function startChat(name) {
        const id = await page.evaluate(async name => { const api = window.__recordModeTest; api.newConversation({ name, first_mes: 'Hi from ' + name }); await api.persistState(true); return api.state.activeConvId; }, name);
        await settle(page); return id;
    }
    // An automatic placeholder that gained messages through a record commit
    // keeps them: the shell refresh records its stored count.
    const second = await confirmDelete(bea);
    await page.evaluate(async key => { const api = window.__recordModeTest, app = api.runtime().application;
        app.enqueue([{ op: 'set', path: ['conversations', key, 'messages'], value: [{ id: 'p1', role: 'user', content: 'kept', createdAt: 1 }] }], { expectedRevision: app.status().revision });
        await app.flush(); await api.refreshRecordConversationShell(key); }, second);
    const cid = await startChat('Cid');
    data = await stored();
    assert.deepEqual(data[second]?.messages, ['kept'], 'a placeholder with stored messages survived the prune');
    // Legacy data: an automatic chat with messages that kept its placeholder
    // title (the old app titled a chat only when leaving it). Startup reads its count.
    const placeholderTitle = await page.evaluate(key => window.__recordModeTest.state.conversations[key].title, second);
    await page.evaluate(async ({ title, cid }) => { const app = window.__recordModeTest.runtime().application;
        app.enqueue([{ op: 'set', path: ['conversations', 'legacy'], value: { id: 'legacy', title, autoPlaceholder: true, created: 1, updated: 1, messages: [{ id: 'l1', role: 'user', content: 'old', createdAt: 1 }] } },
            { op: 'set', path: ['conversationOrder'], value: [cid, 'legacy'] }], { expectedRevision: app.status().revision });
        await app.flush(); }, { title: placeholderTitle, cid });
    await load(page);
    const dee = await startChat('Dee');
    data = await stored();
    assert.deepEqual(data.legacy?.messages, ['old'], 'a migrated chat with messages survived the prune');
    assert.ok(data[dee] && data[cid]);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage conversations:', JSON.stringify({ kept: blank.id === after.active, conversations: after.ids.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

/** Record storage mode: importing a character and editing the conversation character write greetings only into empty record histories. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, dom, renderMessages, newConversation, renameConversation, loadConversation, applyTranslations, updateInputState, switchView, attachImportedCharacterToChat, openCharacterEditor, saveCharacterEdits, recordWriteGreetingIfEmpty, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
    await context.route('https://api.record-editors.test/**', route => route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ choices: [{ message: { content: 'Blank reply' }, finish_reason: 'stop' }] }) }));
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    const blank = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: 'https://api.record-editors.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: false, twoStageEnabled: false, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
        api.applyTranslations(); await api.persistState(true); api.updateInputState();
        api.switchView('chat'); api.renderMessages(); await api.runtime().paneOpening;
        return api.state.activeConvId;
    });
    await settle(page);
    async function stored() {
        return page.evaluate(async () => {
            const application = window.__recordModeTest.runtime().application;
            const lease = await application.acquireRead(), snapshot = lease.snapshot, result = {};
            try {
                const collection = await snapshot.field(snapshot.root, 'conversations');
                for (const { key, handle } of (await snapshot.objectEntries(collection, { maxEntries: 100, maxBytes: 1024 * 1024 })).items) {
                    const data = (await snapshot.readFields(handle, ['character', 'messages'], { maxBytes: 4 * 1024 * 1024 })).data;
                    result[key] = { character: data.character && data.character.name || null, messages: (data.messages || []).map(m => m.content) };
                }
                result.order = await snapshot.read(await snapshot.field(snapshot.root, 'conversationOrder'));
            } finally { await lease.release(); }
            return result;
        });
    }
    async function waitFor(check) {
        for (let i = 0; i < 200; i++) { const data = await stored(); if (check(data)) return data; await page.waitForTimeout(100); }
        return stored();
    }
    await page.locator('#messageInput').fill('Hello blank'); await page.locator('#sendBtn').click();
    let data = await waitFor(d => (d[blank]?.messages.length || 0) >= 2);
    await settle(page);
    assert.deepEqual(data[blank].messages, ['Hello blank', 'Blank reply']);
    // Importing a card while the chat has stored messages starts a new chat.
    const imported = await page.evaluate(async () => {
        const api = window.__recordModeTest, attached = api.attachImportedCharacterToChat({ name: 'Imp', first_mes: 'Imported hi' });
        await api.persistState(true); return attached.conv.id;
    });
    await settle(page);
    data = await waitFor(d => d[imported]);
    assert.notEqual(imported, blank, 'a chat with stored messages is never reused');
    assert.deepEqual(data[blank], { character: null, messages: ['Hello blank', 'Blank reply'] });
    assert.deepEqual(data[imported], { character: 'Imp', messages: ['Imported hi'] });
    // An empty user-created blank chat takes the imported card and its greeting.
    const empty = await page.evaluate(async () => { const api = window.__recordModeTest; api.newConversation(null); await api.persistState(true); return api.state.activeConvId; });
    await settle(page);
    const reused = await page.evaluate(async () => {
        const api = window.__recordModeTest, attached = api.attachImportedCharacterToChat({ name: 'Two', first_mes: 'Two hi' });
        await api.persistState(true); return attached.conv.id;
    });
    assert.equal(reused, empty, 'an empty chat is reused');
    data = await waitFor(d => (d[empty]?.messages.length || 0) === 1);
    assert.deepEqual(data[empty], { character: 'Two', messages: ['Two hi'] });
    await page.waitForFunction(() => document.querySelectorAll('#messagesContainer .ot-message').length === 1 && document.getElementById('messagesContainer').textContent.includes('Two hi'));
    // A chat created in memory and not yet saved has no known count; it is
    // never reused for an import.
    const unsaved = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        api.newConversation(null);
        const id = api.state.activeConvId, attached = api.attachImportedCharacterToChat({ name: 'Gus', first_mes: 'Gus hi' });
        await api.persistState(true); return { id, attached: attached.conv.id };
    });
    assert.notEqual(unsaved.attached, unsaved.id, 'an unsaved chat is not reused');
    data = await waitFor(d => d[unsaved.attached]);
    assert.deepEqual(data[unsaved.attached], { character: 'Gus', messages: ['Gus hi'] });
    // The greeting write re-checks the stored history at its own revision.
    assert.equal(await page.evaluate(key => window.__recordModeTest.recordWriteGreetingIfEmpty(key, [{ id: 'x', role: 'assistant', content: 'Intruder' }]), blank), false);
    assert.deepEqual((await stored())[blank].messages, ['Hello blank', 'Blank reply']);
    // The conversation character editor adds a greeting only to an empty history.
    async function editCharacter(id, name, greeting) {
        await page.evaluate(async ({ id, name, greeting }) => {
            const api = window.__recordModeTest;
            await api.loadConversation(id);
            api.openCharacterEditor({ mode: 'conversation' });
            api.dom.charEditName.value = name; api.dom.charEditFirstMes.value = greeting;
            await api.saveCharacterEdits();
        }, { id, name, greeting });
        await settle(page);
    }
    await editCharacter(blank, 'Eve', 'Eve hi');
    const second = await page.evaluate(async () => { const api = window.__recordModeTest; api.newConversation(null); await api.persistState(true); return api.state.activeConvId; });
    await settle(page);
    await editCharacter(second, 'Fay', 'Fay hi');
    data = await waitFor(d => (d[second]?.messages.length || 0) === 1);
    assert.deepEqual(data[blank], { character: 'Eve', messages: ['Hello blank', 'Blank reply'] }, 'a chat with messages gets no greeting');
    assert.deepEqual(data[second], { character: 'Fay', messages: ['Fay hi'] });
    await load(page);
    data = await stored();
    assert.deepEqual([data[blank], data[imported], data[empty], data[second]], [{ character: 'Eve', messages: ['Hello blank', 'Blank reply'] },
        { character: 'Imp', messages: ['Imported hi'] }, { character: 'Two', messages: ['Two hi'] }, { character: 'Fay', messages: ['Fay hi'] }]);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage editors:', JSON.stringify({ conversations: data.order.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

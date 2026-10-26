/** Record storage mode: a page closed while a reply streams recovers the same history as snapshot mode on the next start (pending regeneration, then the streamed draft). */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, dom, renderMessages, newConversation, applyTranslations, updateInputState, normalizeConversation, syncActiveResponseVersion, regenerateMessage, continueMessage, handleRecordMessageAction, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
const responses = [], sockets = new Set();
const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) {
        for await (const chunk of req) void chunk;
        const action = responses.shift() || { partial: 'unexpected' };
        if (action.content) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
            res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: action.content } }] }) + '\n\ndata: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
            return;
        }
        if (action.hold) {
            // The stream stays open until the page is closed.
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); res.flushHeaders();
            res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: action.hold } }] }) + '\n\n');
            return;
        }
        if (action.network) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.flushHeaders(); setTimeout(() => res.destroy(), 50); return; }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); res.flushHeaders();
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: action.partial || '', reasoning_content: action.cot || '' } }] }) + '\n\n');
        setTimeout(() => res.destroy(), 100);
        return;
    }
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' : ['.js', '.mjs'].includes(ext) ? 'text/javascript; charset=utf-8' :
        ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? html : fs.readFileSync(file));
});
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const errors = [];
async function load(page) {
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
    await ready;
    await page.waitForFunction(() => window.__recordModeTest);
}
const known = new Set(['g1']);
function mask(value) {
    if (Array.isArray(value)) return value.map(mask);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value).sort()) {
        const item = value[key];
        if (key.startsWith('_') || key === 'generationId' || key === 'usage') continue;
        if (/(^id$|Id$)/.test(key) && typeof item === 'string' && !known.has(item)) out[key] = '<generated>';
        else if (typeof item === 'number' && item > 1e12) out[key] = '<time>';
        else out[key] = mask(item);
    }
    return out;
}
async function run(recordMode) {
    const context = await browser.newContext();
    await context.addInitScript(recordMode => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', recordMode ? '1' : '0');
    }, recordMode);
    async function open() {
        const page = await context.newPage();
        page.on('pageerror', error => errors.push((recordMode ? 'record: ' : 'snapshot: ') + error.message));
        page.on('dialog', dialog => dialog.dismiss());
        await load(page);
        // The API key is not part of the stored state.
        await page.evaluate(async ({ origin }) => {
            const api = window.__recordModeTest;
            Object.assign(api.state.settings, { lang: 'en', apiEndpoint: origin + '/api/chat/completions', apiKey: 'fixture', model: 'fixture',
                inferenceBackend: 'remote-api', streamEnabled: true, twoStageEnabled: false, requestCotEnabled: false, summaryEnabled: false, startupView: 'last-chat' });
            api.renderMessages(); if (api.runtime()) await api.runtime().paneOpening;
        }, { origin });
        return page;
    }
    let page = await open();
    await page.evaluate(async ({ origin }) => {
        const api = window.__recordModeTest;
        api.applyTranslations();
        api.newConversation({ name: 'Ada', first_mes: 'Hello from Ada' });
        await api.persistState(true); api.updateInputState();
        api.renderMessages();
        if (api.runtime()) await api.runtime().paneOpening;
    }, { origin });
    const idle = () => page.waitForFunction(() => !window.__recordModeTest.state.isGenerating && window.__recordModeTest.saved(), null, { timeout: 30000 });
    async function history() {
        return page.evaluate(async recordMode => {
            const api = window.__recordModeTest, key = api.state.activeConvId;
            if (recordMode) {
                const lease = await api.runtime().application.acquireRead(), snapshot = lease.snapshot;
                try { return await snapshot.read(await snapshot.field(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key), 'messages'), { maxBytes: 8 * 1024 * 1024 }); }
                finally { await lease.release(); }
            }
            // The snapshot app normalizes a conversation when it loads it.
            const conv = JSON.parse(JSON.stringify(api.state.conversations[key]));
            api.normalizeConversation(conv);
            conv.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(conv, message); });
            return conv.messages;
        }, recordMode);
    }
    // The page is closed once the streamed text reached the draft store.
    async function closeWhileStreaming(text) {
        for (let i = 0; !(await draftTexts()).some(content => content.endsWith(text)); i++) {
            if (i >= 300) throw new Error('No draft for ' + text);
            await page.waitForTimeout(100);
        }
        await page.close();
        page = await open();
    }
    async function draftTexts() {
        return page.evaluate(async () => {
            const db = await new Promise((resolve, reject) => { const request = indexedDB.open('OpenTavernStreamDraftDB', 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
            try { return await new Promise((resolve, reject) => { const request = db.transaction('drafts').objectStore('drafts').getAll(); request.onsuccess = () => resolve(request.result.map(draft => String(draft.content))); request.onerror = () => reject(request.error); }); }
            finally { db.close(); }
        });
    }
    const drafts = async () => (await draftTexts()).length;
    async function act(action, index) {
        await page.evaluate(({ recordMode, action, index }) => {
            const api = window.__recordModeTest;
            if (recordMode) api.handleRecordMessageAction(action, { index });
            else (action === 'retry' ? api.regenerateMessage : api.continueMessage)(index);
        }, { recordMode, action, index });
    }
    responses.push({ content: 'First reply' });
    await page.locator('#messageInput').fill('A question'); await page.locator('#sendBtn').click();
    for (let i = 0; i < 100 && (await history()).length < 3; i++) await page.waitForTimeout(100);
    await idle();
    const savedDrafts = await drafts();
    // 1. The page closes while a reply streams: the text comes back as an incomplete reply.
    responses.push({ hold: 'Cut off' });
    await page.locator('#messageInput').fill('Second question'); await page.locator('#sendBtn').click();
    await closeWhileStreaming('Cut off');
    const first = await history(), firstDrafts = await drafts();
    // 2. The page closes during a regeneration: the reply is restored and the draft follows it.
    responses.push({ hold: 'Regenerated cut' });
    await act('retry', 4);
    await closeWhileStreaming('Regenerated cut');
    const second = await history();
    // 3. The page closes during a continuation: the streamed text is kept on the reply.
    responses.push({ hold: ' and more' });
    await act('continue', second.length - 1);
    await closeWhileStreaming(' and more');
    const third = await history(), lastDrafts = await drafts();
    // 4. A draft left behind after its reply was stored is not recovered again:
    // one carries the generation id of the saved first reply, one repeats the last reply's text.
    async function leaveDraft(draft) {
        await page.evaluate(async ({ draft, recordMode }) => {
            const api = window.__recordModeTest, key = api.state.activeConvId;
            let generationId = draft.generationId;
            if (!generationId) {
                let messages;
                if (recordMode) {
                    const lease = await api.runtime().application.acquireRead(), snapshot = lease.snapshot;
                    try { messages = await snapshot.read(await snapshot.field(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), key), 'messages'), { maxBytes: 8 * 1024 * 1024 }); }
                    finally { await lease.release(); }
                } else messages = api.state.conversations[key].messages;
                const stored = messages[draft.from];
                generationId = stored._streamGenerationId || stored._streamGenerationIds.at(-1);
            }
            const db = await new Promise((resolve, reject) => { const request = indexedDB.open('OpenTavernStreamDraftDB', 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
            await new Promise((resolve, reject) => { const tx = db.transaction('drafts', 'readwrite'); tx.objectStore('drafts').put({ content: draft.content, cot: draft.cot, conversationId: key, generationId, updatedAt: Date.now() }); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
            db.close();
        }, { draft, recordMode });
        await page.close();
        page = await open();
    }
    await leaveDraft({ from: 2, content: 'Stale draft', cot: '' });
    await leaveDraft({ generationId: 'unrelated-generation', content: third.at(-1).content, cot: '' });
    const fourth = await history(), fourthDrafts = await drafts();
    await context.close();
    return { first, second, third, fourth, drafts: [savedDrafts, firstDrafts, lastDrafts, fourthDrafts] };
}
try {
    const snapshot = await run(false);
    const record = await run(true);
    assert.deepEqual(snapshot.drafts, [0, 0, 0, 0]); assert.deepEqual(record.drafts, [0, 0, 0, 0], 'drafts are removed once stored or recovered');
    assert.deepEqual(record.first.map(m => m.content), ['Hello from Ada', 'A question', 'First reply', 'Second question', 'Cut off']);
    assert.equal(record.first[4].incomplete, true);
    assert.deepEqual(record.fourth.map(m => m.content), record.third.map(m => m.content));
    for (const step of ['first', 'second', 'third', 'fourth']) assert.deepEqual(mask(record[step]), mask(snapshot[step]), step);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage draft recovery:', JSON.stringify({ messages: record.third.map(m => m.content) }));
} finally {
    await browser.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
}

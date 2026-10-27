/** Record storage mode: copying a conversation and saving a generated ComfyUI image keep the stored history, matching snapshot mode. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, archiveCurrentConversation, generateComfyImageForCurrentChat, normalizeConversation, syncActiveResponseVersion, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const known = new Set(['g1', 'u1', 'uv1', 'a1', 'chat']);
function mask(value) {
    if (Array.isArray(value)) return value.map(mask);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value).sort()) {
        const item = value[key];
        if (key.startsWith('_')) continue;
        if ((key === 'id' || key === 'comfyPromptId') && typeof item === 'string' && !known.has(item)) out[key] = '<generated>';
        else if (typeof item === 'number' && item > 1e12) out[key] = '<time>';
        else out[key] = mask(item);
    }
    return out;
}
async function run(recordMode) {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await context.route('http://comfy.test/**', async route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/prompt') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ prompt_id: 'p1' }) });
        if (url.pathname === '/history/p1') return route.fulfill({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ p1: { outputs: { 9: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }) });
        if (url.pathname === '/view') return route.fulfill({ status: 200, contentType: 'image/png', body: png });
        return route.fulfill({ status: 404, body: '' });
    });
    // The progress socket is mocked too: a resolver may answer comfy.test.
    await context.routeWebSocket(/^ws:\/\/comfy\.test\//, ws => {
        setTimeout(() => ws.send(JSON.stringify({ type: 'executing', data: { prompt_id: 'p1', node: null } })), 50);
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push((recordMode ? 'record: ' : 'snapshot: ') + error.message));
    page.on('dialog', dialog => dialog.dismiss());
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', comfyEnabled: true, comfyServer: 'http://comfy.test', comfyPromptTemplate: '{{char}}: {{last_assistant}}',
            comfyWorkflow: { 6: { class_type: 'CLIPTextEncode', inputs: { text: '' } } }, comfyPositiveNodeId: '6', comfySeedNodeId: '' });
        const conv = api.getActiveConv();
        conv.id = 'chat'; api.state.conversations = { chat: conv }; api.state.conversationOrder = ['chat']; api.state.activeConvId = 'chat';
        conv.title = 'Picture chat'; conv.character = { name: 'Ada', description: 'Fixture Ada' };
        conv.messages = [{ id: 'g1', role: 'assistant', content: 'Hello there', createdAt: 1 },
            { id: 'u1', role: 'user', content: 'Paint the harbour', createdAt: 2, userVersions: [{ id: 'uv1', content: 'Paint the harbour', createdAt: 2 }], activeUserVersion: 0 },
            { id: 'a1', role: 'assistant', content: 'A quiet harbour at dawn', createdAt: 3 }];
        api.normalizeConversation(conv);
        conv.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(conv, message); });
        await api.persistState(true);
    });
    await settle(page);
    if (recordMode) {
        await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
        await load(page);
        assert.equal(await page.evaluate(() => window.__recordModeTest.runtime().application.status().migration.status), 'migrated');
    }
    // A generated image is saved as an assistant message.
    const prompts = [];
    page.on('request', request => { if (request.url() === 'http://comfy.test/prompt') prompts.push(JSON.parse(request.postData()).prompt); });
    await page.evaluate(() => { window.__comfyDone = false; window.__recordModeTest.generateComfyImageForCurrentChat().then(() => { window.__comfyDone = true; }, error => { window.__comfyDone = 'error ' + error.message; }); });
    await page.waitForFunction(() => window.__comfyDone !== false, null, { timeout: 60000 });
    assert.equal(await page.evaluate(() => window.__comfyDone), true);
    await settle(page);
    // Then the conversation is copied.
    await page.evaluate(() => window.__recordModeTest.archiveCurrentConversation());
    await page.waitForFunction(() => window.__recordModeTest.state.conversationOrder.length === 2, null, { timeout: 20000 });
    await settle(page);
    const result = await page.evaluate(async recordMode => {
        const api = window.__recordModeTest, order = api.state.conversationOrder.slice();
        let conversations;
        if (recordMode) {
            const application = api.runtime().application, lease = await application.acquireRead(), snapshot = lease.snapshot;
            try {
                const collection = await snapshot.field(snapshot.root, 'conversations'); conversations = {};
                for (const id of order) conversations[id] = await snapshot.read(await snapshot.field(collection, id), { maxBytes: 8 * 1024 * 1024 });
            } finally { await lease.release(); }
        } else {
            // The snapshot app normalizes a conversation when it loads it.
            conversations = JSON.parse(JSON.stringify(Object.fromEntries(order.map(id => [id, api.state.conversations[id]]))));
            for (const conv of Object.values(conversations)) {
                api.normalizeConversation(conv);
                conv.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(conv, message); });
            }
        }
        const copy = conversations[order[0]], original = conversations.chat;
        return { order: order.map(id => id === 'chat' ? 'chat' : '<copy>'), copyTitle: copy.title, copyId: copy.id === order[0],
            original: original.messages, copy: copy.messages };
    }, recordMode);
    await context.close();
    return { ...result, prompts };
}
// Startup gives an empty character conversation its greeting (init), in records.
async function greetingAtStartup() {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push('greeting: ' + error.message));
    await load(page);
    await page.evaluate(async () => {
        const api = window.__recordModeTest, conv = api.getActiveConv();
        conv.id = 'empty'; api.state.conversations = { empty: conv }; api.state.conversationOrder = ['empty']; api.state.activeConvId = 'empty';
        conv.character = { name: 'Bea', first_mes: 'Hello from Bea' }; conv.messages = [];
        api.state.settings.startupView = 'last-chat';
        await api.persistState(true);
    });
    await settle(page);
    await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
    await load(page);
    let stored = [];
    for (let i = 0; i < 100 && !stored.length; i++) {
        stored = await page.evaluate(async () => {
            const application = window.__recordModeTest.runtime().application, lease = await application.acquireRead(), snapshot = lease.snapshot;
            try { return (await snapshot.read(await snapshot.field(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'empty'), 'messages'))).map(m => m.content); }
            finally { await lease.release(); }
        });
        if (!stored.length) await page.waitForTimeout(100);
    }
    await context.close();
    return stored;
}
try {
    assert.deepEqual(await greetingAtStartup(), ['Hello from Bea'], 'startup greeting stored in records');
    const snapshot = await run(false);
    const record = await run(true);
    assert.equal(record.prompts.length, 1); assert.deepEqual(record.prompts, snapshot.prompts, 'the same image prompt (it uses the latest reply)');
    assert.equal(record.prompts[0][6].inputs.text, 'Ada: A quiet harbour at dawn');
    assert.equal(record.original.length, 4, 'the image message is stored');
    assert.deepEqual(record.order, ['<copy>', 'chat']); assert.equal(record.copyTitle, snapshot.copyTitle); assert.equal(record.copyId, true);
    assert.deepEqual(mask(record.original), mask(snapshot.original), 'stored history with the image matches the normalized snapshot history');
    assert.deepEqual(mask(record.copy), mask(record.original), 'the copy holds the whole history');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage copies:', JSON.stringify({ messages: record.original.length, title: record.copyTitle }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

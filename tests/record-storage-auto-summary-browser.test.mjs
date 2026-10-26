/** Record storage mode: autoSummarize without a configured API warns as snapshot mode does, and a repeated check on the same stored state reads none of the long history again. */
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
const html = original.replace(tail, '\nwindow.__recordModeTest = { state, persistState, getActiveConv, dom, renderMessages, newConversation, applyTranslations, updateInputState, normalizeConversation, syncActiveResponseVersion, autoSummarize, handleRecordMessageAction, runtime: () => recordStorageRuntime, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const errors = [];
async function run(recordMode) {
    const context = await browser.newContext();
    await context.addInitScript(recordMode => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern_record_storage_v1', recordMode ? '1' : '0');
    }, recordMode);
    const page = await context.newPage(), warnings = [];
    page.on('pageerror', error => errors.push((recordMode ? 'record: ' : 'snapshot: ') + error.message));
    page.on('console', message => { if (message.type() === 'warning' && message.text().includes('[autoSummarize]')) warnings.push(message.text()); });
    const ready = page.waitForEvent('console', { predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 30000 });
    await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' }); await ready;
    await page.waitForFunction(() => window.__recordModeTest);
    await page.evaluate(async () => {
        const api = window.__recordModeTest;
        Object.assign(api.state.settings, { lang: 'en', apiEndpoint: '', apiKey: '', summaryEnabled: true, summaryThreshold: 4, startupView: 'last-chat' });
        api.applyTranslations();
        api.newConversation({ name: 'Ada', first_mes: 'Hello from Ada' });
        const conv = api.getActiveConv();
        for (let i = 0; i < 12; i++) conv.messages.push({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: (i === 3 ? 'long '.repeat(150000) : 'turn ') + i, createdAt: 1000 + i });
        api.normalizeConversation(conv);
        await api.persistState(true);
    });
    // Automatic checks scheduled by the new chat settle first.
    await page.waitForTimeout(2000); warnings.length = 0;
    const reads = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        let chunks = 0; const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function(...args) { if (this.name === 'chunks') chunks++; return get.apply(this, args); };
        const counts = [];
        for (let i = 0; i < 2; i++) { const before = chunks; await api.autoSummarize(); await new Promise(resolve => setTimeout(resolve, 300)); counts.push(chunks - before); }
        IDBObjectStore.prototype.get = get;
        return counts;
    });
    await context.close();
    return { warnings, reads };
}
try {
    const snapshot = await run(false), record = await run(true);
    const first = warnings => warnings.map(text => text.split('\n')[0]);
    assert.equal(record.warnings.length, 2); assert.deepEqual(first(record.warnings), first(snapshot.warnings));
    assert.match(record.warnings[0], /API/);
    // The automatic check after the chat was stored read the history once.
    assert.deepEqual(record.reads, [0, 0], 'A repeated check read the history again');
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage auto summary:', JSON.stringify({ warnings: record.warnings.length, reads: record.reads }));
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

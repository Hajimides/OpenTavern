/** Record storage mode: conversations migrated from the snapshot are normalized once, as the page normalizes them on load, and exports match. */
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
// Generated ids and timestamps differ between runs; mask the ones the fixture did not contain.
function mask(value, known) {
    if (Array.isArray(value)) return value.map(item => mask(item, known));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value).sort()) {
        const item = value[key];
        if ((key === 'id' || key === 'userVersionId') && typeof item === 'string' && !known.has(item)) out[key] = '<generated>';
        else if (typeof item === 'number' && item > 1e12) out[key] = '<time>';
        else out[key] = mask(item, known);
    }
    return out;
}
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
    // Raw messages as an older version stored them: no versions, stages or links.
    const fixture = await page.evaluate(async () => {
        const api = window.__recordModeTest;
        api.state.settings.lang = 'en';
        const conv = api.getActiveConv();
        conv.title = 'Raw chat';
        conv.character = { name: 'Ada', description: 'Fixture Ada', first_mes: 'Hi' };
        conv.messages = [{ id: 'g1', role: 'assistant', content: 'Hi', createdAt: 1 },
            { id: 'u1', role: 'user', content: 'Question', createdAt: 2 },
            { id: 'a1', role: 'assistant', content: 'Answer', createdAt: 3 },
            { id: 's1', role: 'assistant', content: '<options/>', createdAt: 4, stage: 'second', parentId: 'a1' },
            { id: 'u2', role: 'user', content: 'Again', createdAt: 5 },
            { id: 'a2', role: 'assistant', content: 'Second answer', createdAt: 6 }];
        conv.summaries = [{ id: 'sum', text: 'Old summary', coveredStart: 0, coveredEnd: 1 }];
        await api.persistState(true);
        // The page's own normalization of the same conversation.
        const copy = JSON.parse(JSON.stringify(conv));
        api.normalizeConversation(copy);
        copy.messages.forEach(message => { if (message.role === 'assistant') api.syncActiveResponseVersion(copy, message); });
        return { id: conv.id, expected: JSON.parse(JSON.stringify(copy)) };
    });
    await settle(page);
    const known = new Set(['g1', 'u1', 'a1', 's1', 'u2', 'a2', 'sum', fixture.id]);
    async function storedConversation() {
        return page.evaluate(async id => {
            const application = window.__recordModeTest.runtime().application;
            const lease = await application.acquireRead(), snapshot = lease.snapshot;
            try {
                const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), id);
                const marker = await snapshot.field(snapshot.root, 'recordNormalizationVersion');
                return { conv: await snapshot.read(conv, { maxBytes: 8 * 1024 * 1024 }), marker: marker ? await snapshot.read(marker) : null, head: application.status().head };
            } finally { await lease.release(); }
        }, fixture.id);
    }
    async function download(run) {
        const waiting = page.waitForEvent('download', { timeout: 30000 });
        await page.evaluate(source => { (0, eval)('(' + source + ')')(); }, run.toString());
        const file = await waiting;
        return JSON.parse(fs.readFileSync(await file.path(), 'utf8'));
    }
    const strip = data => { const copy = structuredClone(data); delete copy.exported_at; return copy; };
    // The snapshot-mode export normalizes its in-memory copy before writing.
    const legacyExport = await download(() => window.__recordModeTest.exportAllConversations(true));
    await page.evaluate(() => localStorage.setItem('opentavern_record_storage_v1', '1'));
    await load(page);
    const status = await page.evaluate(() => window.__recordModeTest.runtime().application.status().migration);
    assert.equal(status.status, 'migrated'); assert.equal(status.normalized, true);
    const first = await storedConversation();
    assert.equal(first.marker, 1);
    assert.ok(first.conv.messages[2].responseVersions?.length, 'replies gained response versions');
    // Runtime-only fields never reach storage.
    const expected = JSON.parse(JSON.stringify(fixture.expected, (key, value) => key.startsWith('_') ? undefined : value));
    const actual = JSON.parse(JSON.stringify(first.conv, (key, value) => key.startsWith('_') ? undefined : value));
    assert.deepEqual(mask(actual, known), mask(expected, known));
    const recordExport = await download(() => window.__recordModeTest.exportAllConversations(true));
    assert.deepEqual(mask(strip(recordExport), known), mask(strip(legacyExport), known), 'exports of the same raw data match');
    // A second start finds the marker and publishes nothing new.
    await load(page);
    const second = await storedConversation();
    assert.equal(await page.evaluate(() => window.__recordModeTest.runtime().application.status().migration.status), 'current');
    assert.equal(await page.evaluate(() => window.__recordModeTest.runtime().application.status().migration.normalized), undefined);
    assert.deepEqual(second.conv, first.conv);
    assert.deepEqual(errors, [], 'page errors: ' + errors.join('\n'));
    console.log('record storage normalize:', JSON.stringify({ messages: first.conv.messages.length }));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

// Explicit desktop IndexedDB acceptance for the independently generated huge
// fixture. This does not load the application UI and is not APK restore evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
const [input] = process.argv.slice(2);
assert.match(input || '', /^\/tmp\/ot-apk-huge-input\.json$/);
const size = fs.statSync(input).size;
const names = ['record-generation-store.mjs', 'json-record-reader.mjs', 'json-record-tree.mjs', 'full-backup-stream.mjs'];
const sources = new Map(names.map(name => ['/' + name, fs.readFileSync(new URL('../src/' + name, import.meta.url))]));
const server = http.createServer((req, res) => {
    if (req.url === '/synthetic.json') {
        res.setHeader('Content-Type', 'application/json'); res.setHeader('Content-Length', size);
        const stream = fs.createReadStream(input); res.on('close', () => stream.destroy()); stream.pipe(res); return;
    }
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Isolated record tree validation</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const url = `http://127.0.0.1:${server.address().port}`;
const report = { inputBytes: size, browser: browser.version(), samples: [] };
let timer, sampling = false;
async function sample(cdp, phase) {
    if (sampling) return;
    sampling = true;
    try { report.samples.push({ phase, at: Date.now(), ...(await cdp.send('Runtime.getHeapUsage')) }); }
    catch (_) {} finally { sampling = false; }
}
try {
    let page = await context.newPage(); await page.goto(url);
    let cdp = await context.newCDPSession(page); await sample(cdp, 'before');
    timer = setInterval(() => sample(cdp, 'stage'), 2000);
    report.staged = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { stageJsonRecordTree } = await import('/json-record-tree.mjs');
        const store = await openRecordGenerationStore({ databaseName: 'isolated-huge-json-tree' });
        const response = await fetch('/synthetic.json'); if (!response.ok) throw Error('fixture fetch failed');
        const sourceReader = response.body.getReader();
        async function* source() {
            try { for (;;) { const part = await sourceReader.read(); if (part.done) break; yield part.value; } }
            finally { await sourceReader.cancel(); sourceReader.releaseLock(); }
        }
        const start = performance.now();
        const result = await stageJsonRecordTree(store, source(), { expectedHead: null });
        const parsedMs = performance.now() - start;
        if (await store.readHead() !== null) throw Error('stage visible before commit');
        const head = await result.stage.publish();
        store.close(); return { head, records: result.records, bytes: result.bytes, parsedMs };
    });
    clearInterval(timer); await sample(cdp, 'staged');
    await page.close(); page = await context.newPage(); await page.goto(url);
    cdp = await context.newCDPSession(page);
    timer = setInterval(() => sample(cdp, 'verify'), 2000);
    report.verified = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { createJsonRecordTreeReader } = await import('/json-record-tree.mjs');
        const store = await openRecordGenerationStore({ databaseName: 'isolated-huge-json-tree' });
        const reader = await store.openReader(); const tree = createJsonRecordTreeReader(reader);
        const start = performance.now(), root = await tree.root();
        const value = async (ref, key) => { const child = await tree.get(ref, key); return child ? tree.materialize(child) : undefined; };
        const digest = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
            .map(n => n.toString(16).padStart(2, '0')).join('');
        const conversations = await tree.get(root, 'conversations');
        const hashes = [], order = [];
        for await (const { child: conv } of tree.members(conversations)) {
            const conversation = await value(conv, 'id'); order.push(conversation);
            const messages = await tree.get(conv, 'messages');
            for await (const { child: message } of tree.members(messages)) {
                const id = await value(message, 'id'), role = await value(message, 'role');
                const content = await value(message, 'content');
                const row = { conversation, id, role, content: await digest(content), versions: [] };
                const versions = await tree.get(message, role === 'user' ? 'userVersions' : 'responseVersions');
                if (versions) for await (const { child: version } of tree.members(versions)) {
                    const target = role === 'user' ? version : await tree.get(version, 'message');
                    row.versions.push(await digest(await value(target, 'content')));
                }
                hashes.push(row);
            }
        }
        const settings = await tree.get(root, 'settings');
        const userName = await value(settings, 'userName');
        await reader.close(); store.close();
        return { order, hashes, userName, elapsedMs: performance.now() - start };
    });
    clearInterval(timer); await sample(cdp, 'verified');
    assert.deepEqual(report.verified.order, ['apk-control', 'apk-large-0', 'apk-large-1']);
    assert.equal(report.verified.hashes.length, 385);
    assert.equal(report.verified.userName, 'APK roundtrip 用户😀');
    const body = '备'.repeat(1024 * 1024) + '份😀\\\"\n';
    for (const message of report.verified.hashes) {
        const index = Number(message.id.split('-').at(-1));
        const expected = message.id === 'control-u' ? 'control 用户😀' : message.role === 'user'
            ? `question-${index}` : `${message.conversation}/${index}:` + body;
        const hash = createHash('sha256').update(expected).digest('hex');
        assert.equal(message.content, hash, message.id);
        assert.deepEqual(message.versions, [hash], message.id + ' version');
    }
    report.verified.messageCount = report.verified.hashes.length;
    report.verified.versionCount = report.verified.hashes.reduce((n, row) => n + row.versions.length, 0);
    delete report.verified.hashes;
    console.log(JSON.stringify(report, null, 2));
} finally {
    clearInterval(timer); await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve));
}

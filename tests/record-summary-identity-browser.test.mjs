/** Separately staged trees reuse the same record keys, so message identity for cached summary results is the written payload: two stores with the same shape but different text keep their own revisions. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const server = http.createServer((req, res) => {
    const name = req.url.slice(1);
    if (/^[\w-]+\.mjs$/.test(name) && fs.existsSync(new URL('../src/' + name, import.meta.url))) {
        res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(new URL('../src/' + name, import.meta.url))); return;
    }
    res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Summary identity</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/record-generation-store.mjs');
        const { stageJsonRecordTree: stage } = await import('/json-record-tree.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const { prepareRecordSummaryRequest } = await import('/record-summaries.mjs');
        const enc = new TextEncoder();
        async function* json(value) { yield enc.encode(JSON.stringify(value)); }
        const results = [];
        for (const [name, text] of [['record-summary-identity-a', 'A'], ['record-summary-identity-b', 'B']]) {
            const store = await open({ databaseName: name });
            const messages = Array.from({ length: 8 }, (_, i) => ({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: 'turn ' + i + ' ' + text }));
            const staged = await stage(store, json({ conversations: { chat: { id: 'chat', messages } } }), { expectedHead: null });
            const head = await staged.stage.publish(), snapshot = await openRecordSnapshot(store, { head });
            try {
                const conv = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat');
                const first = (await snapshot.arrayPage(await snapshot.field(conv, 'messages'), { offset: 2, limit: 1 })).items[0];
                const request = await prepareRecordSummaryRequest(snapshot, conv, { indices: [2, 3, 4, 5, 6] });
                results.push({ identity: await snapshot.recordIdentity(first), revisions: request.sources.map(source => source.revision).join() });
            } finally { await snapshot.close(); store.close?.(); }
        }
        return { identities: results[0].identity !== results[1].identity, revisions: results[0].revisions !== results[1].revisions, present: !!results[0].identity };
    });
    assert.deepEqual(result, { identities: true, revisions: true, present: true });
    console.log('record summary identity:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

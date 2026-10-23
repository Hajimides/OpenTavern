import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { normalizeLegacyMessageHistory } from './helpers/legacy-message-history.mjs';
import { normalizeLegacyConversationHeader } from './helpers/legacy-conversation-header.mjs';
import { normalizeLegacyRecordSummaries } from './helpers/legacy-record-summaries.mjs';
const names = ['record-generation-store.mjs', 'json-record-reader.mjs', 'json-record-tree.mjs', 'full-backup-stream.mjs', 'record-value.mjs', 'record-message-history.mjs', 'record-conversation-header.mjs', 'record-summary.mjs'];
const sources = new Map(names.map(name => ['/' + name, fs.readFileSync(new URL('../src/' + name, import.meta.url))]));
const body = '备'.repeat(1024 * 1024) + '😀\\\"\n';
const fixtures = [{ group: null, schemaVersion: 2, updated: 1000, messages: [
    { id: 'u', role: 'user', content: body, userVersions: [{ id: 'old', content: 'different' }, { id: 'match', content: body }], activeUserVersion: -1 },
    { id: 'main', role: 'assistant', content: body },
    { id: 'second', role: 'assistant', stage: 'second', parentId: 'main', content: 'second', responseVersions: [] }
], favoriteMessageIds: ['u', 'main', 'second', 'missing'], _pendingResponseRegeneration: { insertIndex: 0, messages: [{ id: 'restored', role: 'assistant', content: 'recover' }] } },
{ group: null, schemaVersion: 2, messages: [{ id: 'array-user', role: 'user', content: [body, null, { ignored: body }],
    userVersions: [{ id: 'v', content: body + ',,[object Object]' }], activeUserVersion: 0 }, { id: 'a', role: 'assistant', content: 'reply' }] },
{ characters: [{ name: 'A', description: body, avatar: body }, { name: 'B', first_mes: body }],
    messages: [{ role: 'user', content: body, attachments: [{ type: 'file', text: body }] }],
    _pendingResponseRegeneration: { insertIndex: 1, messages: [{ role: 'assistant', speaker: 'B', content: body }] },
    summaries: [{ id: '__proto__', text: body, coveredStart: 0, coveredEnd: 1 },
        { id: 'stale', text: 'stale', status: 'valid', summaryVersion: 2, sourceMessages: [{ id: 'missing', revision: 'invalid' }] }] }];
const expected = fixtures.map(value => {
    const header = normalizeLegacyConversationHeader(value);
    const history = normalizeLegacyMessageHistory(header.result, header.sequence);
    const result = normalizeLegacyRecordSummaries(history.result, history.sequence);
    return { hash: createHash('sha256').update(JSON.stringify(result.result)).digest('hex'), ids: result.sequence, recovered: result.recovered };
});
const server = http.createServer((req, res) => {
    if (/^\/fixture-[012]$/.test(req.url)) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(fixtures[Number(req.url.at(-1))])); return; }
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Record history normalization</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const actual = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/record-generation-store.mjs');
        const { stageJsonRecordTree: stage, createJsonRecordTreeWriter: writerFor, createJsonRecordTreeReader: treeFor } = await import('/json-record-tree.mjs');
        const { RecordValue } = await import('/record-value.mjs');
        const { normalizeRecordMessageHistory: normalize } = await import('/record-message-history.mjs');
        const { normalizeRecordConversationHeader: normalizeHeader } = await import('/record-conversation-header.mjs');
        const { normalizeRecordSummaries: normalizeSummaries } = await import('/record-summary.mjs');
        const results = [];
        for (let fixture = 0; fixture < 3; fixture++) {
            const store = await open({ databaseName: 'record-history-' + fixture });
            const response = await fetch('/fixture-' + fixture), stream = response.body.getReader();
            async function* source() { try { for (;;) { const next = await stream.read(); if (next.done) return; yield next.value; } } finally { stream.releaseLock(); } }
            const input = await stage(store, source(), { expectedHead: null }), inputReader = await input.stage.openReader();
            const value = RecordValue.from(inputReader, await treeFor(inputReader).root());
            const output = await store.createStaging({ expectedHead: null }), writer = writerFor(output);
            const native = RecordValue.prototype.native;
            let guardedLargeFields = 0, sequence = 0, recovered = false;
            RecordValue.prototype.native = async function() {
                if (this.ref && this.kind === 'scalar' && (await this.reader.recordInfo(this.ref.node)).bytes > 64 * 1024) {
                    throw Error('Normalization reconstructed a large scalar');
                }
                if (this.parts) throw Error('Normalization reconstructed a generated large string');
                return native.call(this);
            };
            try {
                const options = { makeId: () => 'new-' + ++sequence, now: () => 123456 };
                await normalizeHeader(value, options);
                await normalize(value, options);
                recovered = (await normalizeSummaries(value, options)).summaryCoverageRecovered;
                await writer.finish(await value.emit(writer)); guardedLargeFields++;
            } finally { RecordValue.prototype.native = native; }
            if (!guardedLargeFields) throw Error('guard was not exercised');
            await output.publish(); await inputReader.close(); await input.stage.discard();
            const reader = await store.openReader(), tree = treeFor(reader);
            // Test oracle only: reconstruct this bounded fixture after the guarded
            // normalization/storage phase. Production startup must remain lazy.
            const result = await tree.materialize(await tree.root(), { maxBytes: 128 * 1024 * 1024 });
            const bytes = new TextEncoder().encode(JSON.stringify(result));
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map(n => n.toString(16).padStart(2, '0')).join('');
            results.push({ hash, ids: sequence, recovered });
            await reader.close(); store.close();
        }
        return results;
    });
    assert.deepEqual(actual, expected);
    console.log('Record conversation IndexedDB: header/history/summary output hashes, generated IDs and coverage flags match legacy with multi-MiB scalars forbidden from materialization');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

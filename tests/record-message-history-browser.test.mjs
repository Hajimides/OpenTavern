import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { normalizeLegacyMessageHistory } from './helpers/legacy-message-history.mjs';
import { normalizeLegacyConversationHeader } from './helpers/legacy-conversation-header.mjs';
import { normalizeLegacyRecordSummaries } from './helpers/legacy-record-summaries.mjs';
const names = ['record-generation-store.mjs', 'json-record-reader.mjs', 'json-record-tree.mjs', 'full-backup-stream.mjs', 'record-value.mjs', 'record-message-history.mjs', 'record-conversation-header.mjs', 'record-summary.mjs', 'record-conversation-prepare.mjs'];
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
    messages: [{ role: 'user', content: body, attachments: [{ type: 'file', text: body, constructor: 'remove before fingerprint', mvuSnapshot: { private: true } }] }],
    _pendingResponseRegeneration: { insertIndex: 1, messages: [{ role: 'assistant', speaker: 'B', content: body }] },
    summaries: [{ id: '__proto__', text: body, coveredStart: 0, coveredEnd: 1 },
        { id: 'stale', text: 'stale', status: 'valid', summaryVersion: 2, sourceMessages: [{ id: 'missing', revision: 'invalid' }] }] }];
fixtures.forEach((value, index) => { value.id = 'test-' + index; });
const expected = fixtures.map(value => {
    const header = normalizeLegacyConversationHeader(value, { sanitize: true });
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
        const { createRecordConversationPreparation } = await import('/record-conversation-prepare.mjs');
        const results = [];
        for (let fixture = 0; fixture < 3; fixture++) {
            const store = await open({ databaseName: 'record-history-' + fixture });
            const response = await fetch('/fixture-' + fixture), stream = response.body.getReader();
            async function* source() { try { for (;;) { const next = await stream.read(); if (next.done) return; yield next.value; } } finally { stream.releaseLock(); } }
            const input = await stage(store, source(), { expectedHead: null }), inputReader = await input.stage.openReader();
            const root = await treeFor(inputReader).root();
            if (fixture === 0) {
                const controller = new AbortController(); controller.abort();
                const cancelled = createRecordConversationPreparation(store, { expectedHead: null });
                let abortName;
                try { await cancelled.prepareConversation({ id: 'cancelled', reader: inputReader, ref: root, signal: controller.signal }); }
                catch (error) { abortName = error.name; }
                if (abortName !== 'AbortError') throw Error('Preparation swallowed cancellation');
                await cancelled.close();
                // Failed writes are errors, not skipped conversations. A failed
                // cleanup remains owned so close() can retry it safely.
                let discards = 0;
                const broken = createRecordConversationPreparation({ async createStaging(options) {
                    const staging = await store.createStaging(options);
                    return { ...staging, async putRecord() { throw Error('injected record write failure'); },
                        async discard() { if (++discards === 1) throw Error('injected cleanup failure'); return staging.discard(); } };
                } }, { expectedHead: null });
                let failure;
                try { await broken.prepareConversation({ id: 'broken', reader: inputReader, ref: root }); } catch (error) { failure = error; }
                if (failure?.message !== 'injected record write failure' || failure.cleanupError?.message !== 'injected cleanup failure') throw Error('Preparation hid storage failure');
                await broken.close();
                if (discards !== 2 || await store.readHead() !== null) throw Error('Failed preparation cleanup changed head');
                for (const invalid of [{ id: 'invalid', messages: [], participants: [{ name: 7 }] },
                    { id: 'invalid', messages: [{ role: 'user', content: { toString: false } }] }]) {
                    const badInput = await stage(store, [new TextEncoder().encode(JSON.stringify(invalid))], { expectedHead: null });
                    const badReader = await badInput.stage.openReader(), badPreparation = createRecordConversationPreparation(store, { expectedHead: null });
                    const skipped = await badPreparation.prepareConversation({ id: 'invalid', reader: badReader, ref: await treeFor(badReader).root() });
                    if (skipped !== false) throw Error('Malformed conversation was not skipped');
                    await badPreparation.close(); await badReader.close(); await badInput.stage.discard();
                }
            }
            const output = await store.createStaging({ expectedHead: null }), writer = writerFor(output);
            const native = RecordValue.prototype.native;
            let guardedLargeFields = 0, sequence = 0, recovered = false;
            const preparation = createRecordConversationPreparation(store, { expectedHead: null, makeId: () => 'new-' + ++sequence, now: () => 123456 });
            RecordValue.prototype.native = async function() {
                if (this.ref && this.kind === 'scalar' && (await this.reader.recordInfo(this.ref.node)).bytes > 64 * 1024) {
                    throw Error('Normalization reconstructed a large scalar');
                }
                if (this.parts) throw Error('Normalization reconstructed a generated large string');
                return native.call(this);
            };
            try {
                const prepared = await preparation.prepareConversation({ id: 'test-' + fixture, reader: inputReader, ref: root });
                recovered = prepared.summaryCoverageRecovered;
                if (await store.readHead() !== null) throw Error('Preparation published a head');
                await writer.finish(await writer.copy(prepared.reader, prepared.ref)); guardedLargeFields++;
                await preparation.close();
                await preparation.close(); // Cleanup is idempotent.
                let rejected = false;
                try { await preparation.prepareConversation({ id: 'test', reader: inputReader, ref: root }); } catch (_) { rejected = true; }
                if (!rejected) throw Error('Closed preparation accepted more work');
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

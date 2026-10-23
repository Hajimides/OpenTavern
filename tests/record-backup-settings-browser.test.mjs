import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { legacyMergeRecordSettings } from './helpers/legacy-record-settings.mjs';
const names = ['record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-value',
    'record-message-history', 'record-conversation-header', 'record-summary', 'record-conversation-prepare', 'record-backup-settings', 'record-backup-merge'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const body = '备'.repeat(1024 * 1024) + '😀';
const local = { conversations: { local: { id: 'local', messages: [{ id: 'local-u', role: 'user', content: 'keep' }] } },
    conversationOrder: ['local'], activeConvId: 'local', characters: {}, worldBooks: { keep: { name: 'local' }, gone: null }, worldBookOrder: ['keep'],
    settings: { apiKey: 'synthetic-local-key', saveApiKey: false, backupIncludeApiKeys: false, sillyTavernPresetLibrary: { local: true },
        regexScripts: [{ id: 'same', findRegex: 'local' }], regexScriptsEnabled: false, globalWorldBookIds: ['keep', 'gone'] } };
const incoming = { type: 'opentavern-full-export', conversations: [{ id: 'added', messages: [{ role: 'user', content: body }],
    summaries: [{ text: 'summary', coveredStart: 0, coveredEnd: 0 }] }], worldBooks: { keep: { name: 'remote' }, new: { name: 'new' } }, worldBookOrder: ['new', 'keep'],
    settings: { apiKey: 'synthetic-backup-key', saveApiKey: true, backupIncludeApiKeys: true, sillyTavernPresetLibrary: { remote: body },
        regexScripts: [{ id: 'same', findRegex: 'remote' }, { findRegex: body }, { findRegex: body }], regexScriptsEnabled: true,
        globalWorldBookIds: ['new', 'keep', 'gone', '__proto__'], userName: 'restored' } };
const expected = [false, true].map(accept => createHash('sha256').update(JSON.stringify(legacyMergeRecordSettings(local.settings, incoming.settings,
    { apiKeys: accept, globalRegex: accept, worldBookIds: ['keep', 'new'] }))).digest('hex'));
const server = http.createServer((req, res) => {
    if (req.url === '/local' || req.url === '/incoming') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(req.url === '/local' ? local : incoming)); return; }
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Record backup settings integration</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const actual = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { stageJsonRecordTree, createJsonRecordTreeReader } = await import('/json-record-tree.mjs');
        const { RecordValue } = await import('/record-value.mjs');
        const { createRecordConversationPreparation } = await import('/record-conversation-prepare.mjs');
        const { compareRecordBackupRegex, createRecordBackupSettingsResolver } = await import('/record-backup-settings.mjs');
        const { planRecordBackupRestore, stageRecordBackupMerge } = await import('/record-backup-merge.mjs');
        async function load(store, url, expectedHead) {
            const reader = (await fetch(url)).body.getReader();
            async function* source() { try { for (;;) { const next = await reader.read(); if (next.done) return; yield next.value; } } finally { reader.releaseLock(); } }
            return stageJsonRecordTree(store, source(), { expectedHead });
        }
        const results = [];
        for (const accept of [false, true]) {
            const store = await openRecordGenerationStore({ databaseName: 'record-settings-' + accept });
            const base = await load(store, '/local', null), head = await base.stage.publish(), localReader = await store.openReader();
            const input = await load(store, '/incoming', head), incomingReader = await input.stage.openReader();
            let ids = 0;
            const preparation = createRecordConversationPreparation(store, { expectedHead: head, makeId: () => 'new-' + ++ids, now: () => 123456 });
            const native = RecordValue.prototype.native;
            RecordValue.prototype.native = async function() {
                if (this.ref && this.kind === 'scalar' && (await this.reader.recordInfo(this.ref.node)).bytes > 64 * 1024) throw Error('Large settings/message field materialized');
                if (this.parts) throw Error('Generated body materialized');
                return native.call(this);
            };
            let merged;
            try {
                const plan = await planRecordBackupRestore({ incomingReader, localReader, prepareConversation: preparation.prepareConversation, compareRegex: compareRecordBackupRegex });
                if (plan.globalRegexNew !== 1 || !plan.hasApiKeys || !plan.hasPresetLibrary || plan.globalRegexWasOn) throw Error('Confirmation metadata mismatch');
                merged = await stageRecordBackupMerge(store, plan, { settings: true,
                    resolveSettings: createRecordBackupSettingsResolver({ apiKeys: accept, globalRegex: accept }) });
                if ((await store.readHead()).generationId !== head.generationId) throw Error('Merge prematurely published');
                await preparation.close();
            } finally { RecordValue.prototype.native = native; }
            await merged.stage.publish(); await incomingReader.close(); await input.stage.discard();
            await localReader.close(); await store.collectGeneration(head.generationId);
            const reader = await store.openReader(), tree = createJsonRecordTreeReader(reader), root = await tree.root();
            const settings = await tree.materialize(await tree.get(root, 'settings'), { maxBytes: 32 * 1024 * 1024 });
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(settings))))).map(n => n.toString(16).padStart(2, '0')).join('');
            const order = await tree.materialize(await tree.get(root, 'conversationOrder'));
            const active = await tree.materialize(await tree.get(root, 'activeConvId'));
            const conversations = await tree.get(root, 'conversations'), added = await tree.get(conversations, 'added');
            const summaries = await tree.materialize(await tree.get(added, 'summaries'));
            const messages = await tree.get(added, 'messages'), user = await tree.get(messages, 0);
            const content = await tree.materialize(await tree.get(user, 'content'));
            results.push({ hash, order, active, summary: summaries[0].status, bodyLength: content.length, scripts: settings.regexScripts.length });
            await reader.close(); store.close();
        }
        return results;
    });
    assert.deepEqual(actual, expected.map(hash => ({ hash, order: ['added', 'local'], active: 'local', summary: 'valid', bodyLength: body.length, scripts: 2 })));
    console.log('Record settings IndexedDB: real preparation + planning + local-first merge, both consent choices, private cleanup and multi-MiB settings guards passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-generation-store.mjs', 'json-record-reader.mjs', 'json-record-tree.mjs', 'full-backup-stream.mjs', 'record-backup-merge.mjs'];
const sources = new Map(names.map(name => ['/' + name, fs.readFileSync(new URL('../src/' + name, import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Record restore policy</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/record-generation-store.mjs');
        const { stageJsonRecordTree: stage, createJsonRecordTreeReader: treeFor } = await import('/json-record-tree.mjs');
        const { planRecordBackupRestore: planRestore, stageRecordBackupMerge: merge } = await import('/record-backup-merge.mjs');
        const store = await open({ databaseName: 'record-restore-policy' });
        const check = (v, m) => { if (!v) throw Error(m); };
        async function rejects(fn, code) { try { await fn(); } catch (e) { check(e.code === code, `wanted ${code}, got ${e.code}: ${e.message}`); return; } throw Error('missing rejection'); }
        const enc = new TextEncoder();
        async function* json(value) { const bytes = enc.encode(JSON.stringify(value)); for (let n = 0; n < bytes.length; n += 240 * 1024) yield bytes.subarray(n, n + 240 * 1024); }
        const body = '备'.repeat(1024 * 1024);
        const conversation = (id, text) => ({ id, messages: [{ id: id + '-u', role: 'user', content: text,
            userVersions: [{ id: id + '-uv', content: text }], activeUserVersion: 0 }], schemaVersion: 2 });
        const localData = { conversations: { same: conversation('same', 'local wins'), 'local-only': conversation('local-only', 'local history') },
            conversationOrder: ['local-only', 'same'], activeConvId: 'local-only',
            settings: { lang: 'zh-CN', apiKey: 'local-key', saveApiKey: true, backupIncludeApiKeys: false,
                sillyTavernPresetLibrary: { items: [{ id: 'local-preset' }] }, regexScriptsEnabled: false },
            characters: { shared: { name: 'local shared' }, 'local-card': { name: 'local only' } },
            charactersMigrated: true, worldBooks: { 'world-same': { name: 'local book' } }, worldBookOrder: ['world-same'] };
        const localStage = await stage(store, json(localData), { expectedHead: null }); const head = await localStage.stage.publish();
        const localReader = await store.openReader();
        const incomingData = { type: 'opentavern-full-export', version: 4,
            conversations: [conversation('same', 'incoming collision'), conversation('new', body), conversation('new', 'duplicate'),
                null, { id: 'bad', messages: {} }, conversation('skip-normalization', 'bad schema'), conversation('unsafe/id', 'rekey me')],
            conversationOrder: ['ignored-for-array'], charactersMigrated: true,
            characters: { shared: { name: 'incoming shared' }, added: { name: 'added card' }, malformed: false },
            worldBooks: { 'world-same': { name: 'incoming collision' }, 'world-new': { name: 'new book' }, 'bad/id': {} },
            worldBookOrder: ['missing', 'world-new', 'world-new', 'world-same'],
            settings: { lang: 'en', apiKey: 'incoming-key', sillyTavernPresetLibrary: { items: [] }, regexScripts: [{ id: 'new-regex' }] } };
        const incoming = await stage(store, json(incomingData), { expectedHead: head }); const incomingReader = await incoming.stage.openReader();
        await rejects(() => planRestore({ incomingReader, localReader }), 'RECORD_POLICY_REQUIRED');
        const preparedIds = [];
        // Explicit normalization-gate test double. Full application history
        // normalization is a separate required adapter, not claimed by this test.
        const prepareConversation = async ({ id, reader, ref }) => {
            preparedIds.push(id); return id === 'skip-normalization' ? false : { reader, ref };
        };
        await rejects(() => planRestore({ incomingReader, localReader, prepareConversation, makeId: () => 'generated-id' }), 'RECORD_POLICY_REQUIRED');
        preparedIds.length = 0;
        const tree = treeFor(incomingReader), root = await tree.root();
        const convs = await tree.get(root, 'conversations'), newConv = await tree.get(convs, 1);
        const messages = await tree.get(newConv, 'messages'), message = await tree.get(messages, 0), content = await tree.get(message, 'content');
        const raw = await new Promise(resolve => { const req = indexedDB.open('record-restore-policy'); req.onsuccess = () => resolve(req.result); });
        const contentEntry = await new Promise(resolve => { const req = raw.transaction('entries').objectStore('entries').get([incomingReader.generationId, content.node]); req.onsuccess = () => resolve(req.result); });
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && key[0] === contentEntry.payloadId) throw Error('merge loaded a large body');
            return get.call(this, key);
        };
        let plan, merged;
        try {
            plan = await planRestore({ incomingReader, localReader, prepareConversation, compareRegex: () => 1, makeId: () => 'generated-id' });
            check(JSON.stringify(preparedIds) === '["new","skip-normalization","generated-id"]', 'collisions reached normalization');
            check(plan.existingConversations === 2 && plan.invalidConversations === 3, 'conversation accounting wrong');
            check(plan.conversations.map(x => x.id).join(',') === 'new,generated-id', 'new conversation order wrong');
            check(plan.existingCharacters === 1 && plan.characters.length === 1 && plan.existingWorldBooks === 1 && plan.worldBooks.length === 1, 'library merge policy wrong');
            check(plan.worldBookOrder.join(',') === 'world-new', 'book order wrong');
            check(plan.hasApiKeys && plan.hasPresetLibrary && plan.globalRegexNew === 1 && !plan.globalRegexWasOn, 'confirmation metadata wrong');
            await rejects(() => merge(store, plan, { settings: true }), 'RECORD_POLICY_REQUIRED');
            merged = await merge(store, plan, { settings: false, now: 1234 });
        } finally { IDBObjectStore.prototype.get = get; }
        check((await store.readHead()).commitId === head.commitId, 'merge published before final acceptance');
        const stagedReader = await merged.stage.openReader(), mergedTree = treeFor(stagedReader);
        const restored = await mergedTree.materialize(await mergedTree.root(), { maxBytes: 16 * 1024 * 1024 });
        check(JSON.stringify(restored.settings) === JSON.stringify(localData.settings), 'declined settings changed local configuration');
        check(restored.conversations.same.messages[0].content === 'local wins', 'local collision overwritten');
        check(restored.conversations.new.messages[0].content === body, 'new large body lost');
        check(restored.conversations.new.messages[0].userVersions[0].content === body, 'new version lost');
        check(restored.conversations['generated-id'].id === 'generated-id', 'unsafe id not rewritten');
        check(restored.conversationOrder.join(',') === 'new,generated-id,local-only,same', 'merge order differs');
        check(restored.activeConvId === 'local-only' && restored.lastSaved === 1234, 'active chat or timestamp wrong');
        check(restored.characters.shared.name === 'local shared' && restored.worldBooks['world-same'].name === 'local book', 'local libraries overwritten');
        await stagedReader.close();
        // Settings resolver errors must abort the complete projected generation.
        await rejects(() => merge(store, plan, { settings: true, resolveSettings() { throw Object.assign(Error('policy failed'), { code: 'POLICY_TEST' }); } }), 'POLICY_TEST');
        check((await store.readHead()).commitId === head.commitId, 'failed settings resolver changed head');
        // A competing publication makes both plan reuse and existing-stage commit fail.
        const winner = await stage(store, json(localData), { expectedHead: head }); await winner.stage.publish();
        await rejects(() => merged.stage.publish(), 'STORAGE_CONFLICT');
        await rejects(() => merge(store, plan), 'STORAGE_CONFLICT'); await merged.stage.discard();
        await incomingReader.close(); await incoming.stage.discard(); await localReader.close(); await store.collectGeneration(head.generationId);

        const current = await store.readHead(), currentReader = await store.openReader();
        const settingsOnly = await stage(store, json({ type: 'opentavern-full-export', settings: { lang: 'en' } }), { expectedHead: current });
        const settingsOnlyReader = await settingsOnly.stage.openReader();
        const settingsOnlyPlan = await planRestore({ incomingReader: settingsOnlyReader, localReader: currentReader, prepareConversation });
        check(settingsOnlyPlan.hasContent && !settingsOnlyPlan.changesData && !settingsOnlyPlan.hasApiKeys, 'settings-only backup rejected');
        const abort = new AbortController(); abort.abort();
        let abortError;
        try { await planRestore({ incomingReader: settingsOnlyReader, localReader: currentReader, prepareConversation, signal: abort.signal }); }
        catch (e) { abortError = e; }
        check(abortError?.name === 'AbortError', 'cancelled plan did work');
        await settingsOnlyReader.close(); await settingsOnly.stage.discard(); await currentReader.close();
        const wrongType = await stage(store, json({ type: 'opentavern-export', conversations: [] }), { expectedHead: current });
        const wrongReader = await wrongType.stage.openReader();
        await rejects(() => planRestore({ incomingReader: wrongReader, prepareConversation }), 'BACKUP_NOT_FULL');
        await wrongReader.close(); await wrongType.stage.discard();

        const winnerHead = await store.readHead(), winnerReader = await store.openReader();
        const legacyData = { conversations: { b: { messages: [], character: { name: 'Old Card', description: 'legacy' } },
            a: { messages: [] } }, conversationOrder: ['a', 'a', 'b', 'missing'], settings: {}, worldBooks: {} };
        const legacy = await stage(store, json(legacyData), { expectedHead: winnerHead }), legacyReader = await legacy.stage.openReader();
        const legacyPlan = await planRestore({ incomingReader: legacyReader, localReader: winnerReader,
            prepareConversation: ({ reader, ref }) => ({ reader, ref }) });
        check(legacyPlan.conversations.map(x => x.id).join(',') === 'a,b', 'snapshot order/fallback id changed');
        check(legacyPlan.characters.map(x => x.key).join(',') === 'old card', 'legacy card recovery lost');
        const legacyMerge = await merge(store, legacyPlan, { settings: true, resolveSettings: async ({ writer, plan }) => {
            // Explicit chosen fields; existing secrets and presets are retained.
            const previous = await plan.local.field('settings'), fields = [];
            for await (const { key, child } of plan.local.tree.properties(previous)) fields.push({ key, child: await writer.copy(plan.local.reader, child) });
            return writer.object(fields);
        } });
        await legacyMerge.stage.publish();
        await legacyReader.close(); await legacy.stage.discard(); await winnerReader.close(); await store.collectGeneration(winnerHead.generationId);
        const finalReader = await store.openReader(), finalTree = treeFor(finalReader);
        const final = await finalTree.materialize(await finalTree.root());
        check(final.conversations.a.id === 'a' && final.conversations.b.id === 'b', 'map fallback ids not persisted');
        check(final.characters['old card'].description === 'legacy' && final.settings.apiKey === 'local-key', 'legacy card or resolver policy lost');
        await finalReader.close(); raw.close(); store.close();
        return { added: plan.conversations.length, invalid: plan.invalidConversations, legacyOrder: final.conversationOrder };
    });
    assert.equal(result.added, 2); assert.equal(result.invalid, 3);
    console.log('Record backup merge: local priority, ordering, malformed entries, normalization/settings gates, legacy maps and publication conflicts passed', result);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

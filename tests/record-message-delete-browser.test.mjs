import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(html.slice(start + 10));
    return html.slice(start, start + 10 + end.index);
}
const functions = ['rebuildMvuSnapshots', 'deleteMessage', 'getLinkedSecondStageIndexes', 'removeLinkedSecondStageMessages', 'markStaleSummaries', 'getValidSummaryCoverage', 'ensureMessageIdentity', 'ensureConversationFavorites', 'pruneConversationFavorites', 'isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState',
    'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex', 'calculateMvuSnapshotAt',
    'invalidateMvuRuntime', 'initializeMvuConversation', 'ensureMvuConversation', 'enqueueRecordMvuInitialization',
    'collectMvuWorldBookEntries', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter',
    'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds',
    'getEffectiveWorldBookIds', 'getGroupMembers', 'isGroupChat', 'getCharacterTavernHelperScriptRecords',
    'getCharacterTavernHelperVariables', 'seedConversationTavernHelperVariables', 'isHostProtocolTavernHelperScript',
    'tavernHelperScriptHasRemoteImport', 'tavernHelperScriptDedupeKey'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' +
    html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL ='));
const promptBundle = html.match(/<script id="ot-phase2-core">([\s\S]*?)<\/script>/)[1];
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + promptBundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var state;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); return error; }
        const canonical = value => JSON.stringify(value, (key, item) => item && !Array.isArray(item) && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-delete', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        const revision = message => OpenTavernPromptPhase2.summaryMessageRevision(message);
        function summary(conv, indices, extra = {}) { return { id: 's-' + indices.join('-'), status: 'valid', text: 'summary', summaryVersion: 2,
            sourceMessages: indices.map(i => ({ id: conv.messages[i].id, revision: revision(conv.messages[i]) })), ...extra }; }
        function fixture() { const conv = { id: 'chat', updated: 123, _wiCache: { stale: true }, _lastRenderedVisibleCount: 6, _wiTimedEffects: { untouched: true },
            mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 99 } } },
            favoriteMessageIds: ['u', 'a', 'a-second', 'b', 'old', 'b', 'system'],
            messages: [{ id: 'u', role: 'user', content: 'question' }, { id: 'a', role: 'assistant', stage: 'main', content: delta(2) },
                { id: 'a-second', role: 'assistant', stage: 'second', parentId: 'a', content: delta(3) },
                { id: 'system', role: 'system', content: 'hidden' }, { id: 'u2', role: 'user', content: 'next' },
                { id: 'b', role: 'assistant', stage: 'main', content: delta(4) }] };
            conv.summaries = [summary(conv, [0, 1]), summary(conv, [4, 5]), summary(conv, [0], { sourceMessages: [{ id: 'u', revision: 'stale' }] })]; return conv; }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function saved() { const lease = await app.acquireRead(); try { return (await lease.snapshot.readFields(lease.snapshot.root, ['conversations'], { maxBytes: 8 * 1024 * 1024 })).data.conversations.chat; } finally { await lease.release(); } }
        const options = (index, extra) => ({ conversationKey: 'chat', messageIndex: index, confirmed: true, now: 12345,
            normalizeData: normalizeMvuData, applyContent: applyMvuContent, expectedRevision: app.status().revision, ...extra });
        const cases = [];
        function add(name, index, edit = () => {}) { const conv = fixture(); edit(conv); cases.push({ name, index, conv }); }
        add('user-plus-two-replies', 0); add('main-and-linked', 1); add('only-second-stage', 2); add('last', 5);
        add('user-stops-before-system', 0, c => c.messages.splice(1, 0, { id: 'stop', role: 'system', content: 'stop' }));
        add('user-keeps-third-assistant', 0, c => c.messages.splice(3, 0, { id: 'third', role: 'assistant', content: delta(8) }));
        add('remote-linked-child', 1, c => c.messages.push({ id: 'remote', role: 'assistant', stage: 'second', parentId: 'a', content: delta(10) }));
        add('linked-child-before-main', 2, c => c.messages.unshift({ id: 'earlier', role: 'assistant', stage: 'second', parentId: 'a', content: delta(10) }));
        add('only-message', 0, c => { c.messages = [{ id: 'last', role: 'user', content: 'only' }]; c.summaries = []; });
        add('no-mvu', 1, c => delete c.mvu);
        add('false-mvu', 1, c => c.mvu = false);
        add('later-manual', 1, c => c.messages[4].mvuManualData = { stat_data: { score: 50 } });
        add('selected-swipe', 1, c => Object.assign(c.messages[5], { swipes: [delta(8), delta(9)], swipe_id: 1, mvuManualData: { stat_data: { score: 80 } }, mvuManualSwipeId: 0 }));
        add('favorite-normalization', 1, c => { c.favoriteMessageIds = [0, 'u2', 'u2', 12, '12', 'legacy', 'system']; c.messages[4].messageId = 'legacy'; c.messages[5].id = 12; });
        add('missing-favorites', 1, c => delete c.favoriteMessageIds);
        add('summary-empty-and-legacy', 1, c => c.summaries.push(summary(c, [4], { text: '  ' }), summary(c, [4], { summaryVersion: 1 }), summary(c, [4], { status: 'unverified' })));
        add('summary-noncontiguous', 2, c => c.summaries.push(summary(c, [0, 5])));
        add('summary-image-gap', 0, c => { c.messages.splice(5, 0, { id: 'image', role: 'system', attachments: [{ type: 'image', url: 'https://example.invalid/image' }] }); c.summaries = [summary(c, [4, 6])]; });
        add('summary-content-parts', 1, c => { c.messages[4].content = [{ type: 'text', text: 'hello😀' }, 'world']; c.summaries = [summary(c, [4, 5])]; });
        add('summary-duplicate-id', 2, c => { c.messages[4].id = 'u'; c.summaries = [summary(c, [4])]; });
        let legacyConv, events = [];
        window.getActiveConv = () => legacyConv; window.backupMutationBlocked = () => false;
        window.persistState = window.renderMessagesOnly = window.renderConversationListOnly = window.updateFavoritesManagerButton = () => {};
        window.emitTavernEvent = (name, detail) => events.push({ name, detail }); window.frontendEventNames = { MESSAGE_DELETED: 'MESSAGE_DELETED' };
        for (const { name, index, conv } of cases) {
            legacyConv = structuredClone(conv); events = []; deleteMessage(index); legacyConv.updated = 12345;
            const expected = structuredClone(legacyConv), expectedEvents = structuredClone(events); events = [];
            await install(conv); const before = app.status().revision;
            const confirmation = await rejects(() => app.enqueueMessageDelete(options(index, { confirmed: false })), 'RECORD_CONFIRM_REQUIRED');
            check(confirmation.removedMessages === conv.messages.length - expected.messages.length && app.status().revision.revision === before.revision, 'Incorrect confirmation: ' + name);
            const change = await app.enqueueMessageDelete(options(index)); check(!events.length, 'Precommit delete event'); await app.flush();
            const actual = await saved();
            check(canonical(actual) === canonical(expected), 'Deletion mismatch: ' + name + '\n' + canonical(actual) + '\n' + canonical(expected));
            const { originalIndex, ...detail } = change.effects.messageDeleted;
            emitTavernEvent('MESSAGE_DELETED', detail); check(canonical(events) === canonical(expectedEvents), 'Deleted event mismatch: ' + name);
        }
        // Coverage selection is also reusable by prompt/history consumers.
        const coverageConv = fixture(); coverageConv.summaries.push(summary(coverageConv, [0]), summary(coverageConv, [4]));
        await install(coverageConv); const coverageView = await app.acquireConversationView();
        const coverage = await coverageView.readSummaryCoverage('chat');
        const expectedCoverage = OpenTavernPromptPhase2.validSummaryCoverage(coverageConv);
        check(canonical(coverage.selected.map(row => row.index)) === canonical(expectedCoverage.summaries.map(row => coverageConv.summaries.indexOf(row.summary))), 'Overlap selection differs');
        await coverageView.release();
        const initial = app.status().revision;
        for (const limits of [{ maxScan: 1 }, { maxMetadataBytes: 1 }, { summaries: { maxSourceBytes: 1 } }, { summaries: { maxSourceNodes: 1 } }, { replay: { maxScan: 1 } }]) {
            await rejects(() => app.enqueueMessageDelete(options(1, limits)), 'RECORD_READ_BUDGET');
            check(app.status().revision.revision === initial.revision, 'Budget failure admitted deletion');
        }
        const abort = new AbortController(); abort.abort(); await rejects(() => app.enqueueMessageDelete(options(1, { signal: abort.signal })), 'AbortError');
        const stale = options(1); app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision }); await app.flush();
        await rejects(() => app.enqueueMessageDelete(stale), 'RECORD_STALE_VIEW');
        await install(fixture()); const pin = await app.acquireRead();
        const db = await idb(indexedDB.open('record-delete')), head = await idb(db.transaction('control').objectStore('control').get('active'));
        const change = await app.enqueueMessageDelete(options(1)), addChunk = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return addChunk.apply(this, args); };
        try { await rejects(() => app.flush(), 'QuotaExceededError'); } finally { IDBObjectStore.prototype.add = addChunk; }
        check(canonical(head) === canonical(await idb(db.transaction('control').objectStore('control').get('active'))) && app.status().pendingBatches === 1, 'Partial deletion published');
        await app.flush(); check((await saved()).messages.length === 4, 'Deletion retry repeated or lost removal');
        check((await pin.snapshot.readFields(pin.snapshot.root, ['conversations'], { maxBytes: 65536 })).data.conversations.chat.messages.length === 6, 'Pinned snapshot changed'); await pin.release(); db.close();
        // The removed message and response-version payloads are not read.
        const large = fixture(); large.messages[1].content = 'deleted'.repeat(100000); large.messages[2].attachments = [{ dataUrl: 'deleted-image'.repeat(60000) }];
        large.messages[5].responseVersions = [{ message: { content: 'version'.repeat(100000) } }];
        await install(large);
        const guardDb = await idb(indexedDB.open('record-delete'));
        const payloads = await idb(guardDb.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(guardDb.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) { largeReads++; throw Error('Deleted or unused history payload read'); } return get.call(this, key); };
        try { await app.enqueueMessageDelete(options(1)); await app.flush(); } finally { IDBObjectStore.prototype.get = get; guardDb.close(); }
        check(largeReads === 0 && (await saved()).mvu.current.stat_data.score === 5, 'Deletion loaded removed data or replay failed');
        // Hash long surviving source text in windows, including Unicode escapes.
        const streamed = fixture(); delete streamed.mvu;
        streamed.messages[4].content = 'quote"\\😀\ud800\n'.repeat(70000); streamed.messages[4].attachments = [{ type: 'note', text: 'large'.repeat(140000) }];
        streamed.summaries = [summary(streamed, [4, 5])]; await install(streamed);
        await app.enqueueMessageDelete(options(1, { maxMetadataBytes: 8192 })); await app.flush();
        check((await saved()).summaries[0].status === 'valid', 'Streaming revision differs from legacy JSON hash');
        await app.close();
        const reopen = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-delete' }); const finalLease = await reopen.acquireRead();
        check((await finalLease.snapshot.readFields(finalLease.snapshot.root, ['conversations'], { maxBytes: 8 * 1024 * 1024 })).data.conversations.chat.messages.length === 4, 'Reopen lost deletion');
        await finalLease.release(); await reopen.close();
        return { cases: cases.length, confirmation: true, atomicRetry: true, pinnedSnapshot: true, largeReads, streamedSummaryHash: true, removedIndices: change.effects.removedIndices };
    });
    console.log('record message deletion:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

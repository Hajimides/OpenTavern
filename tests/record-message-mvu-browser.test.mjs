import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
import { legacyMessageHistorySource } from './helpers/legacy-message-history.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(html.slice(start + 10));
    return html.slice(start, start + 10 + end.index);
}
const functions = ['createRecordMessageMutationLifecycle', 'rebuildMvuSnapshots', 'isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState',
    'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex', 'calculateMvuSnapshotAt',
    'createRecordMvuInitializationLifecycle', 'invalidateMvuRuntime', 'initializeMvuConversation', 'ensureMvuConversation', 'enqueueRecordMvuInitialization',
    'collectMvuWorldBookEntries', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter',
    'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds',
    'getEffectiveWorldBookIds', 'getGroupMembers', 'isGroupChat', 'getCharacterTavernHelperScriptRecords',
    'getCharacterTavernHelperVariables', 'seedConversationTavernHelperVariables', 'isHostProtocolTavernHelperScript',
    'tavernHelperScriptHasRemoteImport', 'tavernHelperScriptDedupeKey'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' +
    html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL ='));
const legacy = legacyMessageHistorySource(['syncActiveResponseVersion', 'selectOrCreateUserVersion', 'linkActiveRepliesToUserVersion', 'getLinkedSecondStageIndexes', 'removeLinkedSecondStageMessages', 'restoreResponseUserVersion', 'switchResponseVersion', 'invalidateSummariesForMessage', 'markStaleSummaries', 'invalidateConversationAfterUserEdit']);
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\n' + legacy + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var state = { isGenerating: false };</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-message-mvu', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        function fixture() {
            const conv = { id: 'chat', updated: 1, mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 11 } } }, messages: [
                { id: 'u', role: 'user', content: 'question' }, { id: 'a', role: 'assistant', stage: 'main', content: delta(2) },
                { id: 's', role: 'assistant', stage: 'second', parentId: 'a', content: delta(3) },
                { id: 'later', role: 'user', content: 'later' }, { id: 'end', role: 'assistant', stage: 'main', content: delta(5) }
            ] };
            for (const msg of conv.messages) { if (msg.role === 'user') ensureUserVersions(conv, msg); else ensureResponseVersions(conv, msg); }
            conv.messages[1].responseVersions.push({ id: 'alt', createdAt: 1, message: { role: 'assistant', stage: 'main', content: delta(7) },
                linkedMessages: [{ id: 'alt-child', role: 'assistant', stage: 'second', content: delta(11) }] });
            return conv;
        }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: conv }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function saved() { const lease = await app.acquireRead(); try {
            const conv = await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat');
            return await lease.snapshot.read(conv, { maxBytes: 2 * 1024 * 1024 });
        } finally { await lease.release(); } }
        const lifecycle = createRecordMessageMutationLifecycle(app);
        window.emitTavernEvent = () => true;
        window.backupMutationBlocked = () => false;
        window.persistState = window.renderMessagesOnly = window.renderConversationListOnly = () => {};
        window.getValidSummaryCoverage = () => ({ summaries: [], coveredIds: new Set() });
        window.openReplyHistory = index => { const conv = getActiveConv(); syncActiveResponseVersion(conv, conv.messages[index]); };
        let sequence = 0; window.makeId = () => 'generated-' + ++sequence;
        let compared = 0;
        for (const scenario of ['edit-main', 'edit-second', 'edit-user', 'manual', 'swipe', 'switch-main', 'switch-manual', 'switch-swipe', 'regenerate']) {
            const conv = fixture(), isSwitch = scenario.startsWith('switch');
            if (scenario.includes('manual')) conv.messages[4].mvuManualData = { stat_data: { score: 50 } };
            if (scenario.includes('swipe')) Object.assign(conv.messages[1], { swipes: [delta(13), delta(17)], swipe_id: 1 });
            await install(conv); const expected = structuredClone(conv);
            let index = scenario === 'edit-second' ? 2 : scenario === 'edit-user' || scenario === 'regenerate' ? 0 : 1;
            if (isSwitch) {
                window.getActiveConv = () => expected;
                switchResponseVersion(index, 1);
            } else {
                const msg = expected.messages[index];
                if (msg.role === 'user') selectOrCreateUserVersion(expected, msg, 'changed question'); else msg.content = delta(19);
                if (scenario === 'regenerate') expected.messages.splice(index + 1);
                rebuildMvuSnapshots(expected);
            }
            const request = { conversationKey: 'chat', messageIndex: index, expectedRevision: app.status().revision };
            const change = isSwitch ? await lifecycle.planSwitch({ ...request, versionIndex: 1 }) : await lifecycle.planEdit({ ...request,
                content: index === 0 ? 'changed question' : delta(19), mode: scenario === 'regenerate' ? 'regenerate' : 'save-only', confirmTruncate: true });
            check(change.effects.mvuRebuilt === true && change.effects.rebuildMvu === false, 'Mutation left deferred MVU work: ' + scenario);
            await app.flush(); const actual = await saved();
            check(JSON.stringify(actual.mvu.current) === JSON.stringify(expected.mvu.current), 'Variable mismatch: ' + scenario + ' ' + JSON.stringify(actual.mvu.current));
            compared++;
        }
        await install(fixture());
        const request = () => ({ conversationKey: 'chat', messageIndex: 1, content: delta(19), expectedRevision: app.status().revision });
        const before = app.status().revision.revision;
        for (const limits of [{ replay: { maxReadBytes: 1 } }, { replay: { maxScan: 1 } }, { preview: { maxNodes: 2 } }, { preview: { maxMetadataBytes: 1 } }]) {
            await rejects(() => createRecordMessageMutationLifecycle(app, limits).planEdit(request()), 'RECORD_READ_BUDGET');
            check(app.status().revision.revision === before && !app.status().pendingBatches, 'Failed replay admitted edit');
        }
        await rejects(() => app.enqueueMessageEdit(request()), 'TypeError');
        const cancelled = new AbortController(); cancelled.abort(); await rejects(() => lifecycle.planEdit({ ...request(), signal: cancelled.signal }), 'AbortError');
        // A committed message and its current variables share the same publication.
        const pin = await app.acquireRead(), rawRequest = indexedDB.open('record-message-mvu');
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const db = await idb(rawRequest), head = () => idb(db.transaction('control').objectStore('control').get('active'));
        const oldHead = JSON.stringify(await head());
        const accepted = await lifecycle.planEdit(request()), add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return add.apply(this, args); };
        try { await rejects(() => app.flush(), 'QuotaExceededError'); } finally { IDBObjectStore.prototype.add = add; }
        check(JSON.stringify(await head()) === oldHead && app.status().pendingBatches === 1, 'Partial variable update published');
        await app.flush(); check((await saved()).mvu.current.stat_data.score === 28, 'Save retry lost updated variables');
        const pinnedConv = await pin.snapshot.field(await pin.snapshot.field(pin.snapshot.root, 'conversations'), 'chat');
        check((await pin.snapshot.readFields(pinnedConv, ['mvu'])).data.mvu.current.stat_data.score === 11, 'Pinned variables changed'); await pin.release(); db.close();
        const large = fixture();
        large.messages[0].content = 'unused-user-body'.repeat(100000);
        large.messages[1].attachments = [{ type: 'image', dataUrl: 'unused-attachment'.repeat(100000) }];
        large.messages[1].responseVersions.push({ id: 'unused-version', message: { content: 'unused-version'.repeat(100000) }, linkedMessages: [] });
        await install(large);
        const guardDb = await idb(indexedDB.open('record-message-mvu'));
        const payloads = await idb(guardDb.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(guardDb.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) { largeReads++; throw Error('Unused large field read'); } return get.call(this, key); };
        try { await lifecycle.planEdit(request()); await app.flush(); } finally { IDBObjectStore.prototype.get = get; guardDb.close(); }
        check(largeReads === 0, 'MVU preview read unused payload');
        await install(fixture());
        // The host controller uses explicit planners for both mutation kinds.
        let writable = true, revokeDuringPlan = true;
        const controller = OpenTavernRecords.createRecordConversationController({ app, ...lifecycle,
            planEdit: request => { if (revokeDuringPlan) writable = false; return lifecycle.planEdit(request); },
            runMutation: work => work(), canMutate: () => writable, onCommitted: () => {} });
        await controller.open('chat'); await controller.beginEdit(controller.current().rows.find(row => row.index === 1)); controller.updateDraft(delta(23));
        const guardedRevision = app.status().revision.revision;
        await rejects(() => controller.saveEdit(), 'RECORD_MUTATION_BLOCKED');
        check(app.status().revision.revision === guardedRevision && controller.current().draft && !controller.current().pending, 'Planning-time guard failure admitted edit or discarded draft');
        writable = true; revokeDuringPlan = false; await controller.saveEdit();
        check((await saved()).mvu.current.stat_data.score === 32, 'Controller bypassed mutation planner');
        await controller.openVersions(controller.current().rows.find(row => row.index === 1));
        const version = controller.current().history.items.find(row => row.index === 1); await controller.switchVersion(version);
        check((await saved()).mvu.current.stat_data.score === 24, 'Controller switch bypassed mutation planner');
        await controller.close(); check(app.status().activeLeases === 0, 'Mutation leaked leases'); await app.close();
        const reopened = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-message-mvu' });
        const lease = await reopened.acquireRead(); const reopenedConv = await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat');
        check((await lease.snapshot.readFields(reopenedConv, ['mvu'])).data.mvu.current.stat_data.score === 24, 'Reopen lost variables'); await lease.release(); await reopened.close();
        return { scenarios: compared, atomicRetry: true, pinnedSnapshot: true, controllerEditAndSwitch: true, preadmissionGuard: true, reopen: true, largeReads, revision: accepted.revision.revision };
    });
    console.log('record message MVU mutations:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

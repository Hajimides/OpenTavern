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
const functions = ['emitTavernEvent', 'normalizeFrontendEventName', 'filterFrontendEventDetailForEntry', 'postFrontendMessage', 'hasFrontendCapability', 'createRecordMessageMutationLifecycle', 'rebuildMvuSnapshots', 'isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState',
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
            check(error?.code === code || error?.name === code || error?.message === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-message-event', confirmedEmpty: true, createInitialSnapshot: () => empty });
        window.makeId = () => crypto.randomUUID();
        window.frontendMountedFrames = {}; window.frontendFrameSources = {};
        const events = [], receipts = []; document.addEventListener('MESSAGE_UPDATED', event => events.push(event.detail));
        const conv = { id: 'chat', messages: [{ id: 'u', role: 'user', content: 'question' },
            { id: 'a', role: 'assistant', stage: 'main', content: 'original', custom: { retained: true }, attachments: [{ type: 'note', text: 'payload'.repeat(3000) }] }] };
        for (const msg of conv.messages) { if (msg.role === 'user') ensureUserVersions(conv, msg); else ensureResponseVersions(conv, msg); }
        app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: conv }], { expectedRevision: app.status().revision }); await app.flush();
        window.state = new Proxy({}, { get() { throw Error('Legacy state accessed'); } });
        let eventReadSignal, maxBytes = 128, failEffect = false, failRelease = false, reads = 0, acquisitions = 0;
        const facade = { ...app, async acquireCommittedRead(options) {
            acquisitions++; const lease = await app.acquireCommittedRead(options);
            return { ...lease, snapshot: { ...lease.snapshot, async read(...args) { reads++; return lease.snapshot.read(...args); } },
                async release() { if (failRelease) { failRelease = false; throw Error('release failed'); } await lease.release(); } };
        } };
        const lifecycle = createRecordMessageMutationLifecycle(facade, { getMessageEventReadOptions: () => ({ maxBytes, signal: eventReadSignal }) });
        const controller = OpenTavernRecords.createRecordConversationController({ app: facade, ...lifecycle,
            runMutation: work => work(), canMutate: () => true, onCommitted: receipt => { receipts.push(receipt); if (failEffect) throw Error('follow-up failed'); } });
        await controller.open('chat');
        async function edit(text, index = 1, mode = 'save-only') {
            await controller.beginEdit(controller.current().rows.find(row => row.index === index)); controller.updateDraft(text); return controller.saveEdit({ mode });
        }
        await rejects(() => edit('edited'), 'RECORD_READ_BUDGET');
        check(controller.current().pending.phase === 'effects-failed' && app.status().pendingBatches === 0 && !events.length, 'Event budget failure changed commit state or emitted truncated event');
        check(app.status().activeLeases === 2, 'Failed event did not retain committed snapshot');
        await rejects(() => controller.close(), 'RECORD_DRAFT_ACTIVE');
        await rejects(() => controller.retrySave(), 'RECORD_EFFECTS_PENDING');
        // A later publication cannot replace the payload of the pending receipt.
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 1, 'content'], value: 'newer publication' }], { expectedRevision: app.status().revision }); await app.flush();
        maxBytes = 128 * 1024; failEffect = true;
        await rejects(() => controller.retryEffects(), 'follow-up failed');
        check(events.length === 1 && events[0].message.content === 'edited' && events[0].message.custom.retained && events[0].message.attachments[0].text.length === 21000, 'Event did not contain exact full saved message');
        check(events[0].chatId === 'chat' && events[0].messageId === 'a' && app.status().activeLeases === 1 && acquisitions === 1, 'Event lease/retry identity incorrect');
        failEffect = false; await controller.retryEffects();
        check(events.length === 1 && !controller.current().pending && controller.current().rows.find(row => row.index === 1).body.data.content === 'newer publication', 'Follow-up retry duplicated event or failed to refresh');
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return add.apply(this, args); };
        try { await rejects(() => edit('after quota'), 'QuotaExceededError'); } finally { IDBObjectStore.prototype.add = add; }
        check(controller.current().pending.phase === 'save' && events.length === 1 && acquisitions === 1, 'Event ran before save');
        await controller.retrySave(); check(events.length === 2 && events[1].message.content === 'after quota', 'Save retry notification failed');
        failRelease = true; await rejects(() => edit('release retry'), 'release failed');
        const beforeReadRetry = reads, beforeAcquireRetry = acquisitions;
        check(events.length === 2 && app.status().activeLeases === 2, 'Released-event ordering incorrect');
        await controller.retryEffects();
        check(events.length === 3 && reads === beforeReadRetry && acquisitions === beforeAcquireRetry && app.status().activeLeases === 1, 'Release retry reread/repinned event');
        const emit = window.emitTavernEvent; window.emitTavernEvent = () => false;
        try { await rejects(() => edit('dispatch retry'), 'RECORD_EVENT_DELIVERY'); } finally { window.emitTavernEvent = emit; }
        check(events.length === 3 && app.status().activeLeases === 1, 'Failed dispatch retained lease or emitted');
        await controller.retryEffects(); check(events.length === 4 && events[3].message.content === 'dispatch retry', 'Dispatch retry lost payload');
        const beforeNoop = app.status().revision.revision;
        await edit('dispatch retry'); check(events.length === 4 && app.status().revision.revision === beforeNoop, 'No-op edit notified');
        await edit('user edited', 0); check(events.length === 5 && events[4].messageId === 'u' && events[4].message.userVersions.length === 2, 'User event omitted version data');
        await edit('regenerate', 0, 'regenerate'); check(events.length === 5, 'Regeneration incorrectly emitted MESSAGE_UPDATED');
        const cancelled = new AbortController(); cancelled.abort(); eventReadSignal = cancelled.signal;
        await rejects(() => edit('cancelled notification', 0), 'AbortError');
        check(events.length === 5 && controller.current().pending.phase === 'effects-failed' && app.status().activeLeases === 2, 'Cancelled notification lost recovery state');
        eventReadSignal = undefined; await controller.retryEffects(); check(events.length === 6, 'Cancelled notification did not recover');
        // Explicit committed reads neither flush later pending edits nor accept a
        // forged/unpublished head; the pinned API remains application-owned.
        const head = app.status().head;
        app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision });
        const committed = await app.acquireCommittedRead({ head });
        check(app.status().pendingBatches === 1 && !(await committed.snapshot.readFields(committed.snapshot.root, ['settings'])).data.settings.lang, 'Committed read flushed later edit');
        await committed.release(); await app.flush();
        await rejects(() => app.acquireCommittedRead({ head: { ...head, commitId: 'forged' } }), 'RECORD_MISSING');
        await controller.close(); check(app.status().activeLeases === 0, 'Event lifecycle leaked lease'); await app.close();
        return { exactSavedPayload: true, budgetRecovery: true, quotaRetry: true, releaseRetry: true, dispatchRetry: true, cancelledReadRecovery: true, deduplication: true,
            updatedEvents: events.length, laterPublicationIsolated: true, committedReadDoesNotFlush: true, leases: 0 };
    });
    console.log('record message update events:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

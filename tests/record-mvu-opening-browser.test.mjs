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
const functions = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState',
    'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex', 'calculateMvuSnapshotAt',
    'createRecordMvuInitializationLifecycle', 'invalidateMvuRuntime', 'initializeMvuConversation', 'ensureMvuConversation', 'enqueueRecordMvuInitialization',
    'collectMvuWorldBookEntries', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter',
    'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds',
    'getEffectiveWorldBookIds', 'getGroupMembers', 'isGroupChat', 'getCharacterTavernHelperScriptRecords',
    'getCharacterTavernHelperVariables', 'seedConversationTavernHelperVariables', 'isHostProtocolTavernHelperScript',
    'tavernHelperScriptHasRemoteImport', 'tavernHelperScriptDedupeKey'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' +
    html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL =')); 
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var state;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        async function until(test) { const deadline = performance.now() + 10000; while (!test()) { if (performance.now() > deadline) throw Error('Condition timed out'); await new Promise(resolve => setTimeout(resolve, 5)); } }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-mvu-opening', confirmedEmpty: true, createInitialSnapshot: () => empty });
        function conversation(key, marker = true) { return { id: key, character: { name: 'Card', ...(marker ? { extensions: { mvu: { initvar: '{"score":7}' } } } : {}) },
            messages: [{ id: 'a', role: 'assistant', content: marker ? '<JSONPatch>[{"op":"delta","path":"/score","value":2}]</JSONPatch>' : 'hello' }] }; }
        const conversations = Object.fromEntries(['chat', 'plan-fail', 'guard', 'cancel', 'accepted', 'accepted-fail', 'close-race', 'refresh-fail'].map(key => [key, conversation(key)]));
        conversations.plain = conversation('plain', false);
        app.enqueue([{ op: 'set', path: ['conversations'], value: conversations }], { expectedRevision: app.status().revision }); await app.flush();
        window.state = new Proxy({}, { get() { throw Error('Old state accessed by initialization lifecycle'); } });
        const events = [], receipts = [], errors = [], mounts = [], disposals = [];
        window.emitTavernEvent = (name, detail) => events.push({ name, detail });
        let writable = true, effectFailure = true, planFailure = false, refreshFailure = false, gate = null, beforeGate = null, initCalls = 0, flushes = 0;
        const facade = { ...app, async flush() { const result = await app.flush(); flushes++; return result; },
            async acquireConversationView() {
                const view = await app.acquireConversationView();
                return { ...view, async messagePage(request) {
                    if (refreshFailure) { refreshFailure = false; throw Error('refresh failure'); }
                    return view.messagePage(request);
                } };
            }
        };
        const lifecycle = createRecordMvuInitializationLifecycle(facade);
        const controller = OpenTavernRecords.createRecordConversationController({ app: facade,
            runMutation: work => work(), canMutate: () => writable,
            initializeConversation: async request => {
                initCalls++;
                if (planFailure) throw Error('plan failure');
                if (beforeGate?.key === request.conversationKey) { beforeGate.started = true; await beforeGate.promise; }
                const change = await lifecycle.initializeConversation(request);
                if (gate?.key === request.conversationKey) { gate.started = true; await gate.promise; }
                return change;
            },
            onInitialized: async receipt => {
                check(flushes > 0, 'Initialized event before flush');
                const saved = await persisted(receipt.effects.conversationKey);
                check(saved.mvu.current.stat_data.score === 9, 'Event before durable current state');
                lifecycle.onInitialized(receipt);
            },
            onCommitted: receipt => { receipts.push(receipt.id); if (effectFailure) throw Error('effect failure'); }
        });
        const container = document.createElement('section'); document.body.appendChild(container);
        let activeDisplay = null;
        const pane = OpenTavernRecords.mountRecordConversationPane({ controller, container, onError: error => errors.push(error.code || error.message),
            prepareDisplay: async ({ view, rows }) => {
                check(!controller.current().opening && !controller.current().pending, 'Display prepared during initialization recovery');
                // Use the real signed view for variable-bearing conversations.
                if (controller.current().conversation.key !== 'plain') {
                    const states = await view.readMvuSnapshots(rows[0], { indices: [0], normalizeData: normalizeMvuData, applyContent: applyMvuContent });
                    check(states.states[0].data.stat_data.score === 9, 'Display got stale/uninitialized variables');
                }
                const name = controller.current().conversation.key;
                return { renderFragments: () => ({ bubbleHtml: '<div class="msg-bubble">' + name + '</div>' }),
                    mount: () => { check(!activeDisplay, 'Previous display survived navigation'); activeDisplay = name; mounts.push(name); },
                    dispose: () => { disposals.push(name); if (activeDisplay === name) activeDisplay = null; } };
            }, renderBody: () => '' });
        async function persisted(key) { const lease = await app.acquireRead(); try {
            const collection = await lease.snapshot.field(lease.snapshot.root, 'conversations'), conv = await lease.snapshot.field(collection, key);
            return (await lease.snapshot.readFields(conv, ['mvu'], { maxBytes: 8192 })).data;
        } finally { await lease.release(); } }
        function quota() { const original = IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return original.apply(this, args); };
            return () => { IDBObjectStore.prototype.add = original; };
        }
        async function retry(label) {
            const button = [...container.querySelectorAll('button')].find(button => button.textContent === label);
            check(button, 'Missing recovery button: ' + label); button.click();
            await until(() => !controller.current().busy && !container.hasAttribute('aria-busy'));
        }
        function latch(key) { let resolve; const promise = new Promise(done => resolve = done); return { key, promise, resolve, started: false }; }
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await idb(indexedDB.open('record-mvu-opening'));
        const head = () => idb(raw.transaction('control').objectStore('control').get('active'));
        const initialHead = await head();
        const restore = quota();
        try { await rejects(() => pane.open('chat'), 'QuotaExceededError'); } finally { restore(); }
        check(controller.current().pending?.kind === 'initialization' && controller.current().pending.phase === 'save', 'Initialization recovery state missing');
        check(!mounts.length && !events.length && JSON.stringify(await head()) === JSON.stringify(initialHead) && app.status().pendingBatches === 1, 'Failed save mounted card or published variables');
        await rejects(() => controller.open('plain'), 'RECORD_DRAFT_ACTIVE');
        await rejects(() => controller.close(), 'RECORD_DRAFT_ACTIVE');
        const plannedOnce = initCalls;
        await retry('Retry save');
        check(initCalls === plannedOnce && controller.current().pending.phase === 'effects-failed', 'Save retry replanned initialization');
        check(events.length === 1 && !mounts.length && (await persisted('chat')).mvu.current.stat_data.score === 9, 'Effects failure ordering');
        await rejects(() => controller.retrySave(), 'RECORD_EFFECTS_PENDING');
        effectFailure = false; await retry('Retry follow-up action');
        check(events.length === 1 && receipts.length === 2 && receipts[0] === receipts[1] && mounts.join() === 'chat', 'Effect retry duplicated initialized event or failed to mount');
        check(!controller.current().pending && !controller.current().opening, 'Opening recovery did not settle');
        const revision = app.status().revision.revision;
        await pane.open('chat');
        check(app.status().revision.revision === revision && events.length === 1 && disposals.length === 1, 'Repeated open reinitialized or retained old display');
        await pane.open('plain');
        check(!(await persisted('plain')).mvu && events.length === 1 && mounts.at(-1) === 'plain', 'Unmarked conversation was initialized');
        planFailure = true;
        await rejects(() => pane.open('plan-fail'), 'plan failure');
        check(!controller.current().pending && controller.current().opening.key === 'plan-fail' && !activeDisplay, 'Planning failure lost navigation recovery');
        planFailure = false; await retry('Retry opening conversation');
        check(activeDisplay === 'plan-fail' && events.length === 2, 'Planning retry failed');
        beforeGate = latch('guard'); const guarded = pane.open('guard'); guarded.catch(() => {});
        await until(() => beforeGate.started); writable = false; beforeGate.resolve();
        await rejects(() => guarded, 'RECORD_MUTATION_BLOCKED'); beforeGate = null; writable = true;
        check(!(await persisted('guard')).mvu && !controller.current().pending, 'Guard revoked after queue still admitted initialization');
        await retry('Retry opening conversation'); check(activeDisplay === 'guard', 'Guard retry failed');
        beforeGate = latch('cancel'); const cancelled = pane.open('cancel'); cancelled.catch(() => {});
        await until(() => beforeGate.started); const latest = pane.open('plain'); beforeGate.resolve();
        await rejects(() => cancelled, 'AbortError'); await latest; beforeGate = null;
        check(!(await persisted('cancel')).mvu && activeDisplay === 'plain', 'Superseded preadmission navigation wrote variables');
        gate = latch('accepted'); const accepted = pane.open('accepted'); accepted.catch(() => {});
        await until(() => gate.started); const afterAccepted = pane.open('plain'); gate.resolve();
        await rejects(() => accepted, 'AbortError'); await afterAccepted; gate = null;
        check((await persisted('accepted')).mvu.current.stat_data.score === 9 && activeDisplay === 'plain', 'Superseded admitted initialization was discarded');
        gate = latch('accepted-fail'); const failed = pane.open('accepted-fail'); failed.catch(() => {});
        await until(() => gate.started); const queued = pane.open('plain'); queued.catch(() => {}); const restoreAccepted = quota(); gate.resolve();
        try { await rejects(() => failed, 'QuotaExceededError'); await rejects(() => queued, 'RECORD_DRAFT_ACTIVE'); } finally { restoreAccepted(); gate = null; }
        check(controller.current().pending?.kind === 'initialization' && controller.current().opening.key === 'accepted-fail', 'Queued navigation overwrote failed accepted initialization');
        await retry('Retry save'); check(activeDisplay === 'accepted-fail', 'Queued navigation recovery failed');
        gate = latch('close-race'); const opening = pane.open('close-race'); opening.catch(() => {});
        await until(() => gate.started); const closing = controller.close(); closing.catch(() => {}); const restoreClose = quota(); gate.resolve();
        try { await rejects(() => opening, 'QuotaExceededError'); await rejects(() => closing, 'RECORD_DRAFT_ACTIVE'); } finally { restoreClose(); gate = null; }
        check(!controller.current().closed && controller.current().pending?.phase === 'save', 'Close discarded accepted initialization');
        await retry('Retry save'); check(activeDisplay === 'close-race', 'Close failure left controller unrecoverable');
        const beforeRefreshEvents = events.length; refreshFailure = true;
        await rejects(() => pane.open('refresh-fail'), 'refresh failure');
        check(controller.current().pending.phase === 'refresh' && !activeDisplay && events.length === beforeRefreshEvents + 1, 'Refresh failure lost saved receipt');
        await retry('Retry save');
        check(events.length === beforeRefreshEvents + 1 && activeDisplay === 'refresh-fail', 'Refresh retry duplicated initialization or did not display');
        await pane.close(); check(!activeDisplay && app.status().activeLeases === 0, 'Close leaked display or lease');
        raw.close(); await app.close();
        return { initializedEvents: events.length, mounts: mounts.length, planningAndSaveRecovery: true, effectDeduplication: true,
            preadmissionCancellation: true, admittedCancellation: true, queuedNavigation: true, closeRace: true, refreshRetry: true, leases: 0 };
    });
    console.log('record MVU opening:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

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
const functions = ['createRecordMessageDeletionLifecycle', 'showGlassDialog', 'showGlassConfirm', 'isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState',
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
    res.end('<!doctype html><style>.hidden{display:none}</style><div id="appDialogModal" class="hidden"><div id="appDialogBackdrop"></div><h2 id="appDialogTitle"></h2><p id="appDialogMessage"></p><button id="appDialogCancelBtn">Cancel</button><button id="appDialogOkBtn">OK</button></div><script>' + bundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var state; var _appDialogQueue = Promise.resolve();</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        async function until(test) { const deadline = performance.now() + 10000; while (!test()) { if (performance.now() > deadline) throw Error('Condition timed out'); await new Promise(resolve => setTimeout(resolve, 5)); } }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-delete-pane', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const conv = { id: 'chat', messages: [{ id: 'u', role: 'user', content: 'question' }, { id: 'a', role: 'assistant', content: 'answer' },
            { id: 'second', role: 'assistant', stage: 'second', parentId: 'a', content: 'second' }, { id: 'last', role: 'assistant', content: 'last' }] };
        app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: conv }], { expectedRevision: app.status().revision }); await app.flush();
        window.state = new Proxy({}, { get() { throw Error('Old state accessed by deletion lifecycle'); } });
        window.t = (key, lang) => { check(lang === 'en', 'Language was not explicit'); return {
            delete_msg: 'Delete message', delete_msg_confirm: 'Delete this message?', delete_msg_confirm_with_replies: 'Delete with {count} replies?'
        }[key]; };
        const events = [], stopped = [], receipts = [], errors = [];
        window.emitTavernEvent = (name, detail) => events.push({ name, detail });
        let writable = true, effectFailure = false, refreshFailure = false, plans = 0, confirmations = 0;
        const facade = { ...app, async acquireConversationView() {
            const view = await app.acquireConversationView();
            return { ...view, async messagePage(request) {
                if (refreshFailure) { refreshFailure = false; throw Error('refresh failed'); }
                return view.messagePage(request);
            } };
        } };
        const lifecycle = createRecordMessageDeletionLifecycle(facade, { lang: 'en', stopSpeech: async detail => {
            const view = await app.acquireConversationView();
            try { check((await view.conversationInfo('chat')).messageCount < 4, 'Effect ran before saved deletion'); } finally { await view.release(); }
            stopped.push(detail);
        } });
        const controller = OpenTavernRecords.createRecordConversationController({ app: facade, runMutation: work => work(), canMutate: () => writable,
            ...lifecycle,
            planDeletion: request => { plans++; return lifecycle.planDeletion(request); },
            confirmDelete: detail => { confirmations++; return lifecycle.confirmDelete(detail); },
            onCommitted: receipt => { receipts.push(receipt); if (effectFailure) throw Error('effect failed'); }
        });
        const container = document.createElement('section'); document.body.appendChild(container);
        const pane = OpenTavernRecords.mountRecordConversationPane({ controller, container,
            renderFragments: () => ({ bubbleHtml: '<div class="msg-bubble">message</div>' }), renderBody: () => '', onError: error => errors.push(error.code || error.message) });
        await pane.open('chat');
        const dialog = document.getElementById('appDialogModal');
        const visible = () => !dialog.classList.contains('hidden');
        const settled = () => !controller.current().busy && !container.hasAttribute('aria-busy');
        const rows = () => container.querySelectorAll('.ot-message');
        async function start(index = 0) { container.querySelectorAll('[data-action="record-delete"]')[index].click(); await until(visible); }
        async function respond(id) { document.getElementById(id).click(); await until(settled); }
        async function retry(label) { const button = [...container.querySelectorAll('button')].find(button => button.textContent === label);
            check(button, 'Missing ' + label); button.click(); await until(settled); }
        const revision = app.status().revision.revision;
        await start(); check(document.getElementById('appDialogMessage').textContent === 'Delete with 2 replies?', 'Wrong associated reply count');
        check(document.getElementById('appDialogTitle').textContent === 'Delete message', 'Wrong deletion title');
        await respond('appDialogCancelBtn');
        await start(); await respond('appDialogBackdrop');
        await start(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await until(settled);
        check(app.status().revision.revision === revision && rows().length === 4 && !events.length, 'Cancelled deletion changed data');
        await start(); writable = false; await respond('appDialogOkBtn'); writable = true;
        check(errors.at(-1) === 'RECORD_MUTATION_BLOCKED' && app.status().revision.revision === revision, 'Guard lost during confirmation');
        await start();
        app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision }); await app.flush();
        await respond('appDialogOkBtn');
        check(errors.at(-1) === 'RECORD_STALE_VIEW' && !controller.current().pending && !events.length, 'Stale confirmation deleted from a newer revision');
        await enqueueRecordMvuInitialization(app, { conversationKey: 'chat', expectedRevision: app.status().revision });
        await pane.open('chat');
        // The actual button owns one admitted mutation; quota retry cannot confirm/plan it again.
        await start();
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return add.apply(this, args); };
        try { await respond('appDialogOkBtn'); } finally { IDBObjectStore.prototype.add = add; }
        check(controller.current().pending?.kind === 'deletion' && controller.current().pending.phase === 'save', 'Missing deletion save recovery');
        check(!events.length && !stopped.length && app.status().pendingBatches === 1, 'Failed save emitted deletion effects');
        check([...container.querySelectorAll('[data-action="record-delete"]')].every(button => button.disabled), 'Pending deletion buttons still active');
        await rejects(() => controller.close(), 'RECORD_DRAFT_ACTIVE');
        const acceptedPlans = plans, acceptedConfirmations = confirmations;
        effectFailure = true; await retry('Retry save');
        check(controller.current().pending.phase === 'effects-failed' && events.length === 1 && stopped.length === 1, 'Saved effect failure not recoverable');
        check(plans === acceptedPlans && confirmations === acceptedConfirmations, 'Save retry replanned/reconfirmed');
        await rejects(() => controller.retrySave(), 'RECORD_EFFECTS_PENDING');
        effectFailure = false; await retry('Retry follow-up action');
        check(!controller.current().pending && rows().length === 1 && controller.current().rows[0].metadata.data.id === 'last', 'Retry did not display surviving message');
        check(events.length === 1 && stopped.length === 1 && receipts.length === 2 && receipts[0].id === receipts[1].id, 'Effect retry duplicated event/speech effect');
        const remainingView = await app.acquireConversationView();
        try {
            const remaining = await remainingView.messageAt({ conversationKey: 'chat', index: 0 });
            const variables = await remainingView.readMvuSnapshots(remaining, { indices: [0], normalizeData: normalizeMvuData, applyContent: applyMvuContent });
            check(JSON.stringify(variables.states[0].data.stat_data) === '{}', 'Deletion lost confirmed empty MVU state');
        } finally { await remainingView.release(); }
        check(events[0].name === 'MESSAGE_DELETED' && events[0].detail.messageId === 'u', 'Deletion event wrong');
        // Deleting the final message must show the empty window; refresh retry is not another deletion.
        await start(); check(document.getElementById('appDialogMessage').textContent === 'Delete this message?', 'Single-message confirmation wrong');
        refreshFailure = true; await respond('appDialogOkBtn');
        check(controller.current().pending.phase === 'refresh' && events.length === 2, 'Refresh failure lost receipt');
        const lastPlans = plans; await retry('Retry save');
        check(!controller.current().pending && !rows().length && container.textContent.includes('No messages.'), 'Final deletion failed to render empty window');
        check(events.length === 2 && plans === lastPlans, 'Refresh retry duplicated mutation/event');
        await pane.close(); check(app.status().activeLeases === 0, 'Pane close leaked lease'); await app.close();
        return { confirmationCancelBackdropEscape: true, guardRevocation: true, staleConfirmation: true, emptyMvuPreserved: true, quotaRetry: true, effectDeduplication: true,
            refreshRetry: true, emptyWindow: true, deletedEvents: events.length, leases: 0 };
    });
    console.log('record message deletion pane:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

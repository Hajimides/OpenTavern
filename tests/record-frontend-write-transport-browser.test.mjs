import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { displayMacroFunctions } from './helpers/display-macro-functions.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(html.slice(start + 10));
    return html.slice(start, start + 10 + end.index);
}
const functions = ['createRecordMessageMutationLifecycle', 'createRecordMvuInitializationLifecycle', 'enqueueRecordMvuInitialization', 'createRecordFrontendMvuWriter', 'emitMvuUpdateEvents', 'emitTavernEvent', 'normalizeFrontendEventName', 'filterFrontendEventDetailForEntry', 'postFrontendMessage', 't', 'renderMsgAvatarHtml', 'renderAssistantNameAndAvatarHtml', 'renderCotBlock', 'renderMessageAttachments', 'resolvePublicCardAssetUrl', 'findPublicCardMetaByCharacter', 'escapeHtml','highlightDialogue','highlightDialogueInRenderedHtml','normalizeRenderedMessageLayout','sanitizeRenderedMessageHtml','isAssistantHtmlFenceLanguage','isFrontendHtmlDocument','looksLikeHtmlFragment','htmlWidgetNeedsScript','extractHtmlWidgetBody','sanitizeInlineWidgetHtml','splitAssistantMessageSegments','extractFrontendSource','getMessageDomId','sanitizeCardCss','scopeCssText','extractAndScopeStyles','displayResourceLimit','createExplicitMessageHtmlBudget','renderOptionsXml','renderAssistantMarkdownHtml','renderAssistantHtmlWidget','renderAssistantContent','prepareRecordConversationDisplay','refreshFrontendEntryDisplay','renderMessageBubbleShell','requestFrontendFrameTrust','revokeFrontendFrameTrust','createFrontendCapabilitySet','setFrontendViewportCollapsed','frontendL3NetworkBootstrap','escapeFrontendInlineScript','loadFrontendL2HostGlobalSources','loadFrontendPinnedHostScripts','loadFrontendPinnedHostScriptsFromBase','listFrontendVendorBaseCandidates','getFrontendBundledCompatBaseUrl','describeFrontendFetchError','loadFrontendNetworkAuditLog','renderRecordFrontendFramePlaceholder','getFrontendFrameMountTrust','cancelRecordFrontendMount','mountRecordFrontendFrame','installFrontendFrame','mountFrontendFrames','buildFrontendFrameDocument','frontendRuntimeBootstrap','stripFrontendRemoteResources','rewriteFrontendParentDocumentCompat','isViewportFrontend','decorateFrontendFrameMount','frontendNeedsHostComposerBridge','getFrontendViewportFrameHeightPx','applyFrontendViewportFrameHeight','bindFrontendViewportResize','isPlainObject','escapeHtml','hashFrontendText','tavernHelperScriptDedupeKey','getCharacterTavernHelperScriptRecords','tavernHelperScriptHasRemoteImport','isHostProtocolTavernHelperScript','frontendScriptByteLength','selectFrontendPinnedCardScripts','getCharacterRegexScripts','getRegexScriptReplacement','extractRegexRemoteHtmlLoadUrl','collectRegexRemoteHtmlUrlsFromText','collectCharacterRegexRemoteHtmlUrls','rewriteRegexRemoteHtmlReplacement','getMessageDomId','normalizeFrontendPinnedUrl','extractFrontendNetworkDomains','collectFrontendL3TargetOrigins','isFrontendL3PlatformAllowed','isFrontendLoopbackHost','getConfiguredFrontendL3RuntimeUrl','frontendTrustKey','createFrontendFrameToken','displayResourceLimit','stringifyFrontendScriptsWithBudget','createExplicitRegexRemoteHtmlRewriter','prepareRecordFrontendFrameFactory','buildFrontendFrameEntry','getFrontendRpcContext','renderFrontendFramePlaceholder','renderPreparedFrontendFramePlaceholder','isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines',
    'getMvuRuntimeState', 'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'getMvuDataForMessage', 'ensureMvuConversation',
    'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendRpcVariableData', 'getMessageDomId', 'readRecordFrontendRpcVariables', 'getFrontendRpcMessages', 'handleFrontendRpc', 'handleRecordFrontendReadRpc',
    'captureRecordFrontendTransportRequest', 'attachRecordFrontendRpc', 'detachRecordFrontendRpc', 'dispatchRecordFrontendRpc', 'frontendEntryForEvent', 'handleFrontendRuntimeMessage', 'handleFrontendRuntimeData', 'canonicalizeFrontendAuthorizationValue', 'sha256FrontendBytes', 'sha256FrontendText', 'createFrontendAuthorization', 'formatRecordFrontendMessage', 'includeRecordFrontendFormatScript', 'displayResourceLimit', 'createExplicitRegexRemoteHtmlRewriter', 'extractRegexRemoteHtmlLoadUrl', 'rewriteRegexRemoteHtmlReplacement', 'createExplicitMessageTagWidgetRenderer', 'applyMessageTagWidgetHtmlWithBudget', 'getMessageTagWidgetHtml', 'applyMessageTagWidgetHtml', 'decodeBase64Utf8', 'collectMessageTagWidgetsFromScripts', 'collectCharacterMessageTagWidgets', 'getCharacterTavernHelperScriptRecords', 'tavernHelperScriptDedupeKey', 'getMessageRegexDepth', 'getEnabledRegexScripts', 'characterHasRegexScripts', 'getCharacterRegexScripts', 'substituteRecordFrontendMacros', 'substituteFrontendMacros', 'getActiveConv', 'getFrontendRpcCapabilities', 'hasFrontendCapability', 'assertFrontendRpcCapability'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' + html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL ='));
const macroFunctions = displayMacroFunctions({ legacy: true, regex: true }) + '\n' + ['collectMvuWorldBookEntries', 'lookupWorldInfoEntryContent', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds'].map(extract).join('\n');
const capabilities = html.slice(html.indexOf('var frontendRpcCapabilityMap ='), html.indexOf('var frontendBaseCapabilityNames ='));
const baseCapabilities = html.slice(html.indexOf('var frontendBaseCapabilityNames ='), html.indexOf('function createFrontendCapabilitySet('));
const constants = html.slice(html.indexOf('var FRONTEND_L1_ABI_VERSION ='), html.indexOf('var frontendRpcCapabilityMap ='));
const server = http.createServer((req, res) => {
    const relative = new URL(req.url, 'http://localhost').pathname;
    if (relative.startsWith('/mobile/vendor/') && !relative.includes('..')) {
        const file = new URL('..' + relative, import.meta.url);
        if (fs.existsSync(file)) { res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(file)); return; }
    }
    if (relative.startsWith('/vendor/')) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + baseCapabilities + '\n' + constants + '\n' + interpreter + '\n' + functions + '\n' + capabilities + '\n' + macroFunctions.replace(/<\/script/gi, '<\\/script') + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var recordFrontendRpcBindings = new WeakMap(); var recordFrontendRpcDrains = new WeakMap(); var recordFrontendWriteOwners = new WeakMap(); var recordFrontendWriteReady = new WeakMap(); var recordFrontendMountOwners = new WeakMap(); var recordFrontendMountJobs = new WeakMap();</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const broker = http.createServer((req, res) => {
    const relative = new URL(req.url, 'http://localhost').pathname;
    if (relative === '/stall') return;
    const name = relative.endsWith('/') ? 'index.html' : path.basename(relative);
    if (!['index.html', 'config.js', 'runtime.js'].includes(name)) { res.writeHead(404); res.end(); return; }
    let body = fs.readFileSync(new URL('../l3-runtime/' + name, import.meta.url), 'utf8');
    if (name === 'config.js') body = body.replace('http://127.0.0.1:8765', 'http://127.0.0.1:' + server.address().port);
    res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : 'text/html'); res.end(body);
});
await new Promise(resolve => broker.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); page.on('pageerror', error => console.error(error)); await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.addScriptTag({ path: new URL('../mobile/vendor/purify.min.js', import.meta.url).pathname });
    await page.addScriptTag({ path: new URL('../mobile/vendor/marked.min.js', import.meta.url).pathname });
    const result = await page.evaluate(async brokerOrigin => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function waitFor(test) { const start = performance.now(); while (!test()) { if (performance.now() - start > 10000) throw Error('Transport condition timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-write-transport', confirmedEmpty: true, createInitialSnapshot: () => empty });
        for (const name of ['frontendFrameSources', 'frontendMountedFrames', 'frontendFrameTrust', 'frontendAuthorizationRecords', 'frontendRegexRemoteHtmlCache', 'frontendViewportCollapsed', 'frontendVariableWriters']) window[name] = Object.create(null);
        window.FRONTEND_L2_ABI_VERSION = 'opentavern-l2-pinned-thirdparty@2';
        window.frontendRuntimeListenerBound = false; window.frontendViewportResizeBound = false;
        window.state = new Proxy({}, { get() { throw Error('Legacy state accessed'); } });
        window.backupAccessCoordinator = { write() { throw Error('Legacy coordinator accessed'); } };
        window.renderMessagesOnly = () => { throw Error('Legacy render accessed'); };
        window.i18n = { 'zh-CN': {}, en: {} }; window.PUBLIC_CARDS = [];
        window.showGlassConfirm = async () => ({ accepted: true, checks: { variableWrite: true } }); window.showGlassAlert = async () => {};
        const script = '<script>OpenTavernFrontend.eventOn("MESSAGE_UPDATED",function(detail){parent.postMessage({updatedEvent:true,detail:detail},"*");});OpenTavernFrontend.eventOn("mag_variable_update_ended",function(detail){parent.postMessage({writeEvent:getScriptId(),score:detail.variables.stat_data.score},"*");});OpenTavernFrontend.getTheme().then(function(){parent.postMessage({writeReady:getScriptId()},"*");});window.addEventListener("message",function(e){if(e.source!==parent||!e.data.writeTest)return;var q=e.data;OpenTavernFrontend.call(q.method,[q.value]).then(function(v){parent.postMessage({writeReply:q.id,ok:true,value:v},"*");},function(e){parent.postMessage({writeReply:q.id,ok:false,error:e.message},"*");});});</script>';
        const content = '```html\n' + script + '\n```\n\n```html\n<!-- competing -->' + script + '\n```';
        const conv = { id: 'chat', character: { name: 'Card', extensions: { mvu: { initvar: '{"score":1}' } } }, messages: [
            { id: 'a', role: 'assistant', content }, { id: 'b', role: 'assistant', content: '<JSONPatch>[{"op":"delta","path":"/score","value":2}]</JSONPatch>' }
        ] };
        app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } }, { op: 'set', path: ['conversationOrder'], value: ['chat'] }], { expectedRevision: app.status().revision }); await app.flush();
        const replies = new Map(), ready = new Set(), events = [], updatedEvents = [], receipts = [], errors = [];
        window.addEventListener('message', event => { if (event.data?.updatedEvent) updatedEvents.push(event.data); if (event.data?.writeReply) replies.set(event.data.writeReply, event.data); if (event.data?.writeReady) ready.add(event.data.writeReady); if (event.data?.writeEvent) events.push(event.data); });
        let pane, writable = true, failEffect = false, mutationGate = null;
        const controller = OpenTavernRecords.createRecordConversationController({ app, ...createRecordMvuInitializationLifecycle(app), runMutation: work => mutationGate ? mutationGate.then(work) : work(), canMutate: () => writable,
            onCommitted: receipt => { if (receipt.effects.mvuInitialized) return; if (failEffect) throw Error('injected effect failure'); receipts.push(receipt.id); }, pageOptions: { limit: 5 } });
        const writeVariables = createRecordFrontendMvuWriter(app, controller, () => pane.synchronize());
        const container = document.createElement('section'); document.body.appendChild(container);
        pane = OpenTavernRecords.mountRecordConversationPane({ controller, container, onError: error => errors.push(error.message),
            prepareDisplay: input => prepareRecordConversationDisplay(input, app, { onRefresh: () => pane.refresh(), writeVariables }), renderBody: () => '' });
        await pane.open('chat');
        await requestFrontendFrameTrust(Object.values(frontendFrameSources).find(entry => !entry.source.includes('competing')).token);
        await requestFrontendFrameTrust(Object.values(frontendFrameSources).find(entry => entry.source.includes('competing')).token);
        await waitFor(() => Object.keys(frontendMountedFrames).length === 2 && Object.keys(frontendMountedFrames).every(token => ready.has(token)));
        let primary = Object.values(frontendFrameSources).find(entry => !entry.source.includes('competing'));
        let competitor = Object.values(frontendFrameSources).find(entry => entry.source.includes('competing'));
        async function call(entry, method, value) {
            const id = crypto.randomUUID(), frame = frontendMountedFrames[entry.token];
            frame.contentWindow.postMessage({ writeTest: true, id, method, value }, '*');
            await waitFor(() => replies.has(id)); return replies.get(id);
        }
        async function currentScore() { const lease = await app.acquireRead(); try {
            const root = await lease.snapshot.field(lease.snapshot.root, 'conversations'), chat = await lease.snapshot.field(root, 'chat'), mvu = await lease.snapshot.field(chat, 'mvu');
            return (await lease.snapshot.readFields(mvu, ['current'], { maxBytes: 4096 })).data.current.stat_data.score;
        } finally { await lease.release(); } }
        const frame = frontendMountedFrames[primary.token], identity = primary.recordIdentity;
        let admitMount;
        const heldReadiness = new Promise(resolve => admitMount = resolve); recordFrontendWriteReady.set(primary, heldReadiness);
        const waitingWrite = call(primary, 'patchMvuData', [{ op: 'delta', path: '/score', value: 5 }]);
        await waitFor(() => recordFrontendRpcBindings.get(primary).active.size === 1);
        check(!controller.current().busy && await currentScore() === 3, 'Write was admitted before display readiness');
        admitMount(true); const first = await waitingWrite;
        check(first.ok && await currentScore() === 8, 'Wire patch did not commit');
        check(primary.recordIdentity !== identity && frontendMountedFrames[primary.token] === frame && frame.isConnected, 'Commit replaced frame or failed to rebase');
        const read = await call(primary, 'getVariables', 'a'); check(read.ok && read.value.stat_data.score === 6, 'Post-write read used old identity');
        await waitFor(() => events.length === 2); check(events.every(event => event.score === 6), 'Committed event not delivered to subscriptions');
        const conflict = await call(competitor, 'replaceVariables', { stat_data: { score: 100 } });
        check(!conflict.ok && conflict.error.includes('another card writer') && await currentScore() === 8, 'Second card bypassed writer ownership');
        writable = false; const blocked = await call(primary, 'replaceVariables', {}); writable = true;
        check(!blocked.ok && await currentScore() === 8, 'Host mutation guard ignored');
        // An accepted delta that cannot save remains one pending change.
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return add.apply(this, args); };
        let failed;
        try { failed = await call(primary, 'patchMvuData', [{ op: 'delta', path: '/score', value: 5 }]); }
        finally { IDBObjectStore.prototype.add = add; }
        check(!failed.ok && controller.current().pending?.phase === 'save' && events.length === 2, 'Failed save lost pending change or emitted events');
        check(container.querySelector('[data-record-retry]'), 'Missing explicit retry UI');
        const duplicate = await call(primary, 'patchMvuData', [{ op: 'delta', path: '/score', value: 5 }]);
        check(!duplicate.ok && controller.current().pending?.phase === 'save', 'Retry recomputed accepted delta');
        container.querySelector('[data-record-retry]').click();
        await waitFor(() => !controller.current().busy && !controller.current().pending && container.getAttribute('aria-busy') !== 'true');
        check(await currentScore() === 13 && receipts.length === 2, 'Retry applied delta twice');
        await waitFor(() => Object.keys(frontendMountedFrames).length === 2 && Object.keys(frontendMountedFrames).every(token => ready.has(token)));
        primary = Object.values(frontendFrameSources).find(entry => !entry.source.includes('competing'));
        failEffect = true;
        const effectFailure = await call(primary, 'updateVariablesWith', { score: 20 });
        check(!effectFailure.ok && controller.current().pending?.phase === 'effects-failed' && await currentScore() === 22, 'Post-commit failure not retained');
        await waitFor(() => events.length === 6);
        const eventCount = events.length; failEffect = false;
        container.querySelector('[data-record-retry]').click();
        await waitFor(() => !controller.current().busy && !controller.current().pending && container.getAttribute('aria-busy') !== 'true');
        check(events.length === eventCount && await currentScore() === 22, 'Effect retry repeated variable event or write');
        let admit; mutationGate = new Promise(resolve => admit = resolve);
        const queued = call(primary, 'patchMvuData', [{ op: 'delta', path: '/score', value: 10 }]);
        await waitFor(() => controller.current().busy);
        const trust = frontendFrameTrust[primary.trustKey]; delete frontendAuthorizationRecords[trust.authKey];
        admit(); mutationGate = null;
        const revoked = await queued;
        check(!revoked.ok && await currentScore() === 22 && !controller.current().pending, 'Queued revoked write mutated storage');
        frontendAuthorizationRecords[trust.authKey] = trust;
        // Existing DOM edit handlers now point at the new snapshot rows.
        container.querySelector('[data-action="record-edit"]').click();
        await waitFor(() => !controller.current().busy && container.querySelector('textarea'));
        check(container.querySelector('textarea').value === content, 'Row binding was not refreshed after variable writes');
        controller.cancelEdit(); await pane.refresh();
        primary = Object.values(frontendFrameSources).find(entry => !entry.source.includes('competing'));
        await revokeFrontendFrameTrust(primary.token);
        const l3View = await app.acquireConversationView(), l3Row = await l3View.messageAt({ conversationKey: 'chat', index: 0 });
        const factory = await prepareRecordFrontendFrameFactory(l3View, l3Row, { rewriteReplacement: createExplicitRegexRemoteHtmlRewriter(frontendRegexRemoteHtmlCache) }); await l3View.release();
        const l3Root = document.createElement('section'); document.body.appendChild(l3Root);
        const l3Source = '<script>OpenTavernFrontend.eventOn("MESSAGE_UPDATED",function(detail){window["top"].postMessage({updatedEvent:true,l3:true,detail:detail},"*");});OpenTavernFrontend.patchMvuData([{op:"delta",path:"/score",value:1}]).then(function(){return OpenTavernFrontend.call("getVariables",["a"]);}).then(function(v){window["top"].postMessage({l3WriteResult:v.stat_data.score},"*");}).catch(function(e){window["top"].postMessage({l3WriteError:e.message},"*");});</script>';
        let l3Reply, l3Error; window.addEventListener('message', event => { if (event.data?.l3WriteResult != null) l3Reply = event.data.l3WriteResult; if (event.data?.l3WriteError) l3Error = event.data.l3WriteError; });
        l3Root.innerHTML = renderRecordFrontendFramePlaceholder(factory, l3Source, app);
        const l3Entry = frontendFrameSources[l3Root.firstElementChild.dataset.otFrontendToken], caps = createFrontendCapabilitySet(true, false, null, false, true);
        const auth = await createFrontendAuthorization(l3Entry, caps, false, null, { runtimeUrl: brokerOrigin + '/l3-runtime/', runtimeOrigin: brokerOrigin, targets: [brokerOrigin], quota: { maxRequests: 3, maxRequestBytes: 1024, maxResponseBytes: 4096, maxTotalResponseBytes: 8192, requestTimeoutMs: 5000 } });
        const l3Trust = { ...auth, capabilities: caps, executableSource: l3Entry.source, executableScriptsCanonical: l3Entry.pinnedCardScriptsCanonical };
        frontendFrameTrust[l3Entry.trustKey] = l3Trust; frontendAuthorizationRecords[l3Trust.authKey] = l3Trust; recordFrontendWriteOwners.set(l3Entry, writeVariables);
        await mountFrontendFrames(l3Root); await waitFor(() => l3Reply != null || l3Error);
        check(!l3Error && l3Reply === 21 && l3Entry.l3Port && await currentScore() === 23, 'L3 write/read failed: ' + l3Error);
        // Both real L0 and L3 subscriptions receive the saved record event.
        const originalReply = '<JSONPatch>[{"op":"delta","path":"/score","value":2}]</JSONPatch>';
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 1, 'stage'], value: 'main' },
            { op: 'set', path: ['conversations', 'chat', 'messages', 1, 'responseVersions'], value: [{ id: 'b-v', createdAt: 1,
                message: { id: 'b', role: 'assistant', stage: 'main', content: originalReply }, linkedMessages: [] }] },
            { op: 'set', path: ['conversations', 'chat', 'messages', 1, 'activeResponseVersion'], value: 0 }], { expectedRevision: app.status().revision }); await app.flush();
        const messageLifecycle = createRecordMessageMutationLifecycle(app);
        async function notifyEdit(content) {
            const change = await messageLifecycle.planEdit({ conversationKey: 'chat', messageIndex: 1, content, expectedRevision: app.status().revision });
            const saved = await app.flush(), receipt = { id: saved.head.commitId + ':' + change.revision.revision, head: saved.head, revision: change.revision, effects: change.effects };
            await messageLifecycle.onMessageUpdated(receipt); await messageLifecycle.onMessageUpdated(receipt);
        }
        await notifyEdit('message notification one');
        await waitFor(() => updatedEvents.some(event => event.l3) && updatedEvents.some(event => !event.l3));
        check(updatedEvents.every(event => event.detail.message.content === 'message notification one' && event.detail.messageId === 'b'), 'Wire event payload differs from saved message');
        const beforeUpdates = updatedEvents.length;
        const l0Subscribers = Object.values(frontendFrameSources).filter(entry => entry !== l3Entry && frontendMountedFrames[entry.token] && entry.eventSubscriptions?.MESSAGE_UPDATED);
        for (const entry of l0Subscribers) entry.capabilities['chat.read'] = false;
        await notifyEdit('message notification two');
        await waitFor(() => updatedEvents.length >= beforeUpdates * 2);
        const secondEvents = updatedEvents.slice(beforeUpdates);
        check(secondEvents.filter(event => event.l3).every(event => event.detail.message.content === 'message notification two') &&
            secondEvents.filter(event => !event.l3).every(event => !Object.hasOwn(event.detail, 'message') && event.detail.messageId === 'b'), 'Event capability filter bypassed');
        await detachRecordFrontendRpc(l3Entry); l3Entry.l3Port.close(); l3Root.remove(); delete frontendMountedFrames[l3Entry.token]; delete frontendFrameSources[l3Entry.token]; recordFrontendWriteOwners.delete(l3Entry); recordFrontendMountOwners.delete(l3Entry);
        // A marker-free card must mount/read successfully without creating MVU.
        const unmarked = { id: 'unmarked', character: { name: 'Plain card' }, stLocalVars: { local: 'kept' },
            messages: [{ id: 'plain-a', role: 'assistant', content }] };
        app.enqueue([{ op: 'set', path: ['conversations', 'unmarked'], value: unmarked }], { expectedRevision: app.status().revision }); await app.flush();
        await pane.open('unmarked');
        await requestFrontendFrameTrust(Object.values(frontendFrameSources).find(entry => !entry.source.includes('competing')).token);
        await requestFrontendFrameTrust(Object.values(frontendFrameSources).find(entry => entry.source.includes('competing')).token);
        await waitFor(() => Object.keys(frontendMountedFrames).length === 2 && Object.keys(frontendMountedFrames).every(token => ready.has(token)));
        const plainEntry = Object.values(frontendFrameSources).find(entry => !entry.source.includes('competing'));
        const plainRead = await call(plainEntry, 'getVariables', 'plain-a');
        check(plainRead.ok && !Object.keys(plainRead.value.stat_data).length && plainRead.value.local === 'kept', 'Unmarked card variable read failed');
        const plainHistory = await call(plainEntry, 'getChatMessages', { limit: 5 });
        check(plainHistory.ok && plainHistory.value.length === 1 && !Object.keys(plainHistory.value[0].data.stat_data).length, 'Unmarked history RPC failed');
        const oldPlainFrame = frontendMountedFrames[plainEntry.token];
        const plainWrite = await call(plainEntry, 'replaceVariables', { stat_data: { score: 12 } });
        check(plainWrite.ok && frontendMountedFrames[plainEntry.token] === oldPlainFrame, 'Unmarked write failed or replaced frame');
        const afterPlain = await call(plainEntry, 'getVariables', 'plain-a');
        check(afterPlain.ok && !Object.keys(afterPlain.value.stat_data).length && afterPlain.value.local === 'kept', 'Unmarked write changed legacy read semantics');
        const plainLease = await app.acquireRead();
        const plainCollection = await plainLease.snapshot.field(plainLease.snapshot.root, 'conversations'), plainConv = await plainLease.snapshot.field(plainCollection, 'unmarked');
        const storedPlain = await plainLease.snapshot.readFields(plainConv, ['mvu', 'messages'], { maxBytes: 65536 });
        check(!storedPlain.data.mvu && storedPlain.data.messages[0].mvuManualData.stat_data.score === 12, 'Unmarked write forced MVU or lost manual checkpoint');
        await plainLease.release();
        await pane.close(); check(app.status().activeLeases === 0, 'Close leaked lease'); await app.close();
        return { wireWrite: true, events: true, sameFrameRebase: true, l3Write: true, retryWithoutDuplicateDelta: true, receipts: receipts.length, unmarkedReadWrite: true, messageUpdateEvents: updatedEvents.length, messageEventCapabilities: true, errors };
    }, `http://127.0.0.1:${broker.address().port}`);
    console.log('Record write transport: actual iframe writes, events, same-frame identity update, ownership and retry UI passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); await new Promise(resolve => broker.close(resolve)); }

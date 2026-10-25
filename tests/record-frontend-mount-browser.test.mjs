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
const functions = ['frontendL3NetworkBootstrap','escapeFrontendInlineScript','loadFrontendL2HostGlobalSources','loadFrontendPinnedHostScripts','loadFrontendPinnedHostScriptsFromBase','listFrontendVendorBaseCandidates','getFrontendBundledCompatBaseUrl','describeFrontendFetchError','loadFrontendNetworkAuditLog','renderRecordFrontendFramePlaceholder','getFrontendFrameMountTrust','cancelRecordFrontendMount','mountRecordFrontendFrame','installFrontendFrame','mountFrontendFrames','buildFrontendFrameDocument','frontendRuntimeBootstrap','stripFrontendRemoteResources','rewriteFrontendParentDocumentCompat','isViewportFrontend','decorateFrontendFrameMount','frontendNeedsHostComposerBridge','getFrontendViewportFrameHeightPx','applyFrontendViewportFrameHeight','bindFrontendViewportResize','isPlainObject','escapeHtml','hashFrontendText','tavernHelperScriptDedupeKey','getCharacterTavernHelperScriptRecords','tavernHelperScriptHasRemoteImport','isHostProtocolTavernHelperScript','frontendScriptByteLength','selectFrontendPinnedCardScripts','getCharacterRegexScripts','getRegexScriptReplacement','extractRegexRemoteHtmlLoadUrl','collectRegexRemoteHtmlUrlsFromText','collectCharacterRegexRemoteHtmlUrls','rewriteRegexRemoteHtmlReplacement','getMessageDomId','normalizeFrontendPinnedUrl','extractFrontendNetworkDomains','collectFrontendL3TargetOrigins','isFrontendL3PlatformAllowed','isFrontendLoopbackHost','getConfiguredFrontendL3RuntimeUrl','frontendTrustKey','createFrontendFrameToken','displayResourceLimit','stringifyFrontendScriptsWithBudget','createExplicitRegexRemoteHtmlRewriter','prepareRecordFrontendFrameFactory','buildFrontendFrameEntry','getFrontendRpcContext','renderFrontendFramePlaceholder','renderPreparedFrontendFramePlaceholder','isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines',
    'getMvuRuntimeState', 'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'getMvuDataForMessage', 'ensureMvuConversation',
    'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendRpcVariableData', 'getMessageDomId', 'readRecordFrontendRpcVariables', 'getFrontendRpcMessages', 'handleFrontendRpc', 'handleRecordFrontendReadRpc',
    'captureRecordFrontendTransportRequest', 'attachRecordFrontendRpc', 'detachRecordFrontendRpc', 'dispatchRecordFrontendRpc', 'frontendEntryForEvent', 'handleFrontendRuntimeMessage', 'handleFrontendRuntimeData', 'canonicalizeFrontendAuthorizationValue', 'sha256FrontendBytes', 'sha256FrontendText', 'createFrontendAuthorization', 'formatRecordFrontendMessage', 'includeRecordFrontendFormatScript', 'displayResourceLimit', 'createExplicitRegexRemoteHtmlRewriter', 'extractRegexRemoteHtmlLoadUrl', 'rewriteRegexRemoteHtmlReplacement', 'createExplicitMessageTagWidgetRenderer', 'applyMessageTagWidgetHtmlWithBudget', 'getMessageTagWidgetHtml', 'applyMessageTagWidgetHtml', 'decodeBase64Utf8', 'collectMessageTagWidgetsFromScripts', 'collectCharacterMessageTagWidgets', 'getCharacterTavernHelperScriptRecords', 'tavernHelperScriptDedupeKey', 'getMessageRegexDepth', 'getEnabledRegexScripts', 'characterHasRegexScripts', 'getCharacterRegexScripts', 'substituteRecordFrontendMacros', 'substituteFrontendMacros', 'getActiveConv', 'getFrontendRpcCapabilities', 'hasFrontendCapability', 'assertFrontendRpcCapability'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
const macroFunctions = displayMacroFunctions({ legacy: true, regex: true }) + '\n' + ['collectMvuWorldBookEntries', 'lookupWorldInfoEntryContent', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds'].map(extract).join('\n');
const capabilities = html.slice(html.indexOf('var frontendRpcCapabilityMap ='), html.indexOf('var frontendBaseCapabilityNames ='));
const constants = html.slice(html.indexOf('var FRONTEND_L1_ABI_VERSION ='), html.indexOf('var frontendRpcCapabilityMap ='));
const server = http.createServer((req, res) => {
    const relative = new URL(req.url, 'http://localhost').pathname;
    if (relative.startsWith('/mobile/vendor/') && !relative.includes('..')) {
        const file = new URL('..' + relative, import.meta.url);
        if (fs.existsSync(file)) { res.setHeader('Content-Type', 'text/javascript'); res.end(fs.readFileSync(file)); return; }
    }
    if (relative.startsWith('/vendor/')) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + constants + '\n' + interpreter + '\n' + functions + '\n' + capabilities + '\n' + macroFunctions.replace(/<\/script/gi, '<\\/script') + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var recordFrontendRpcBindings = new WeakMap(); var recordFrontendRpcDrains = new WeakMap(); var recordFrontendWriteOwners = new WeakMap(); var recordFrontendWriteReady = new WeakMap(); var recordFrontendMountOwners = new WeakMap(); var recordFrontendMountJobs = new WeakMap();</script>'); });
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
    const result = await page.evaluate(async brokerOrigin => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message?.includes(code), 'Expected ' + code + ', got ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-frame-mount', confirmedEmpty: true, createInitialSnapshot: () => empty });
        window.FRONTEND_L2_ABI_VERSION = 'opentavern-l2-pinned-thirdparty@2';
        window.frontendFrameSources = Object.create(null); window.frontendMountedFrames = Object.create(null);
        window.frontendFrameTrust = Object.create(null); window.frontendAuthorizationRecords = Object.create(null);
        window.frontendRegexRemoteHtmlCache = Object.create(null); window.frontendViewportCollapsed = Object.create(null);
        window.frontendRuntimeListenerBound = false; window.frontendViewportResizeBound = false;
        window.state = new Proxy({}, { get() { throw Error('Old state read during mount'); } });
        window.backupAccessCoordinator = { write() { throw Error('Old writer coordinator'); } };
        function input() { return { ...empty, activeConvId: 'chat', conversationOrder: ['chat'],
            conversations: { chat: { id: 'chat', character: { name: 'Card' },
                stLocalVars: { local: 'must not be in initial variables' },
                mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 999 } } },
                messages: [{ id: 'first', role: 'assistant', content: '<JSONPatch>[{"op":"delta","path":"/score","value":2}]</JSONPatch>' },
                    { messageId: 'frame', role: 'assistant', content: '' }] } } }; }
        async function install(value) { app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); }
        const root = document.createElement('div'); document.body.appendChild(root);
        let sequence = 0;
        const caps = { 'variables.read': true, 'character.read': true, 'message.current.read': true };
        const results = new Map();
        window.addEventListener('message', event => { if (event.data?.mountResult) results.set(event.data.mountResult.id, event.data.mountResult); });
        async function prepare({ application = app, granted = caps, autorun = false, trusted = true, source, networkPolicy } = {}) {
            const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 1 })).items[0];
            const factory = await prepareRecordFrontendFrameFactory(view, row, { rewriteReplacement: createExplicitRegexRemoteHtmlRewriter(frontendRegexRemoteHtmlCache) }); await view.release();
            const id = ++sequence;
            source ??= '<script>var initial;try{initial=OpenTavernFrontend.getVariables();}catch(e){initial="denied";}OpenTavernFrontend.getCharacter().then(function(c){parent.postMessage({mountResult:{id:' + id + ',initial:initial,name:c.name}},"*");}).catch(function(e){parent.postMessage({mountResult:{id:' + id + ',initial:initial,error:e.message}},"*");});</script>';
            root.insertAdjacentHTML('beforeend', renderRecordFrontendFramePlaceholder(factory, source, application, { autorun }));
            const placeholder = root.lastElementChild, entry = frontendFrameSources[placeholder.dataset.otFrontendToken];
            if (trusted) {
                const auth = await createFrontendAuthorization(entry, granted, false, null, networkPolicy || null);
                const trust = { ...auth, capabilities: { ...granted }, executableSource: entry.source, executableScriptsCanonical: entry.pinnedCardScriptsCanonical };
                frontendFrameTrust[entry.trustKey] = trust; frontendAuthorizationRecords[trust.authKey] = trust;
            }
            return { id, entry, placeholder };
        }
        async function resultFor(id) { const start = performance.now(); while (!results.has(id)) { if (performance.now() - start > 5000) throw Error('Missing mounted card result'); await new Promise(resolve => setTimeout(resolve, 10)); } return results.get(id); }
        function cleanup(item) { detachRecordFrontendRpc(item.entry); if (item.entry.l3Port) { item.entry.l3Port.close(); item.entry.l3Port = null; } const frame = frontendMountedFrames[item.entry.token];
            if (frame) { const wrapper = frame.closest('.ot-frontend-frame-mounted, .ot-frontend-frame-autorun'); if (wrapper) wrapper.remove(); else frame.remove(); }
            item.placeholder.remove(); delete frontendMountedFrames[item.entry.token]; delete frontendFrameSources[item.entry.token]; }
        await install(input());
        const normal = await prepare(); const mounted = await mountFrontendFrames(root);
        check(mounted.length === 1 && mounted[0] instanceof HTMLIFrameElement, 'Record branch not installed');
        const reply = await resultFor(normal.id);
        check(reply.name === 'Card' && reply.initial.stat_data.score === 3 && !Object.hasOwn(reply.initial, 'local'), 'Wrong bootstrap variables ' + JSON.stringify(reply));
        check(app.status().activeLeases === 0, 'Mount kept read lease');
        check(mounted[0].sandbox.value === 'allow-scripts', 'Mount lost sandbox'); cleanup(normal);
        const l3 = await prepare({ granted: { ...caps, 'runtime.networked': true }, networkPolicy: {
            runtimeUrl: brokerOrigin + '/l3-runtime/', runtimeOrigin: brokerOrigin, targets: [brokerOrigin],
            quota: { maxRequests: 3, maxRequestBytes: 1024, maxResponseBytes: 4096, maxTotalResponseBytes: 8192, requestTimeoutMs: 5000 }
        }, source: '<script>var initial=OpenTavernFrontend.getVariables();OpenTavernFrontend.getCharacter().then(function(c){window["top"].postMessage({mountResult:{id:998,initial:initial,name:c.name,opaque:location.origin==="null"}},"*");});</script>' });
        await mountFrontendFrames(root); const l3Reply = await resultFor(998);
        check(l3Reply.name === 'Card' && l3Reply.initial.stat_data.score === 3 && l3Reply.opaque && l3.entry.l3Port, 'L3 record mount/port handshake');
        cleanup(l3);
        const stalled = await prepare({ granted: { ...caps, 'runtime.networked': true }, networkPolicy: {
            runtimeUrl: brokerOrigin + '/stall', runtimeOrigin: brokerOrigin, targets: [brokerOrigin], quota: { maxRequests: 3 }
        } });
        const loadAbort = new AbortController(), loading = mountRecordFrontendFrame(stalled.placeholder, stalled.entry, app, { signal: loadAbort.signal });
        while (!frontendMountedFrames[stalled.entry.token]) await new Promise(resolve => setTimeout(resolve, 1));
        loadAbort.abort(); await rejects(() => loading, 'AbortError');
        check(stalled.placeholder.isConnected && !frontendMountedFrames[stalled.entry.token] && !stalled.entry.l3Port && !recordFrontendRpcBindings.has(stalled.entry), 'Cancelled frame/port survived'); cleanup(stalled);
        const malformed = await prepare(); frontendFrameTrust[malformed.entry.trustKey].manifest.permissionSet = [];
        await rejects(() => mountRecordFrontendFrame(malformed.placeholder, malformed.entry, app), 'manifest mismatch'); cleanup(malformed);
        const unknown = await prepare({ trusted: false }); check((await mountFrontendFrames(root))[0] === null && !frontendMountedFrames[unknown.entry.token], 'Untrusted card mounted'); cleanup(unknown);
        const noMvu = input(); delete noMvu.conversations.chat.mvu; await install(noMvu);
        const deniedVariables = await prepare({ granted: { 'character.read': true } }); await mountFrontendFrames(root);
        const deniedResult = await resultFor(deniedVariables.id); check(deniedResult.name === 'Card' && deniedResult.initial === 'denied', 'Unnecessary MVU initialization'); cleanup(deniedVariables);
        const unprepared = await prepare(); await rejects(() => mountRecordFrontendFrame(unprepared.placeholder, unprepared.entry, app), 'RECORD_NORMALIZATION_REQUIRED');
        check(unprepared.placeholder.isConnected && !frontendMountedFrames[unprepared.entry.token] && app.status().activeLeases === 0, 'Failed mount left resources'); cleanup(unprepared);
        const auto = await prepare({ trusted: false, autorun: true }); await mountFrontendFrames(root);
        const autoReply = await resultFor(auto.id); check(autoReply.error && autoReply.initial === 'denied', 'Autorun inherited permission'); cleanup(auto);
        await install(input());
        const budget = await prepare(); await rejects(() => mountRecordFrontendFrame(budget.placeholder, budget.entry, app, { maxDocumentCodeUnits: 1 }), 'RECORD_READ_BUDGET'); cleanup(budget);
        // Hold acquisition while removing/revoking/changing the placeholder.
        let releaseGate; const gate = new Promise(resolve => releaseGate = resolve);
        const delayed = { status: () => app.status(), async acquireConversationView(options) { await gate; return app.acquireConversationView(options); } };
        const revoked = await prepare({ application: delayed }), pending = mountRecordFrontendFrame(revoked.placeholder, revoked.entry, delayed);
        check(pending === mountRecordFrontendFrame(revoked.placeholder, revoked.entry, delayed), 'Duplicate async mount');
        delete frontendAuthorizationRecords[frontendFrameTrust[revoked.entry.trustKey].authKey]; releaseGate();
        await rejects(() => pending, 'RECORD_STALE_VIEW'); cleanup(revoked); check(app.status().activeLeases === 0, 'Revoked preparation leaked');
        const cancelled = await prepare(), controller = new AbortController();
        const cancelling = mountRecordFrontendFrame(cancelled.placeholder, cancelled.entry, app, { signal: controller.signal }); controller.abort();
        await rejects(() => cancelling, 'AbortError'); cleanup(cancelled);
        const stale = await prepare(); app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision }); await app.flush();
        await rejects(() => mountRecordFrontendFrame(stale.placeholder, stale.entry, app), 'RECORD_STALE_VIEW'); cleanup(stale);
        const giant = input(); giant.conversations.chat.character.avatar = 'a'.repeat(700000); giant.conversations.chat.character.description = 'd'.repeat(700000);
        giant.conversations.chat.stLocalVars.local = 'v'.repeat(700000); giant.conversations.chat.messages[1].cot = 'c'.repeat(700000);
        giant.conversations.chat.messages[1].attachments = [{ data: 'x'.repeat(700000) }];
        giant.conversations.chat.mvu.current.stat_data.big = 'm'.repeat(700000);
        await install(giant);
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await idb(indexedDB.open('record-frame-mount')), payloads = await idb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const large = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && large.has(key[0])) { largeReads++; throw Error('Unneeded mount payload'); } return get.call(this, key); };
        try { const item = await prepare({ granted: { 'variables.read': true }, source: '<script>parent.postMessage({mountResult:{id:999,initial:OpenTavernFrontend.getVariables()}},"*");</script>' });
            await mountFrontendFrames(root); const got = await resultFor(999); check(got.initial.stat_data.score === 3 && !got.initial.local, 'Large bootstrap result'); cleanup(item); }
        finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0 && app.status().activeLeases === 0, 'Unneeded payload or retained mount lease');
        await app.close(); return { eagerRpcHandshake: true, bootstrapScore: reply.initial.stat_data.score, noMvuWithoutGrant: true, realL3Broker: true, largeReads };
    }, `http://127.0.0.1:${broker.address().port}`);
    console.log('Record frontend mount: actual factory, document/bootstrap, sandbox iframe, eager RPC, authorization and bounded variables passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); await new Promise(resolve => broker.close(resolve)); }

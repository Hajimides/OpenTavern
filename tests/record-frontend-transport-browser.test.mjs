import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
const functions = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines',
    'getMvuRuntimeState', 'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'getMvuDataForMessage', 'ensureMvuConversation',
    'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendRpcVariableData', 'getMessageDomId', 'readRecordFrontendRpcVariables', 'getFrontendRpcMessages', 'handleFrontendRpc', 'handleRecordFrontendReadRpc',
    'captureRecordFrontendTransportRequest', 'attachRecordFrontendRpc', 'detachRecordFrontendRpc', 'dispatchRecordFrontendRpc', 'frontendEntryForEvent', 'handleFrontendRuntimeMessage', 'handleFrontendRuntimeData', 'canonicalizeFrontendAuthorizationValue', 'sha256FrontendBytes', 'sha256FrontendText', 'createFrontendAuthorization', 'formatRecordFrontendMessage', 'includeRecordFrontendFormatScript', 'displayResourceLimit', 'createExplicitRegexRemoteHtmlRewriter', 'extractRegexRemoteHtmlLoadUrl', 'rewriteRegexRemoteHtmlReplacement', 'createExplicitMessageTagWidgetRenderer', 'applyMessageTagWidgetHtmlWithBudget', 'getMessageTagWidgetHtml', 'applyMessageTagWidgetHtml', 'decodeBase64Utf8', 'collectMessageTagWidgetsFromScripts', 'collectCharacterMessageTagWidgets', 'getCharacterTavernHelperScriptRecords', 'tavernHelperScriptDedupeKey', 'getMessageRegexDepth', 'getEnabledRegexScripts', 'characterHasRegexScripts', 'getCharacterRegexScripts', 'substituteRecordFrontendMacros', 'substituteFrontendMacros', 'getActiveConv', 'getFrontendRpcCapabilities', 'hasFrontendCapability', 'assertFrontendRpcCapability'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
const macroFunctions = displayMacroFunctions({ legacy: true, regex: true }) + '\n' + ['collectMvuWorldBookEntries', 'lookupWorldInfoEntryContent', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds'].map(extract).join('\n');
const capabilities = html.slice(html.indexOf('var frontendRpcCapabilityMap ='), html.indexOf('var frontendBaseCapabilityNames ='));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\n' + capabilities + '\n' + macroFunctions.replace(/<\/script/gi, '<\\/script') + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var recordFrontendRpcBindings = new WeakMap(); var recordFrontendRpcDrains = new WeakMap(); var recordFrontendWriteOwners = new WeakMap(); var recordFrontendWriteReady = new WeakMap();</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); page.on('pageerror', error => console.error(error)); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message?.includes(code), 'Expected ' + code + ', got ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-rpc-transport', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const value = { ...empty, activeConvId: 'chat', conversationOrder: ['chat'], settings: { userName: 'Reader' },
            conversations: { chat: { id: 'chat', character: { name: 'Card' }, mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 1 } } },
                messages: [{ id: 'm1', role: 'assistant', content: 'hello' }] } } };
        app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush();
        const initial = await app.acquireConversationView(), row = (await initial.messagePage({ conversationKey: 'chat' })).items[0], identity = await initial.readFrontendIdentity(row); await initial.release();
        window.frontendFrameSources = Object.create(null); window.frontendMountedFrames = Object.create(null);
        window.frontendFrameTrust = Object.create(null); window.frontendAuthorizationRecords = Object.create(null);
        window.frontendRegexRemoteHtmlCache = Object.create(null);
        window.state = new Proxy({}, { get() { throw Error('Old whole state read'); } });
        window.backupAccessCoordinator = { write() { throw Error('Old writer admission'); } };
        window.addEventListener('message', handleFrontendRuntimeMessage);
        async function makeFrame(token) {
            const frame = document.createElement('iframe'); frame.setAttribute('sandbox', 'allow-scripts');
            const script = 'addEventListener("message",function(e){if(e.data.testRequest)parent.postMessage(e.data.testRequest,"*");if(e.data.type==="ot-frontend-rpc-result")parent.postMessage({probeResult:e.data},"*");});';
            frame.srcdoc = '<script>' + script + '</script>';
            await new Promise(resolve => { frame.onload = resolve; document.body.appendChild(frame); });
            return frame;
        }
        const frame = await makeFrame('good');
        const caps = Object.fromEntries(Object.values(frontendRpcCapabilityMap).flat().map(key => [key, true]));
        const entry = { token: 'good', recordIdentity: identity, messageId: identity.messageDomId, source: '<p>card</p>', pinnedCardScriptsCanonical: '[]', trustKey: 'trust', runtimeLevel: 'L0', capabilities: caps };
        const auth = await createFrontendAuthorization(entry, caps, false, null, null);
        const trust = { ...auth, capabilities: caps, executableSource: entry.source, executableScriptsCanonical: entry.pinnedCardScriptsCanonical };
        frontendFrameTrust[entry.trustKey] = trust; frontendAuthorizationRecords[trust.authKey] = trust;
        frontendFrameSources.good = entry; frontendMountedFrames.good = frame;
        let acquired = 0;
        const counted = { status: () => app.status(), async acquireConversationView(options) { acquired++; return app.acquireConversationView(options); } };
        const detach = attachRecordFrontendRpc(entry, frame, counted);
        let serial = 0;
        const request = (method = 'getCharacter', arg) => ({ type: 'ot-frontend-rpc', token: 'good', id: 'r' + ++serial, method, args: [arg] });
        const transport = { source: frame.contentWindow, origin: 'null' };
        function roundtrip(message, sender = frame, timeout = 4000) {
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => { window.removeEventListener('message', receive); reject(Error('No RPC reply')); }, timeout);
                function receive(event) { if (event.source === sender.contentWindow && event.data?.probeResult?.id === message.id) {
                    clearTimeout(timer); window.removeEventListener('message', receive); resolve(event.data.probeResult);
                } }
                window.addEventListener('message', receive); sender.contentWindow.postMessage({ testRequest: message }, '*');
            });
        }
        let replies = 0;
        for (const [method, arg, expected] of [['getCharacter', undefined, { name: 'Card', avatar: '', description: '' }],
            ['getCurrentMessageId', undefined, 'm1'], ['getLastMessageId', undefined, 'm1'], ['getLastMessageIndex', undefined, 0],
            ['substituteMacros', '{{char}}/{{user}}', 'Card/Reader'], ['formatAsDisplayedMessage', '<content>hello</content>', 'hello']]) {
            const reply = await roundtrip(request(method, arg)); check(reply.ok && JSON.stringify(reply.result) === JSON.stringify(expected), 'Bad wire result ' + method + ' ' + JSON.stringify(reply)); replies++;
            check(app.status().activeLeases === 0, 'Reply before release');
        }
        for (const method of ['getChatMessages', 'getVariables', 'getContext', 'getTheme']) { check((await roundtrip(request(method))).ok, method); replies++; }
        const count = acquired;
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), { source: window, origin: 'null' }), 'source window');
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), { source: frame.contentWindow, origin: location.origin }), 'source window');
        const changed = request(); changed.token = 'wrong'; await rejects(() => dispatchRecordFrontendRpc(entry, changed, transport), 'RECORD_STALE_VIEW');
        const other = await makeFrame('imposter'); await rejects(() => roundtrip(request(), other, 100), 'No RPC reply'); other.remove();
        const capNames = trust.manifest.permissionSet; trust.manifest.permissionSet = [];
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'manifest capability'); trust.manifest.permissionSet = capNames;
        delete frontendAuthorizationRecords[trust.authKey]; await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'authorization'); frontendAuthorizationRecords[trust.authKey] = trust;
        entry.source = 'changed'; await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'RECORD_STALE_VIEW'); entry.source = trust.executableSource;
        check(!(await roundtrip(request('replaceVariables', { stat_data: {} }))).ok, 'Unsupported write admitted');
        await rejects(() => dispatchRecordFrontendRpc(entry, { ...request(), id: {} }, transport), 'TypeError');
        await rejects(() => dispatchRecordFrontendRpc(entry, request('substituteMacros', 'x'.repeat(2 * 1024 * 1024 + 1)), transport), 'RECORD_READ_BUDGET');
        await rejects(() => dispatchRecordFrontendRpc(entry, request('getChatMessages', { before: {} }), transport), 'TypeError');
        await rejects(() => dispatchRecordFrontendRpc(entry, request('getVariables', Array(201).fill(0)), transport), 'TypeError');
        check(acquired === count, 'Invalid request acquired storage');
        // Delay view acquisition to exercise request capture, revocation and admission bounds.
        detach(); let releaseGate;
        const gate = new Promise(resolve => releaseGate = resolve);
        let waiting = 0;
        const delayed = { status: () => app.status(), async acquireConversationView(options) { waiting++; await gate; return app.acquireConversationView(options); } };
        const detachDelayed = attachRecordFrontendRpc(entry, frame, delayed);
        const mutable = request('substituteMacros', '{{char}}');
        const mutableTransport = { ...transport };
        const captured = dispatchRecordFrontendRpc(entry, mutable, mutableTransport); mutableTransport.source = window; mutableTransport.origin = location.origin; mutable.args[0] = '{{user}}'; mutable.method = 'getTheme'; mutable.token = 'bad';
        await rejects(() => dispatchRecordFrontendRpc(entry, { ...request(), id: mutable.id }, transport), 'Duplicate');
        const queued = Array.from({ length: 7 }, () => dispatchRecordFrontendRpc(entry, request('getCurrentMessageId'), transport));
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'RECORD_BUSY');
        check(waiting === 8, 'Admission limit'); releaseGate(); check(await captured === 'Card', 'Request changed after await'); await Promise.all(queued); detachDelayed();
        // Actual dedicated MessagePort transport accepts only the installed port.
        attachRecordFrontendRpc(entry, frame, counted);
        detach(); // A stale disposer must not remove a replacement binding.
        const channel = new MessageChannel(); entry.runtimeLevel = 'L3'; entry.l3Port = channel.port1; trust.manifest.runtime.level = 'L3';
        channel.port1.onmessage = event => handleFrontendRuntimeData(entry, event.data, message => channel.port1.postMessage(message), { port: channel.port1 }); channel.port1.start();
        const portReply = new Promise(resolve => { channel.port2.onmessage = event => resolve(event.data); channel.port2.start(); }); channel.port2.postMessage(request());
        check((await portReply).result.name === 'Card', 'Port RPC failed'); replies++;
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'source port');
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), { port: channel.port2 }), 'source port');
        channel.port1.close(); channel.port2.close(); entry.l3Port = null; entry.runtimeLevel = 'L0'; trust.manifest.runtime.level = 'L0';
        detachRecordFrontendRpc(entry);
        let unblock, entered;
        const gate2 = new Promise(resolve => unblock = resolve), started = new Promise(resolve => entered = resolve);
        attachRecordFrontendRpc(entry, frame, { status: () => app.status(), async acquireConversationView(options) { entered(); await gate2; return app.acquireConversationView(options); } });
        const revoked = dispatchRecordFrontendRpc(entry, request(), transport); await started;
        delete frontendAuthorizationRecords[trust.authKey]; unblock(); await rejects(() => revoked, 'authorization'); check(app.status().activeLeases === 0, 'Revoked lease leaked');
        frontendAuthorizationRecords[trust.authKey] = trust; detachRecordFrontendRpc(entry);
        attachRecordFrontendRpc(entry, frame, counted);
        const cancelled = dispatchRecordFrontendRpc(entry, request(), transport);
        const drain = detachRecordFrontendRpc(entry);
        check(detachRecordFrontendRpc(entry) === drain, 'Repeated detach lost pending cleanup');
        await rejects(() => cancelled, 'AbortError'); await drain;
        check(app.status().activeLeases === 0 && !recordFrontendRpcDrains.has(entry), 'Detached lease leaked');
        attachRecordFrontendRpc(entry, frame, { status: () => app.status(), acquireConversationView({ signal }) {
            return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        } });
        const deadlineStart = performance.now();
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'AbortError');
        check(performance.now() - deadlineStart >= 4900 && recordFrontendRpcBindings.get(entry).active.size === 0, 'Request deadline or cleanup failed');
        detachRecordFrontendRpc(entry); attachRecordFrontendRpc(entry, frame, counted);
        const remove = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function(...args) { if (this.name === 'readers') throw new DOMException('injected lease release failure', 'QuotaExceededError'); return remove.apply(this, args); };
        try { await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.delete = remove; }
        check(app.status().pendingLeaseReleases === 1, 'Failed public lease not retained');
        await app.retryCleanup(); check(app.status().activeLeases === 0 && app.status().pendingLeaseReleases === 0, 'Failed lease not recoverable');
        detachRecordFrontendRpc(entry);
        attachRecordFrontendRpc(entry, frame, { status: () => app.status(), async acquireConversationView(options) {
            const view = await app.acquireConversationView(options);
            return { ...view, async release() { await view.release(); app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision }); await app.flush(); } };
        } });
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'RECORD_STALE_VIEW');
        detachRecordFrontendRpc(entry); attachRecordFrontendRpc(entry, frame, counted);
        app.enqueue([{ op: 'set', path: ['settings', 'userName'], value: 'Changed' }], { expectedRevision: app.status().revision }); await app.flush();
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'RECORD_STALE_VIEW');
        await new Promise(resolve => { frame.addEventListener('load', resolve, { once: true }); frame.srcdoc = '<p>New document</p>'; });
        check(!recordFrontendRpcBindings.has(entry), 'Navigated document kept application binding');
        await rejects(() => dispatchRecordFrontendRpc(entry, request(), transport), 'RECORD_STALE_VIEW');
        detachRecordFrontendRpc(entry); frame.remove(); delete frontendFrameSources.good; delete frontendMountedFrames.good;
        check(app.status().activeLeases === 0, 'Final lease leak'); await app.close();
        return { wireReplies: replies, sourceChecks: true, manifestRevocation: true, boundedAdmission: true, leases: 0 };
    });
    console.log('Record RPC transport: real sandbox frame and MessagePort, authorization, request capture, cancellation and leases passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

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
const functions = ['t', 'renderMsgAvatarHtml', 'renderAssistantNameAndAvatarHtml', 'renderCotBlock', 'renderMessageAttachments', 'resolvePublicCardAssetUrl', 'findPublicCardMetaByCharacter', 'escapeHtml','highlightDialogue','highlightDialogueInRenderedHtml','normalizeRenderedMessageLayout','sanitizeRenderedMessageHtml','isAssistantHtmlFenceLanguage','isFrontendHtmlDocument','looksLikeHtmlFragment','htmlWidgetNeedsScript','extractHtmlWidgetBody','sanitizeInlineWidgetHtml','splitAssistantMessageSegments','extractFrontendSource','getMessageDomId','sanitizeCardCss','scopeCssText','extractAndScopeStyles','displayResourceLimit','createExplicitMessageHtmlBudget','renderOptionsXml','renderAssistantMarkdownHtml','renderAssistantHtmlWidget','renderAssistantContent','prepareRecordConversationDisplay','refreshFrontendEntryDisplay','renderMessageBubbleShell','requestFrontendFrameTrust','revokeFrontendFrameTrust','createFrontendCapabilitySet','setFrontendViewportCollapsed','frontendL3NetworkBootstrap','escapeFrontendInlineScript','loadFrontendL2HostGlobalSources','loadFrontendPinnedHostScripts','loadFrontendPinnedHostScriptsFromBase','listFrontendVendorBaseCandidates','getFrontendBundledCompatBaseUrl','describeFrontendFetchError','loadFrontendNetworkAuditLog','renderRecordFrontendFramePlaceholder','getFrontendFrameMountTrust','cancelRecordFrontendMount','mountRecordFrontendFrame','installFrontendFrame','mountFrontendFrames','buildFrontendFrameDocument','frontendRuntimeBootstrap','stripFrontendRemoteResources','rewriteFrontendParentDocumentCompat','isViewportFrontend','decorateFrontendFrameMount','frontendNeedsHostComposerBridge','getFrontendViewportFrameHeightPx','applyFrontendViewportFrameHeight','bindFrontendViewportResize','isPlainObject','escapeHtml','hashFrontendText','tavernHelperScriptDedupeKey','getCharacterTavernHelperScriptRecords','tavernHelperScriptHasRemoteImport','isHostProtocolTavernHelperScript','frontendScriptByteLength','selectFrontendPinnedCardScripts','getCharacterRegexScripts','getRegexScriptReplacement','extractRegexRemoteHtmlLoadUrl','collectRegexRemoteHtmlUrlsFromText','collectCharacterRegexRemoteHtmlUrls','rewriteRegexRemoteHtmlReplacement','getMessageDomId','normalizeFrontendPinnedUrl','extractFrontendNetworkDomains','collectFrontendL3TargetOrigins','isFrontendL3PlatformAllowed','isFrontendLoopbackHost','getConfiguredFrontendL3RuntimeUrl','frontendTrustKey','createFrontendFrameToken','displayResourceLimit','stringifyFrontendScriptsWithBudget','createExplicitRegexRemoteHtmlRewriter','prepareRecordFrontendFrameFactory','buildFrontendFrameEntry','getFrontendRpcContext','renderFrontendFramePlaceholder','renderPreparedFrontendFramePlaceholder','isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines',
    'getMvuRuntimeState', 'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'getMvuDataForMessage', 'ensureMvuConversation',
    'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendRpcVariableData', 'getMessageDomId', 'readRecordFrontendRpcVariables', 'getFrontendRpcMessages', 'handleFrontendRpc', 'handleRecordFrontendReadRpc',
    'captureRecordFrontendTransportRequest', 'attachRecordFrontendRpc', 'detachRecordFrontendRpc', 'dispatchRecordFrontendRpc', 'frontendEntryForEvent', 'handleFrontendRuntimeMessage', 'handleFrontendRuntimeData', 'canonicalizeFrontendAuthorizationValue', 'sha256FrontendBytes', 'sha256FrontendText', 'createFrontendAuthorization', 'formatRecordFrontendMessage', 'includeRecordFrontendFormatScript', 'displayResourceLimit', 'createExplicitRegexRemoteHtmlRewriter', 'extractRegexRemoteHtmlLoadUrl', 'rewriteRegexRemoteHtmlReplacement', 'createExplicitMessageTagWidgetRenderer', 'applyMessageTagWidgetHtmlWithBudget', 'getMessageTagWidgetHtml', 'applyMessageTagWidgetHtml', 'decodeBase64Utf8', 'collectMessageTagWidgetsFromScripts', 'collectCharacterMessageTagWidgets', 'getCharacterTavernHelperScriptRecords', 'tavernHelperScriptDedupeKey', 'getMessageRegexDepth', 'getEnabledRegexScripts', 'characterHasRegexScripts', 'getCharacterRegexScripts', 'substituteRecordFrontendMacros', 'substituteFrontendMacros', 'getActiveConv', 'getFrontendRpcCapabilities', 'hasFrontendCapability', 'assertFrontendRpcCapability'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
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
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message?.includes(code), 'Expected ' + code + ', got ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-rich-pane', confirmedEmpty: true, createInitialSnapshot: () => empty });
        window.FRONTEND_L2_ABI_VERSION = 'opentavern-l2-pinned-thirdparty@2';
        window.frontendFrameSources = Object.create(null); window.frontendMountedFrames = Object.create(null);
        window.frontendFrameTrust = Object.create(null); window.frontendAuthorizationRecords = Object.create(null);
        window.frontendRegexRemoteHtmlCache = Object.create(null); window.frontendViewportCollapsed = Object.create(null);
        window.frontendRuntimeListenerBound = false; window.frontendViewportResizeBound = false;
        window.state = new Proxy({}, { get() { throw Error('Old state read during mount'); } });
        window.backupAccessCoordinator = { write() { throw Error('Old writer coordinator'); } };
        window.renderMessagesOnly = () => { throw Error('Legacy render invoked'); };
        window.showGlassConfirm = async () => ({ accepted: true, checks: {} }); window.showGlassAlert = async () => {};
        window.frontendVariableWriters = Object.create(null);
        window.i18n = { 'zh-CN': { cot_block_title: '思考过程', composer_image_source_user: '用户图片' }, en: { cot_block_title: 'Thinking', composer_image_source_user: 'User image' } };
        window.PUBLIC_CARDS = [{ name: 'Public', avatar: 'cards/public.png' }];
        const source = '<script>OpenTavernFrontend.getTheme().then(function(v){parent.postMessage({paneReady:getScriptId(),language:v.language},"*");});</script>';
        const content = '**Hello**\n\n<style>p{color:red}</style>text\n\n```html\n' + source + '\n```';
        const data = { ...empty, activeConvId: 'chat', conversationOrder: ['chat', 'other'], conversations: {
            chat: { id: 'chat', character: { name: 'Card', avatar: 'a'.repeat(700000), description: 'd'.repeat(700000) },
                stLocalVars: { unused: 'v'.repeat(700000) }, mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { giant: 'x'.repeat(700000) } } },
                messages: [{ id: 'm:1', role: 'assistant', stage: 'first', activeResponseVersion: 0, responseVersions: [{ id: 'v1', message: { id: 'm:1', role: 'assistant', stage: 'first', content }, linkedMessages: [] }], content, cot: 'c'.repeat(700000) }, { id: 'neighbor', role: 'user', content: 'neighbor text' }] },
            other: { id: 'other', character: { name: 'Other' }, messages: [{ id: 'user', role: 'user', content: '<b>plain</b>' }] }
        } };
        app.enqueue(Object.entries(data).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush();
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await idb(indexedDB.open('record-rich-pane')), payloads = await idb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const large = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && large.has(key[0])) { largeReads++; throw Error('Unneeded rich-pane payload'); } return get.call(this, key); };
        let pane; const preparations = [], errors = [], effects = [], ready = new Set();
        window.addEventListener('message', event => { if (event.data?.paneReady) ready.add(event.data.paneReady); });
        const controller = OpenTavernRecords.createRecordConversationController({ app, runMutation: work => work(), canMutate: () => true, planEdit: request => app.enqueueMessageEdit({ ...request, normalizeData: normalizeMvuData, applyContent: applyMvuContent }), planSwitch: request => app.enqueueResponseSwitch({ ...request, normalizeData: normalizeMvuData, applyContent: applyMvuContent }), onCommitted: receipt => effects.push(receipt.id), pageOptions: { limit: 5, maxBodyBytes: 4096 } });
        const container = document.createElement('section'); document.body.appendChild(container);
        pane = OpenTavernRecords.mountRecordConversationPane({ controller, container, onError: error => errors.push(error),
            prepareDisplay: input => { preparations.push(input.rows.map(row => row.index)); return prepareRecordConversationDisplay(input, app, { onRefresh: () => pane.refresh() }); },
            renderBody: ({ body }) => '<pre>' + escapeHtml(body.data.content || '') + '</pre>' });
        async function idle() { const start = performance.now(); while (container.getAttribute('aria-busy') === 'true' || controller.current().busy) { if (performance.now() - start > 10000) throw Error('Pane remained busy'); await new Promise(resolve => setTimeout(resolve, 10)); } }
        async function waitFor(test) { const start = performance.now(); while (!test()) { if (performance.now() - start > 6000) throw Error('Pane condition not reached: ' + JSON.stringify({ errors: errors.map(e => e.message), frames: Object.keys(frontendMountedFrames), entries: Object.keys(frontendFrameSources), pending: controller.current().pending, dom: container.textContent.slice(-1000) })); await new Promise(resolve => setTimeout(resolve, 10)); } }
        try {
            await pane.open('chat');
            check(container.querySelector('.msg-bubble strong')?.textContent === 'Hello', 'Actual markdown not rendered');
            check(container.querySelector('.ot-message').dataset.messageId === 'm_1', 'CSS scope ID not sanitized');
            check(container.querySelector('style')?.textContent.includes('m_1'), 'Explicit CSS scope missing');
            check(container.querySelector('.record-deferred-content'), 'Deferred field notice missing');
            check(Object.keys(frontendFrameSources).length === 1 && !container.querySelector('iframe'), 'Untrusted script mounted');
            const first = Object.values(frontendFrameSources)[0];
            container.querySelector('[data-action="frontend-trust"]').click(); await idle();
            await waitFor(() => Object.keys(frontendMountedFrames).length === 1 && ready.has(Object.keys(frontendMountedFrames)[0]));
            const allowed = Object.values(frontendFrameSources)[0], allowedFrame = frontendMountedFrames[allowed.token];
            check(allowed.token !== first.token && !frontendFrameSources[first.token], 'Grant refresh retained old entry');
            const firstNode = container.querySelector('.ot-message'), preparedBeforeHistory = preparations.length;
            container.querySelector('[data-action="record-history"]').click(); await idle();
            check(preparations.length === preparedBeforeHistory && container.querySelector('.ot-message') === firstNode && frontendMountedFrames[allowed.token] === allowedFrame,
                'Read-only history rebuilt the message window');
            container.querySelector('[data-mesid="1"] [data-action="record-edit"]').click(); await idle();
            check(JSON.stringify(preparations.at(-1)) === '[1]' && firstNode.isConnected && allowedFrame.isConnected && frontendMountedFrames[allowed.token] === allowedFrame,
                'Editing a neighbor reloaded the existing iframe');
            Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Cancel').click(); await idle();
            check(firstNode.isConnected && allowedFrame.isConnected && JSON.stringify(preparations.at(-1)) === '[1]', 'Cancelling a neighbor rebuilt unrelated rows');
            container.querySelector('[data-action="record-edit"]').click(); await idle();
            check(container.querySelector('textarea')?.value === content, 'Editor content changed');
            check(Object.keys(frontendFrameSources).length === 0 && !allowedFrame.isConnected && !recordFrontendRpcBindings.has(allowed), 'Editing did not unload frame');
            const textarea = container.querySelector('textarea'); textarea.value = content + '\n\nSaved'; textarea.dispatchEvent(new Event('input', { bubbles: true }));
            Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Save').click(); await idle();
            await waitFor(() => Object.keys(frontendMountedFrames).length === 1 && ready.has(Object.keys(frontendMountedFrames)[0]));
            check(effects.length === 1 && container.querySelector('.msg-bubble').textContent.includes('Saved'), 'Save did not refresh display');
            const saved = Object.values(frontendFrameSources)[0]; check(saved.recordIdentity !== allowed.recordIdentity, 'Saved frame reused old identity');
            await pane.open('other');
            check(Object.keys(frontendFrameSources).length === 0 && Object.keys(frontendMountedFrames).length === 0, 'Navigation kept frame registry');
            check(container.querySelector('.msg-bubble').textContent === '<b>plain</b>' && !container.querySelector('.msg-bubble b'), 'User message HTML not escaped');
            await pane.open('chat'); await waitFor(() => Object.keys(frontendMountedFrames).length === 1 && ready.has(Object.keys(frontendMountedFrames)[0]));
            const active = Object.values(frontendFrameSources)[0];
            await revokeFrontendFrameTrust(active.token); await idle();
            check(!Object.keys(frontendMountedFrames).length && container.querySelector('[data-action="frontend-trust"]'), 'Revocation used old render or auto-granted');
            await pane.close(); check(app.status().activeLeases === 0 && !Object.keys(frontendFrameSources).length, 'Close leaked display/view');
            check(!errors.length, 'Pane errors: ' + errors.map(e => e.message).join(';'));
            check(largeReads === 0, 'Unneeded large read');
        } finally { IDBObjectStore.prototype.get = get; raw.close(); }
        // Loading earlier rows retains iframe DOM identity; eviction releases
        // exactly the removed rows. Mount counters detect reloads despite a
        // superficially unchanged iframe element.
        const longMessages = Array.from({ length: 10 }, (_, index) => ({ id: 'long-' + index, role: 'assistant',
            content: index === 7 ? '```html\n' + source + '\n```' : 'plain ' + index }));
        longMessages[7].activeResponseVersion = 0;
        longMessages[7].responseVersions = Array.from({ length: 55 }, (_, index) => ({ id: 'history-' + index,
            message: { id: 'long-7', role: 'assistant', content: 'version ' + index }, linkedMessages: [] }));
        app.enqueue([{ op: 'set', path: ['conversations', 'long'], value: { id: 'long', character: { name: 'Card' }, mvu: { version: 1, initial: {}, current: {} }, messages: longMessages } }], { expectedRevision: app.status().revision }); await app.flush();
        const longController = OpenTavernRecords.createRecordConversationController({ app, runMutation: work => work(), canMutate: () => true, onCommitted: () => {}, pageOptions: { limit: 3 }, maxRows: 6 });
        const longContainer = document.createElement('section'); document.body.appendChild(longContainer);
        let longPane; const preparedPages = [], longErrors = [], localActions = [];
        longPane = OpenTavernRecords.mountRecordConversationPane({ controller: longController, container: longContainer,
            onError: error => longErrors.push(error.message), renderBody: () => '', onAction: ({ action }) => localActions.push(action),
            prepareDisplay: async input => {
                preparedPages.push(input.rows.map(row => row.index));
                const display = await prepareRecordConversationDisplay(input, app, { onRefresh: () => longPane.refresh() });
                return { ...display, renderFragments: args => ({ ...display.renderFragments(args), actionsHtml: '<button data-action="copy">Copy</button><button data-action="speak">Speak</button>' }) };
            } });
        const settled = async () => { while (longContainer.inert || longController.current().busy) await new Promise(resolve => setTimeout(resolve, 5)); };
        await longPane.open('long');
        longContainer.querySelector('[data-action="frontend-trust"]').click(); await settled();
        check(!longErrors.length, 'Long fixture grant failed: ' + longErrors.join(';'));
        const longEntry = Object.values(frontendFrameSources)[0], longFrame = frontendMountedFrames[longEntry.token], longNode = longFrame.closest('.ot-message');
        check(longFrame && longNode.dataset.mesid === '7', 'Long-history fixture did not mount');
        let reloads = 0; longFrame.addEventListener('load', () => reloads++);
        const beforeLocalActions = preparedPages.length;
        for (const action of ['copy', 'speak']) { longNode.querySelector('[data-action="' + action + '"]').click(); await settled(); }
        check(localActions.join(',') === 'copy,speak' && preparedPages.length === beforeLocalActions && longFrame.isConnected, 'Read-only actions rebuilt rows');
        longNode.querySelector('[data-action="record-history"]').click(); await settled();
        const historyPanel = longContainer.querySelector('[aria-label="Reply history"]');
        Array.from(historyPanel.querySelectorAll('button')).find(button => button.textContent === 'Next').click(); await settled();
        check(longController.current().history.offset === 50 && preparedPages.length === beforeLocalActions && longFrame.isConnected && reloads === 0, 'History pagination reloaded the window');
        Array.from(historyPanel.querySelectorAll('button')).find(button => button.textContent === 'Previous').click(); await settled();
        check(longController.current().history.offset === 0 && preparedPages.length === beforeLocalActions, 'Previous history page rebuilt messages');
        historyPanel.querySelector('.record-close').click();
        longContainer.querySelector('.record-history-controls button').click(); await settled();
        check(JSON.stringify(preparedPages.at(-1)) === '[4,5,6]', 'Earlier load prepared old rows again');
        check(longNode.isConnected && longFrame.isConnected && frontendMountedFrames[longEntry.token] === longFrame && reloads === 0,
            'Prepending earlier messages reloaded a retained iframe');
        longContainer.querySelector('.record-history-controls button').click(); await settled();
        check(!longNode.isConnected && !longFrame.isConnected && !frontendFrameSources[longEntry.token] && !recordFrontendRpcBindings.has(longEntry), 'Evicted row retained its frontend');
        check(!longErrors.length, 'Incremental history errors: ' + longErrors.join(';'));
        await longPane.close(); check(app.status().activeLeases === 0 && !Object.keys(frontendFrameSources).length, 'Incremental display leaked resources');
        // Budget failures and failures after registration both clean up.
        const view = await app.acquireConversationView(), rows = (await view.messagePage({ conversationKey: 'chat' })).items;
        await rejects(() => prepareRecordConversationDisplay({ view, rows }, app, { maxPreparedBytes: 100 }), 'RECORD_READ_BUDGET');
        check(!Object.keys(frontendFrameSources).length, 'Failed preparation leaked entries');
        await rejects(() => prepareRecordConversationDisplay({ view, rows, retainedResources: { bytes: 32 * 1024 * 1024, frames: 0 } }, app), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordConversationDisplay({ view, rows, retainedResources: { bytes: 0, frames: 64 } }, app), 'RECORD_READ_BUDGET');
        check(!Object.keys(frontendFrameSources).length, 'Retained-window budget failure leaked entries');
        const failingView = new Proxy({}, { get(_target, key) {
            if (key === 'readFrontendIdentity') return (...args) => {
                if (Object.keys(frontendFrameSources).length) throw Error('injected-after-registration');
                return view.readFrontendIdentity(...args);
            };
            return view[key];
        } });
        await rejects(() => prepareRecordConversationDisplay({ view: failingView, rows }, app), 'injected-after-registration');
        check(!Object.keys(frontendFrameSources).length, 'Failure after registration leaked entries'); await view.release();
        // Superseded preparation must dispose its registered entries before navigation completes.
        let entered, unblock, firstPreparation = true, staleDisplay;
        const started = new Promise(resolve => entered = resolve), gate = new Promise(resolve => unblock = resolve);
        const raceController = OpenTavernRecords.createRecordConversationController({ app, runMutation: work => work(), canMutate: () => true, planEdit: request => app.enqueueMessageEdit({ ...request, normalizeData: normalizeMvuData, applyContent: applyMvuContent }), planSwitch: request => app.enqueueResponseSwitch({ ...request, normalizeData: normalizeMvuData, applyContent: applyMvuContent }), onCommitted: () => {} });
        const raceContainer = document.createElement('section'); document.body.appendChild(raceContainer);
        const racePane = OpenTavernRecords.mountRecordConversationPane({ controller: raceController, container: raceContainer,
            prepareDisplay: async input => {
                const prepared = await prepareRecordConversationDisplay(input, app);
                if (firstPreparation) { firstPreparation = false; staleDisplay = prepared; entered(); await gate; }
                return prepared;
            }, renderBody: () => '' });
        const firstOpen = racePane.open('chat');
        const abortedOpen = rejects(() => firstOpen, 'AbortError');
        await started; const nextOpen = racePane.open('other'); unblock();
        await Promise.all([abortedOpen, nextOpen]);
        check(raceContainer.querySelector('.msg-bubble').textContent === '<b>plain</b>' && !Object.keys(frontendFrameSources).length, 'Superseded display survived navigation');
        await rejects(() => staleDisplay.mount(raceContainer), 'AbortError');
        await racePane.close(); check(app.status().activeLeases === 0, 'Racing navigation leaked lease');
        // Explicit display settings, actual header/reasoning/attachment renderers, and selected attachment fields.
        const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
        const mediaData = { ...empty, activeConvId: 'media', settings: { lang: 'en', showReplyAvatar: true, showCotEnabled: true, regexScriptsEnabled: true,
            regexScripts: [{ id: 'reasoning', findRegex: 'thought', replaceString: '<b>reasoned</b>', placement: [6], markdownOnly: true }] },
            characters: { card: { name: 'Card', avatar: image } }, conversations: { media: { id: 'media', character: { name: 'Card', avatar: 'ignored.png' }, messages: [
                { id: 'answer', role: 'assistant', content: 'thought', cot: 'thought', attachments: [
                    { type: 'audio', dataUrl: 'u'.repeat(700000) },
                    { type: 'image', dataUrl: image, url: 'u'.repeat(700000), source: 'comfyui', name: 'n'.repeat(700000), prompt: 'p'.repeat(700000) },
                    { type: 'image', url: image, name: '<label>', prompt: null }
                ] }, { id: 'user-media', role: 'user', content: 'user', attachments: [{ type: 'image', url: image }] }
            ] } }, conversationOrder: ['media'] };
        app.enqueue(Object.entries(mediaData).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush();
        const mediaView = await app.acquireConversationView(), mediaRows = (await mediaView.messagePage({ conversationKey: 'media' })).items;
        const mediaDb = await idb(indexedDB.open('record-rich-pane'));
        const mediaPayloads = await idb(mediaDb.transaction('payloads').objectStore('payloads').getAll());
        const mediaKeys = await idb(mediaDb.transaction('payloads').objectStore('payloads').getAllKeys());
        const forbiddenMedia = new Set(), promptKeys = new Set();
        for (let i = 0; i < mediaKeys.length; i++) if (mediaPayloads[i].bytes > 65536) {
            const chunk = await idb(mediaDb.transaction('chunks').objectStore('chunks').get([mediaKeys[i], 0]));
            const prefix = new TextDecoder().decode(chunk.slice(0, 12));
            if (/^["un]*[un]{4}/.test(prefix)) forbiddenMedia.add(mediaKeys[i]);
            if (prefix.includes('pppp')) promptKeys.add(mediaKeys[i]);
        }
        let captionChunks = 0, mediaDisplay; const captionChunkIndexes = new Set();
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && forbiddenMedia.has(key[0])) throw Error('Unused attachment payload read');
            if (this.name === 'chunks' && promptKeys.has(key[0])) { captionChunks++; captionChunkIndexes.add(key[1]); }
            return get.call(this, key);
        };
        try { mediaDisplay = await prepareRecordConversationDisplay({ view: mediaView, rows: mediaRows }, app); }
        finally { IDBObjectStore.prototype.get = get; mediaDb.close(); }
        check(forbiddenMedia.size >= 2 && captionChunks === 2 && captionChunkIndexes.size === 1 && captionChunkIndexes.has(0), 'Attachment caption was not read as a bounded prefix: ' + JSON.stringify({ forbidden: forbiddenMedia.size, promptKeys: promptKeys.size, captionChunks }));
        const parts = mediaDisplay.renderFragments({ row: mediaRows[0] }), host = document.createElement('div');
        host.innerHTML = parts.headerHtml + parts.cotHtml + parts.bubbleHtml;
        check(host.querySelector('.msg-avatar img')?.getAttribute('src') === image, 'Registered avatar priority lost');
        check(host.querySelector('.msg-cot summary')?.textContent === 'Thinking', 'Explicit display language ignored');
        check(host.querySelector('.msg-cot-content')?.textContent === '<b>reasoned</b>' && !host.querySelector('.msg-cot-content b'), 'Reasoning placement or escaping changed');
        check(host.querySelector('.msg-bubble').textContent.startsWith('thought'), 'Reasoning regex applied to body');
        check(host.querySelectorAll('.msg-attachment-image').length === 2, 'Image selection changed');
        check(host.querySelector('.msg-attachment-caption').textContent === 'ComfyUI · ' + 'p'.repeat(180), 'Caption prefix changed');
        const userParts = mediaDisplay.renderFragments({ row: mediaRows[1] });
        check(userParts.headerHtml === '' && userParts.cotHtml === '' && userParts.bubbleHtml.includes('User image'), 'User media header or label changed');
        await rejects(() => mediaView.readAttachments(mediaRows[0], { maxItems: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => mediaView.readAttachments(mediaRows[0], { maxBytes: 5 }), 'RECORD_READ_BUDGET');
        const another = await app.acquireConversationView();
        await rejects(() => another.readAttachments(mediaRows[0]), 'RECORD_FOREIGN_HANDLE'); await another.release();
        const abort = new AbortController(); abort.abort();
        await rejects(() => mediaView.readAttachments(mediaRows[0], { signal: abort.signal }), 'AbortError');
        await mediaDisplay.dispose(); await mediaView.release();
        app.enqueue([{ op: 'set', path: ['conversations', 'media', 'character'], value: { name: 'Public' } }], { expectedRevision: app.status().revision }); await app.flush();
        const publicView = await app.acquireConversationView(), publicRows = (await publicView.messagePage({ conversationKey: 'media' })).items;
        const publicDisplay = await prepareRecordConversationDisplay({ view: publicView, rows: publicRows }, app);
        check(publicDisplay.renderFragments({ row: publicRows[0] }).headerHtml.includes('cards/public.png'), 'Public avatar fallback missing');
        await publicDisplay.dispose(); await publicView.release();
        app.enqueue([{ op: 'set', path: ['settings', 'showReplyAvatar'], value: false }, { op: 'set', path: ['settings', 'showCotEnabled'], value: false }], { expectedRevision: app.status().revision }); await app.flush();
        const hiddenView = await app.acquireConversationView(), hiddenRows = (await hiddenView.messagePage({ conversationKey: 'media' })).items;
        const hiddenDisplay = await prepareRecordConversationDisplay({ view: hiddenView, rows: hiddenRows }, app);
        const hiddenParts = hiddenDisplay.renderFragments({ row: hiddenRows[0] });
        check(hiddenParts.headerHtml.includes('msg-sender-row--name-only') && !hiddenParts.headerHtml.includes('msg-avatar') && hiddenParts.cotHtml === '', 'Display switches ignored');
        await hiddenDisplay.dispose(); await hiddenView.release();
        await app.close(); return { mediaFragments: true, captionChunks, realMarkdown: true, grantAndRevokeRefresh: true, editAndNavigationCleanup: true, saves: effects.length, largeReads };
    }, `http://127.0.0.1:${broker.address().port}`);
    console.log('Record rich pane: actual renderer, scoped CSS, grant/revoke, edit/save identities, navigation and disposal passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); await new Promise(resolve => broker.close(resolve)); }

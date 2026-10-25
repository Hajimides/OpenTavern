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
    'formatRecordFrontendMessage', 'includeRecordFrontendFormatScript', 'displayResourceLimit', 'createExplicitRegexRemoteHtmlRewriter', 'extractRegexRemoteHtmlLoadUrl', 'rewriteRegexRemoteHtmlReplacement', 'createExplicitMessageTagWidgetRenderer', 'applyMessageTagWidgetHtmlWithBudget', 'getMessageTagWidgetHtml', 'applyMessageTagWidgetHtml', 'decodeBase64Utf8', 'collectMessageTagWidgetsFromScripts', 'collectCharacterMessageTagWidgets', 'getCharacterTavernHelperScriptRecords', 'tavernHelperScriptDedupeKey', 'getMessageRegexDepth', 'getEnabledRegexScripts', 'characterHasRegexScripts', 'getCharacterRegexScripts', 'substituteRecordFrontendMacros', 'substituteFrontendMacros', 'getActiveConv', 'getFrontendRpcCapabilities', 'hasFrontendCapability', 'assertFrontendRpcCapability'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
const macroFunctions = displayMacroFunctions({ legacy: true, regex: true }) + '\n' + ['collectMvuWorldBookEntries', 'lookupWorldInfoEntryContent', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds'].map(extract).join('\n');
const capabilities = html.slice(html.indexOf('var frontendRpcCapabilityMap ='), html.indexOf('var frontendBaseCapabilityNames ='));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\n' + capabilities + '\n' + macroFunctions.replace(/<\/script/gi, '<\\/script') + '\nvar MVU_CHECKPOINT_INTERVAL = 100;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); page.on('pageerror', error => console.error(error)); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message?.includes(code), 'Expected ' + code + ', got ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-rpc-format', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const mvu = score => ({ version: 1, initial: { stat_data: { score } }, current: { stat_data: { score } } });
        const rule = (findRegex, replaceString, extra = {}) => ({ findRegex, replaceString, placement: [2], ...extra });
        const url = 'https://example.invalid/format-widget', load = "$('body').load('" + url + "')";
        function input() {
            const card = name => ({ name, regexScriptsEnabled: true, extensions: { regex_scripts: [
                rule('CARD', '{{char}}/{{user}}'), rule('MACRO', '{{getvar::local}}|{{get_message_variable::stat_data.score}}'),
                rule('WORLD', '<%- await getwi(null, "Book") %>'), rule('REMOTE', load),
                rule('/<tile>(.*?)<\\/tile>/g', ''), rule('RANDOM', '{{random::a::b}}/{{pick::c::d}}'),
                rule('DEPTH', 'near', { maxDepth: 0 }), rule('DEPTH', 'far', { minDepth: 1 }),
                rule('EDIT', 'edited', { runOnEdit: true }), rule('USER', 'wrong placement', { placement: [1] }),
                rule('PROMPT', 'wrong phase', { promptOnly: true }), rule('INVALID[', 'invalid'),
                rule('/(A)(B)?/g', '$2:$1:{{match}}', { trimStrings: ['A'] })
            ], tavern_helper: { scripts: [{ id: 'tile', name: 'tile', content: 'const HTML_B64 = "' + btoa('<h1>' + name + '</h1><script>var PLAYER_NAMES = null;</script>') + '"; /<tile>(.*?)<\\/tile>/' }] } } });
            return { ...empty, activeConvId: 'active', settings: { userName: 'Reader', regexScriptsEnabled: true,
                regexScripts: [rule('GLOBAL', 'PRESET')], sillyTavernPreset: { regexScriptsEnabled: true, regexScripts: [rule('PRESET', 'CARD')] } },
                conversations: { frame: { id: 'frame', character: card('Frame'), stLocalVars: { local: 'frame local' }, mvu: mvu(1),
                    messages: [{ id: 'm0', role: 'assistant', speaker: 'Other', content: 'body' }, { id: 'm1', role: 'user', content: 'tail' }] },
                    active: { id: 'active', character: card('Active'), stLocalVars: { local: 'active local' }, mvu: mvu(30), worldBookIds: ['book'], messages: [] } },
                conversationOrder: ['frame', 'active'], worldBooks: { book: { entries: [{ comment: 'Book', content: 'world {{char}} {{get_message_variable::stat_data.score}}' }] } }, worldBookOrder: ['book'] };
        }
        const cases = [];
        function add(name, edit = () => {}, index = 0) { const value = input(); edit(value); cases.push({ name, value, index }); }
        add('active-frame'); add('frame-is-active', v => v.activeConvId = 'frame'); add('no-active', v => v.activeConvId = null);
        add('edited', v => v.conversations.frame.messages[0].editedAt = 1);
        add('latest-user-fixed-ai', () => {}, 1);
        add('dom-collision', v => { v.conversations.frame.messages[0].id = 'a.b'; v.conversations.frame.messages[1].id = 'a_b'; v.conversations.frame.messages[0].editedAt = 1; }, 1);
        add('system-collision', v => { v.conversations.frame.messages[0] = { id: 'm1', role: 'system' }; }, 1);
        function group(v) { const c = v.conversations.frame; c.group = { activeSpeakerName: 'Other', members: [{ order: 0, character: c.character }, { order: 1, character: { ...structuredClone(c.character), name: 'Other' } }] }; }
        add('group-with-conv-card', group);
        add('group-active', v => { group(v); v.conversations.frame.character = null; });
        add('group-next', v => { group(v); const c = v.conversations.frame; c.character = null; c._nextGroupSpeaker = 'Frame'; });
        add('group-last', v => { group(v); const c = v.conversations.frame; c.character = null; c.group.activeSpeakerName = ''; });
        add('group-muted', v => { group(v); const c = v.conversations.frame; c.character = null; c.group.members[1].muted = true; });
        add('group-all-muted', v => { group(v); const c = v.conversations.frame; c.character = null; c.group.members.forEach(m => m.muted = true); });
        add('active-no-mvu', v => delete v.conversations.active.mvu);
        add('preset-library', v => { v.settings.sillyTavernPresetLibrary = { version: 1, activeId: 'custom', items: [{ id: 'custom', preset: v.settings.sillyTavernPreset }] }; });
        add('no-card', v => v.conversations.frame.character = null);
        add('no-regex', v => { v.settings.regexScriptsEnabled = false; v.settings.sillyTavernPreset.regexScriptsEnabled = false; v.conversations.frame.character.regexScriptsEnabled = false; delete v.conversations.active.mvu; });
        const texts = ['CARD', 'GLOBAL', 'MACRO', 'WORLD', 'REMOTE', '<tile>A,B,$&</tile>', 'RANDOM', 'DEPTH EDIT USER PROMPT', 'AB A',
            '<content> hello\r\nworld </content><UpdateVariable>remove</UpdateVariable>', '<StatusPlaceHolder/>', ''];
        async function install(value) { app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); }
        async function open(index = 0) { const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'frame', before: index + 1, limit: 1, maxBodyBytes: 1 })).items[0];
            const identity = await view.readFrontendIdentity(row); return { view, entry: { token: 'format', recordIdentity: identity, messageId: identity.messageDomId, capabilities: { 'display.format': true } } }; }
        const request = text => ({ method: 'formatAsDisplayedMessage', args: [text] });
        window.frontendRegexRemoteHtmlCache = { [url]: '<h2>cached {{char}}</h2>' };
        window.getActiveSillyTavernPreset = () => state.settings.sillyTavernPresetLibrary?.items[0].preset || state.settings.sillyTavernPreset;
        let comparisons = 0, calls = 0; const random = Math.random; Math.random = () => (++calls % 2 ? 0.1 : 0.8);
        for (const { name, value, index } of cases) {
            await install(value); const { view, entry } = await open(index);
            for (const text of texts) {
                window.state = structuredClone(value); calls = 0;
                const legacy = { convId: 'frame', messageId: entry.messageId }, ctx = getFrontendRpcContext(legacy);
                const expected = formatMessage(text, { conv: ctx.conv, character: ctx.character, msg: getFrontendRpcMessage(legacy, ctx.conv), forPrompt: false, processingPhase: 'display', sourcePlacement: 'AI_OUTPUT' });
                const expectedCalls = calls; calls = 0;
                window.state = new Proxy({}, { get() { throw Error('Implicit global state'); } });
                const actual = await handleRecordFrontendReadRpc(view, entry, request(text));
                check(actual === expected, 'Format mismatch ' + name + ' ' + text + '\n' + JSON.stringify({ actual, expected }));
                check(calls === expectedCalls, 'Repeated random expansion'); comparisons++;
            }
            await view.release();
        }
        Math.random = random;
        const simple = input(); simple.settings.regexScriptsEnabled = false; simple.settings.sillyTavernPreset.regexScriptsEnabled = false;
        simple.conversations.frame.character.regexScriptsEnabled = false;
        await install(simple); const boundary = await open();
        check(await handleRecordFrontendReadRpc(boundary.view, boundary.entry, request('abc'), { format: { maxOutputCodeUnits: 3 }, maxOutputBytes: 5, macros: { maxBytes: 1 } }) === 'abc', 'Exact output boundary or unneeded macro read');
        await rejects(() => handleRecordFrontendReadRpc(boundary.view, boundary.entry, request('abcd'), { format: { maxOutputCodeUnits: 3 } }), 'RECORD_READ_BUDGET');
        await boundary.view.release();

        const value = input(); await install(value); const { view, entry } = await open();
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { format: { maxInputCodeUnits: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { format: { maxOutputCodeUnits: 4 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { format: { maxPreparedBytes: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { format: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { format: { maxMetadataBytes: 1 } }), 'RECORD_READ_BUDGET');
        for (const key of ['context', 'regex', 'widgets']) await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { format: { [key]: { maxBytes: 1 } } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('AB A'), { format: { maxReplacementSteps: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { maxOutputBytes: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('WORLD'), { worldInfo: { maxContentBytes: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { macros: { maxBytes: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD'), { format: { maxOutputCodeUnits: 0 } }), 'RangeError');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request({})), 'TypeError');
        const opts = { format: { regex: { maxBytes: 100000 } } }, mutable = request('REMOTE');
        const pending = handleRecordFrontendReadRpc(view, entry, mutable, opts);
        mutable.args[0] = 'CARD'; opts.format.regex.maxBytes = 1; frontendRegexRemoteHtmlCache[url] = 'changed';
        await rejects(() => view.release(), 'RECORD_BUSY'); check((await pending).includes('cached Frame'), 'Request/cache not captured');
        const controller = new AbortController(), aborted = handleRecordFrontendReadRpc(view, entry, request('CARD'), { signal: controller.signal }); controller.abort();
        await rejects(() => aborted, 'AbortError');
        const revoked = handleRecordFrontendReadRpc(view, entry, request('CARD')); entry.runtimeStopped = true;
        await rejects(() => revoked, 'stopped'); entry.runtimeStopped = false;
        await view.release(); await rejects(() => handleRecordFrontendReadRpc(view, entry, request('CARD')), 'RECORD_CLOSED');
        const denied = { ...entry, capabilities: {} };
        await rejects(() => handleRecordFrontendReadRpc({ readFrontendRpc() { throw Error('Read before authorization'); } }, denied, request('CARD')), 'capability denied');
        const large = input(), giant = 'unrequested'.repeat(60000);
        for (const c of Object.values(large.conversations)) { c.character.avatar = giant; c.character.description = giant; }
        large.conversations.frame.messages[0].content = giant; large.conversations.frame.messages[0].cot = giant;
        large.conversations.frame.messages[0].attachments = [{ data: giant }]; large.conversations.frame.messages[0].responseVersions = [{ message: { content: giant } }];
        large.conversations.frame.mvu.current.stat_data.unneeded = giant;
        large.conversations.frame.group = { members: [{ character: { name: giant } }, { character: { name: giant } }] };
        large.conversations.frame.character.extensions.regex_scripts.push(rule('ignored', giant, { placement: [1] }));
        await install(large);
        const staleView = await app.acquireConversationView();
        await rejects(() => handleRecordFrontendReadRpc(staleView, entry, request('CARD')), 'RECORD_STALE_VIEW'); await staleView.release();
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await idb(indexedDB.open('record-rpc-format')), payloads = await idb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const big = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && big.has(key[0])) { largeReads++; throw Error('Unrequested format payload'); } return get.call(this, key); };
        try { const opened = await open(); check(await handleRecordFrontendReadRpc(opened.view, opened.entry, request('MACRO')) === 'active local|30', 'Active macro source'); await opened.view.release(); }
        finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0 && app.status().activeLeases === 0, 'Unexpected read or leaked lease'); await app.close();
        return { cases: cases.length, texts: texts.length, comparisons, largeReads };
    });
    console.log('Record format RPC: legacy formatting parity, resources, budgets, authorization and lifecycle passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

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
    'formatRecordFrontendMessage', 'includeRecordFrontendFormatScript', 'substituteRecordFrontendMacros', 'substituteFrontendMacros', 'getActiveConv', 'getFrontendRpcCapabilities', 'hasFrontendCapability', 'assertFrontendRpcCapability'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
const macroFunctions = displayMacroFunctions({ legacy: true }) + '\n' + ['collectMvuWorldBookEntries', 'lookupWorldInfoEntryContent', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds'].map(extract).join('\n');
const capabilities = html.slice(html.indexOf('var frontendRpcCapabilityMap ='), html.indexOf('var frontendBaseCapabilityNames ='));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\n' + capabilities + '\n' + macroFunctions.replace(/<\/script/gi, '<\\/script') + '\nvar MVU_CHECKPOINT_INTERVAL = 100;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message?.includes(code), 'Expected ' + code + ', got ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-rpc-macros', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const data = score => ({ stat_data: { score }, display_data: {}, schema: {}, initialized_lorebooks: {} });
        const delta = '<JSONPatch>[{"op":"delta","path":"/score","value":2}]</JSONPatch>';
        function input() {
            const make = (id, name, score) => ({ id, character: { name, system_prompt: name + ' prompt', post_history_instructions: name + ' jail',
                authorsNote: name + ' char note', depth_prompt: { prompt: name + ' depth' } }, authorsNote: { text: name + ' note' },
                stLocalVars: { local: name + ' local', which: 'Book', value: '{{get_message_variable::stat_data.score}}' },
                worldBookIds: [id + '-book'], mvu: { version: 1, initial: data(score), current: data(score + 10) },
                messages: [{ id: id + '-message', role: 'assistant', content: delta }] });
            return { ...empty, settings: { userName: 'Reader', userDescription: 'Persona', authorsNote: { text: 'Default note' } },
                conversations: { frame: make('frame', 'Frame', 1), active: make('active', 'Active', 20) },
                conversationOrder: ['frame', 'active'], activeConvId: 'active', worldBooks: {
                    'frame-book': { entries: [{ comment: 'Book', content: 'WRONG frame book' }] },
                    'active-book': { entries: [{ comment: 'Book', content: 'Active book {{char}} {{random::x::y}} {{get_message_variable::stat_data.score}}' },
                        { comment: 'Nested', content: '<%= getvar("stat_data.score") %>|<%- await getwi(null, "Book") %>' }] }
                }, worldBookOrder: ['frame-book', 'active-book'] };
        }
        const texts = [ '', '{{char}}|{{user}}|{{persona}}', '{{charPrompt}}|{{charJailbreak}}|{{authorsNote}}|{{charDepthPrompt}}|{{charAuthorsNote}}',
            '{{getvar::local}}|{{getvar::stat_data.score}}|{{get_message_variable::stat_data.score}}',
            '{{setvar::local::changed}}{{getvar::local}}|{{lastMessage}}|{{lastUserMessage}}',
            '{{random::red::blue}}|{{pick::one::two}}|{{pick::one::two}}',
            '<% if (getvar("stat_data.score") > 10) { %>active<% } else { %>frame<% } %>',
            '<%- await getwi(null, "{{getvar::which}}") %>', '<%- await getwi(null, "Nested") %>',
            '<% if (getvar("stat_data.score") < 0) { %><%- await getwi(null, "Book") %><% } else { %>No lookup<% } %>',
            '{{unknown::value}}|{{getvar::value}}' ];
        const cases = [];
        function add(name, edit = () => {}, seed = '') { const value = input(); edit(value); cases.push({ name, value, seed }); }
        add('different-active-frame'); add('frame-is-active', v => v.activeConvId = 'frame');
        add('no-active', v => v.activeConvId = null); add('missing-active', v => v.activeConvId = 'missing');
        add('active-without-mvu', v => delete v.conversations.active.mvu);
        add('frame-without-id', v => delete v.conversations.frame.messages[0].id);
        add('seeded-pick', () => {}, 'seed-1');
        add('global-overrides', v => { v.settings.systemPrompt = 'Global prompt'; v.settings.postHistoryInstructions = 'Global jail'; });
        add('active-group-prompt', v => { const c = v.conversations.active; c.group = { activeSpeakerName: 'Other', members: [{ character: c.character }, { character: { name: 'Other', system_prompt: 'Other prompt' } }] }; });
        async function install(value) { app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); }
        async function open() { const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'frame', limit: 1, maxBodyBytes: 1 })).items[0];
            const identity = await view.readFrontendIdentity(row); return { view, entry: { token: 'macro', recordIdentity: identity, messageId: identity.messageDomId, capabilities: { 'macros.substitute': true } } }; }
        let comparisons = 0, randomCalls = 0;
        const random = Math.random; Math.random = () => { randomCalls++; return randomCalls % 2 ? 0.1 : 0.8; };
        window.getActiveSillyTavernPreset = () => ({});
        for (const { name, value, seed } of cases) {
            await install(value); const { view, entry } = await open(); window.activePromptAssemblySeed = seed;
            const oldEntry = { convId: 'frame', messageId: entry.messageId };
            for (const text of texts) {
                window.state = structuredClone(value); randomCalls = 0;
                const expected = substituteFrontendMacros(text, oldEntry), expectedRandom = randomCalls;
                window.state = new Proxy({}, { get() { throw Error('Implicit state'); } }); randomCalls = 0;
                const actual = await handleRecordFrontendReadRpc(view, entry, { method: 'substituteMacros', args: [text] });
                check(actual === expected, 'Macro mismatch ' + name + ' ' + text + '\n' + JSON.stringify({ actual, expected }));
                check(randomCalls === expectedRandom, 'Random/pick expanded again ' + name); comparisons++;
            }
            await view.release();
        }
        Math.random = random; window.activePromptAssemblySeed = '';
        const value = input(); await install(value); const { view, entry } = await open();
        const request = { method: 'substituteMacros', args: ['{{char}}|{{user}}'] };
        check(await handleRecordFrontendReadRpc(view, entry, request, { maxMacroOutputCodeUnits: 12 }) === 'Frame|Reader', 'Exact macro budget');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request, { maxMacroOutputCodeUnits: 11 }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request, { maxMacroInputCodeUnits: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request, { maxMacroOutputCodeUnits: 0 }), 'RangeError');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, { method: 'substituteMacros', args: [{}] }), 'TypeError');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request, { macros: { maxBytes: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, { method: 'substituteMacros', args: ['<%- await getwi(null, "Book") %>'] }, { worldInfo: { maxContentBytes: 1 } }), 'RECORD_READ_BUDGET');
        check(await handleRecordFrontendReadRpc(view, entry, { method: 'substituteMacros', args: [texts[9]] }, { worldInfo: { maxFingerprintBytes: 1 } }) === 'No lookup', 'Inactive branch queried world info');
        const mutable = { method: 'substituteMacros', args: ['{{char}}'] }, opts = { macros: { maxBytes: 100000 } };
        const pending = handleRecordFrontendReadRpc(view, entry, mutable, opts); mutable.args[0] = '{{user}}'; opts.macros.maxBytes = 1;
        await rejects(() => view.release(), 'RECORD_BUSY'); check(await pending === 'Frame', 'Macro request not captured');
        const denied = { ...entry, capabilities: {} }, poisonedView = new Proxy({}, { get() { throw Error('Read before capability'); } });
        await rejects(() => handleRecordFrontendReadRpc(poisonedView, denied, request), 'capability denied');
        const revoked = handleRecordFrontendReadRpc(view, entry, request); entry.capabilities['macros.substitute'] = false;
        await rejects(() => revoked, 'capability denied'); entry.capabilities['macros.substitute'] = true;
        const cancel = new AbortController(); cancel.abort(); await rejects(() => handleRecordFrontendReadRpc(view, entry, request, { signal: cancel.signal }), 'AbortError');
        app.enqueue([{ op: 'set', path: ['conversations', 'active', 'character', 'system_prompt'], value: 'changed prompt' }], { expectedRevision: app.status().revision }); await app.flush();
        check(await handleRecordFrontendReadRpc(view, entry, { method: 'substituteMacros', args: ['{{charPrompt}}'] }) === 'Active prompt', 'Pinned active macro sources drifted');
        const fresh = await open(); await rejects(() => handleRecordFrontendReadRpc(fresh.view, entry, request), 'RECORD_STALE_VIEW'); await fresh.view.release(); await view.release();
        await rejects(() => handleRecordFrontendReadRpc(view, entry, request), 'RECORD_CLOSED');
        const large = input(), giant = 'unrequested'.repeat(60000);
        large.conversations.frame.character.avatar = giant; large.conversations.frame.character.description = giant;
        large.conversations.active.character.avatar = giant; large.conversations.active.character.description = giant;
        large.conversations.frame.messages[0].cot = giant; large.conversations.frame.messages[0].attachments = [{ data: giant }];
        large.conversations.active.messages[0].content = giant;
        large.conversations.active.messages[0].responseVersions = [{ message: { content: giant } }];
        large.worldBooks['frame-book'].entries[0].content = giant;
        await install(large);
        const requestIdb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await requestIdb(indexedDB.open('record-rpc-macros'));
        const payloads = await requestIdb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await requestIdb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const bigIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && bigIds.has(key[0])) { largeReads++; throw Error('Unrequested macro payload'); } return get.call(this, key); };
        try {
            const opened = await open();
            const actual = await handleRecordFrontendReadRpc(opened.view, opened.entry, { method: 'substituteMacros', args: ['{{char}}|<%- await getwi(null, "Book") %>'] });
            check(actual === 'Frame|Active book {{char}} {{random::x::y}} 30', 'Active world info source changed');
            await opened.view.release();
        } finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0, 'Unrelated macro payload read');
        check(app.status().activeLeases === 0, 'Macro view leak'); await app.close();
        return { cases: cases.length, texts: texts.length, comparisons, onceOnlyRandom: true, activeAndFrameSeparated: true, largeReads };
    });
    console.log('Record macro RPC: actual old two-pass semantics, active/frame separation, world info, random, budgets and lifecycle passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

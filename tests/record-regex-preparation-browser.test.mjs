import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { displayMacroFunctions } from './helpers/display-macro-functions.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) { const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name); return html.slice(start, html.indexOf('\nfunction ', start + 1)); }
const legacy = ['collectMvuWorldBookEntries', 'lookupWorldInfoEntryContent', 'getConversationCharacters', 'passesConversationCharacterFilter',
    'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId',
    'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'getEnabledRegexScripts', 'getCharacterRegexScripts', 'characterHasRegexScripts'].map(extract).join('\n');
const rule = (id, replacement, extra = {}) => ({ id, findRegex: 'hello', replaceString: replacement, placement: [2], ...extra });
function fixture() {
    const data = { stat_data: { score: 7 } };
    return { conversations: { chat: { id: 'chat', title: 'Chat', character: { name: 'Card' }, worldBookIds: ['book'],
        messages: [{ id: 'm0', role: 'assistant', content: 'hello' }], stLocalVars: { which: 'World A' }, mvu: { version: 1, initial: data, current: data } } },
        conversationOrder: ['chat'], activeConvId: 'chat', characters: {}, worldBookOrder: [],
        worldBooks: { book: { entries: [{ comment: 'World A', content: 'A content' }, { comment: 'World B', content: 'B content' }] } },
        settings: { userName: 'Reader', regexScriptsEnabled: true, regexScripts: [
            rule('dynamic', '{{char}}|{{random::red::blue}}|<%- await getwi(null, "{{getvar::which}}") %>', { runOnEdit: true }),
            rule('nomatch', '{{random::x::y}}', { findRegex: 'does-not-match' }),
            rule('invalid', '{{random::x::y}}', { findRegex: '[' }),
            rule('disabled', '{{random::x::y}}', { disabled: true }),
            rule('prompt', 'Prompt <%= getvar("stat_data.score") %>', { promptOnly: true }),
            rule('depth', 'Too deep', { minDepth: 5 })
        ] } };
}
const cases = [];
function add(name, change = () => {}, processingPhase = 'display') {
    const input = fixture(); change(input); let randomCalls = 0;
    const runtime = { state: structuredClone(input), structuredClone, console: { warn() {} }, activePromptAssemblySeed: '',
        Math: Object.assign(Object.create(Math), { random: () => { randomCalls++; return randomCalls % 2 ? 0.1 : 0.8; } }),
        getActiveConv: () => runtime.state.conversations.chat, getActiveSillyTavernPreset: () => ({}), getMessageTagWidgetHtml: () => '',
        rewriteRegexRemoteHtmlReplacement: text => text };
    vm.createContext(runtime); vm.runInContext(displayMacroFunctions({ legacy: true, regex: true }) + legacy, runtime);
    const conv = runtime.state.conversations.chat;
    const expected = runtime.formatMessage('hello', { conv, msg: conv.messages[0], depth: conv.messages.length - 1, processingPhase, forPrompt: processingPhase === 'prompt' });
    cases.push({ name, input, expected, randomCalls, processingPhase });
}
add('dynamic-name-and-once-only-random');
add('edited-message', s => { s.conversations.chat.messages[0].editedAt = 123; });
add('prompt-phase', () => {}, 'prompt');
add('user-placement', s => { s.conversations.chat.messages[0].role = 'user'; s.settings.regexScripts[0].placement = [1]; });
add('exact-depth', s => { s.conversations.chat.messages.push({ id: 'm1', role: 'user', content: 'later' }); s.settings.regexScripts[0].maxDepth = 0; });
add('inactive-template-branch', s => { s.settings.regexScripts = [rule('branch', '<% if (getvar("stat_data.score") < 0) { %><%- await getwi(null, "World B") %><% } else { %>No lookup<% } %>')]; });
add('no-rules', s => { s.settings.regexScriptsEnabled = false; });
add('invalid-rules-only', s => { s.settings.regexScripts = [rule('invalid', '{{random::x::y}}', { findRegex: '[' })]; });
add('world-content-not-reprocessed-by-st', s => { s.worldBooks.book.entries[0].content = 'Book {{char}} {{random::a::b}} {{getvar::stat_data.score}}'; });
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '\n' + displayMacroFunctions({ regex: true }).replace(/<\/script/gi, '<\\/script') + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async cases => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.message)); }
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-regex-preparation', confirmedEmpty: true,
            createInitialSnapshot: () => ({ settings: {}, conversations: {}, conversationOrder: [], activeConvId: null, characters: {}, worldBooks: {}, worldBookOrder: [] }) });
        const install = async value => { app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); };
        for (const key of ['state', 'lookupWorldInfoEntryContent', 'getActiveConv', 'activePromptAssemblySeed']) Object.defineProperty(window, key, { get() { throw Error('Implicit dependency: ' + key); } });
        const options = { rewriteReplacement: text => text, renderEmptyMatch: () => '' };
        for (const item of cases) {
            await install(item.input); let randomCalls = 0;
            Math.random = () => { randomCalls++; return randomCalls % 2 ? 0.1 : 0.8; };
            const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat', before: 1 })).items[0];
            // The displayed projection is not authoritative for edited state.
            row.metadata.data.editedAt = null;
            let observedNames = null;
            const observed = { ...view, prepareWorldInfoLookup: (row, opts) => { observedNames = opts.names; return view.prepareWorldInfoLookup(row, opts); } };
            if (item.name === 'no-rules' || item.name === 'invalid-rules-only') observed.readMacroContext = () => { throw Error('Unneeded macro source read'); };
            const prepared = await prepareRecordMessageRegexContext(observed, row, { ...options, processingPhase: item.processingPhase,
                budgets: item.name === 'inactive-template-branch' ? { worldInfo: { maxFingerprintBytes: 1 } } : {} });
            const output = formatMessage('hello', prepared);
            check(output === item.expected && randomCalls === item.randomCalls, item.name + ': ' + JSON.stringify({ output, expected: item.expected, randomCalls, expectedCalls: item.randomCalls }));
            check(formatMessage('hello', prepared) === output && randomCalls === item.randomCalls, 'Prepared render reran random macros');
            if (item.name === 'dynamic-name-and-once-only-random') check(JSON.stringify(observedNames) === '["World A"]', 'Dynamic world info dependency missed');
            if (item.name === 'inactive-template-branch') check(observedNames.length === 0 && prepared.preparation.worldInfo.fingerprintBytes === 0, 'Unchosen branch scanned world info');
            await view.release();
        }
        await install(cases[0].input);
        const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat' })).items[0];
        await rejects(() => prepareRecordMessageRegexContext(view, row, { ...options, maxPreparedBytes: 8 }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordMessageRegexContext(view, row, { ...options, rewriteReplacement: () => Promise.resolve('later') }), 'TypeError');
        await rejects(() => prepareRecordMessageRegexContext(view, row, {}), 'TypeError');
        const cancel = new AbortController(); cancel.abort();
        await rejects(() => prepareRecordMessageRegexContext(view, row, { ...options, signal: cancel.signal }), 'AbortError');
        const midCancel = new AbortController();
        await rejects(() => prepareRecordMessageRegexContext(view, row, { ...options, signal: midCancel.signal, rewriteReplacement: value => { midCancel.abort(); return value; } }), 'AbortError');
        const sources = await view.readMacroContext(row);
        // Bound both ST expansion and placeholders introduced by another macro.
        const largeSources = { ...sources, localVars: { large: 'x'.repeat(100), nested: '{{user}}'.repeat(20) } };
        const bounded = createExplicitDisplayPlaceholderReplacer(largeSources, { lookupWorldInfo: () => '', maxOutputCodeUnits: 180 });
        await rejects(() => bounded('{{getvar::large}}{{getvar::large}}', 'A', 'U'), 'RECORD_READ_BUDGET');
        await rejects(() => bounded('{{getvar::nested}}', 'A', 'u'.repeat(100)), 'RECORD_READ_BUDGET');
        const source = 'a{{user}}b{{user}}c', replacement = "$$:$&:$`:$':$1";
        check(replaceTextWithDisplayBudget(source, /\{\{user\}\}/g, replacement, 10000) === source.replace(/\{\{user\}\}/g, replacement), 'Bounded placeholder substitution changed dollar semantics');
        const late = createExplicitDisplayPlaceholderReplacer({ ...sources, mvuData: { stat_data: { large: 'x'.repeat(1000) } } },
            { lookupWorldInfo: () => '{{getvar::stat_data.large}}'.repeat(1000) });
        await rejects(() => late('<%- await getwi(null, "X") %>', 'A', 'U'), 'RECORD_READ_BUDGET');
        const prepared = await prepareRecordMessageRegexContext({ ...view, prepareWorldInfoLookup: async (row, opts) => {
            app.enqueue([{ op: 'set', path: ['worldBooks', 'book', 'entries', 0, 'content'], value: 'Changed after macro read' }], { expectedRevision: app.status().revision }); await app.flush();
            return view.prepareWorldInfoLookup(row, opts);
        } }, row, options);
        check(formatMessage('hello', prepared).includes('A content'), 'Async preparation mixed heads');
        await view.release();
        check(app.status().activeLeases === 0 && app.status().pendingOperations === 0, 'Preparation leaked readers or queued display changes'); await app.close();
        return { cases: cases.length, outputBudgets: true, randomEvaluatedOnce: true };
    }, cases);
    assert.equal(result.cases, cases.length);
    console.log('Record regex preparation: automatic getwi dependencies, chosen branches, once-only random, actual formatter parity, budgets and pinned reads passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

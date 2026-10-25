import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import * as phase2 from '../src/prompt-phase2.mjs';
import { displayMacroFunctions } from './helpers/display-macro-functions.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = ['ot-record-application', 'ot-phase2-core'].map(id => html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'))[1]).join('\n');
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(html.slice(start)); assert.ok(end, name);
    return html.slice(start, start + end.index + end[0].length);
}
const shared = ['defaultSillyTavernPreset', 'presetHasContent', 'countSubstantialSnapshotParts', 'normalizeRuntimeSillyTavernPreset',
    'normalizePromptRole', 'normalizeSillyTavernMarkerId', 'isSillyTavernDynamicMarker', 'isSillyTavernSystemPromptIdentifier',
    'normalizeSillyTavernInjectionTrigger', 'normalizeSillyTavernOrderItems', 'pickSillyTavernPromptOrderGroup', 'applySillyTavernPresetOrderGroup',
    'buildSillyTavernCharacterSlot', 'buildSillyTavernDialogueExamplesContent', 'buildSillyTavernOrderedPromptMessages',
    'buildSillyTavernPresetMessageBuckets', 'getSillyTavernPresetPlacement', 'parseSillyTavernDepth', 'compareSillyTavernInChatEntries',
    'sillyTavernPromptMatchesTrigger', 'resolveSillyTavernOverridablePrompt', 'applySillyTavernOriginalMacro', 'applySillyTavernPromptFormat',
    'isSillyTavernChatHistoryMarker', 'joinSillyTavernWorldInfoEntries', 'getMessagePlainText', 'getSummaryMessageImages',
    'getValidSummaryCoverage', 'getSummaryHistoryMessages', 'normalizeAuthorsNote', 'defaultAuthorsNote', 'mapSillyTavernNotePosition',
    'mapSillyTavernNoteRole', 'planAuthorsNoteInsertion', 'composeAuthorsNoteBlock', 'shouldInsertAuthorsNote', 'injectWorldInfoIntoSystem',
    'buildSystemPrompt', 'buildGroupSystemPrompt', 'isGroupChat', 'getGroupMembers', 'getCharacterCardText'];
const recordFunctions = ['prepareRecordPromptPreset', 'prepareRecordPresetInputs', 'getRecordCharacterPromptText', 'createRecordCharacterSlotAdapters',
    'assembleRecordPresetMessages', 'prepareRecordPromptHistory', 'validateRecordCharacterPromptOptions', 'prepareRecordCharacterPrompt',
    'buildRecordCharacterPrompt', 'prepareRecordPromptMacros', 'createRecordPromptMacroSession', 'runRecordPromptMacroRounds',
    'formatRecordWorldInfoForPrompt', 'buildRecordPromptBase', 'prepareRecordPromptBase'];
const legacyFunctions = ['buildMessagesForAPI', 'formatWorldInfoEntriesForPrompt', 'applySillyTavernPromptMacros', 'persistSillyTavernMacroEnv',
    'buildPostHistoryInstructionsMessage', 'getEffectiveSystemPromptForConversation', 'getEffectivePostHistoryInstructionsForConversation',
    'joinGroupCharacterCardFields', 'getConversationMessageCount'];
const legacyScript = displayMacroFunctions({ legacy: true }) + '\n' + [...shared, ...legacyFunctions].map(extract).join('\n') +
    '\nvar WI_POS = {BEFORE_CHAR:0,AFTER_CHAR:1,BEFORE_EX:2,AFTER_EX:3,TOP_AN:4,BOTTOM_AN:5,AT_DEPTH:6,OUTLET:7};';

const long = 'L'.repeat(500001);
function card(name) {
    return { name, system_prompt: 'System {{char}} {{getvar::mood}} <%= getvar("stat_data.hp") %>', post_history_instructions: 'Post {{char}} {{lastUserMessage}}',
        description: 'Desc {{char}} {{charDepthPrompt}}', personality: 'Pers {{char}}', scenario: 'Scene {{char}}', mes_example: '{{char}}: hi {{user}}',
        creator_notes: 'Notes {{char}}', depth_prompt: { prompt: name + ' depth', depth: 2 } };
}
function fixture(lang) {
    const mvu = { stat_data: { hp: 12 }, display_data: {}, schema: {}, initialized_lorebooks: {} };
    const ids = ['main', 'worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario', 'dialogueExamples',
        'worldInfoAfter', 'chatHistory', 'jailbreak', 'vars', 'depth'];
    const content = {
        main: 'Main {{setvar::mood::excited}}{{addvar::counter::2}}{{getvar::counter}} {{charPrompt}}',
        vars: 'Vars {{incvar::counter}} {{getvar::mood}} {{pick::a::b::c}} {{random::x::y::z}} {{lastUserMessage}}|{{lastCharMessage}}|{{lastMessage}}|{{lastMessageId}} <%- await getwi(null, "Example") %>',
        depth: 'Depth {{getvar::an}} {{authorsNote}} {{defaultAuthorsNote}} {{charJailbreak}}', jailbreak: 'Jail {{getvar::wi}}'
    };
    const preset = { ...defaultPreset(), newExampleChatPrompt: 'Examples {{char}}', groupNudgePrompt: 'Nudge {{getvar::counter}}',
        prompts: ids.map((id, order) => ({ id, identifier: id, content: content[id] || id + ' {{getvar::counter}}', order,
            ...(id === 'depth' ? { position: 'in_chat', depth: 1, injection_order: 50, role: 'user' } : {}) })),
        promptOrder: ids.map((identifier, order) => ({ identifier, order })) };
    return { settings: { userName: 'Reader', userDescription: 'Persona {{user}} {{getvar::mood}}', lang, contextLength: 10,
        authorsNote: { text: 'Default note {{setvar::an::default}}', position: 'after' },
        sillyTavernPresetLibrary: { version: 1, activeId: 'builtin', items: [{ id: 'builtin', preset }] } },
    conversations: { chat: { id: 'chat', character: card('Alpha'), stLocalVars: { mood: 'calm', counter: 1, an: 'none' },
        mvu: { version: 1, initial: mvu, current: mvu },
        authorsNote: { text: 'Chat note {{setvar::an::chat}}{{setvar::noteOnly::1}}{{getvar::mood}}', position: 'before' },
        worldInfo: { entries: { a: { comment: 'Example', content: 'Example lore {{char}}{{setvar::lore::seen}}' }, b: { comment: 'Second', content: 'Second lore' } } },
        messages: [{ id: 'u1', role: 'user', content: 'First question' }, { id: 'a1', role: 'assistant', content: 'First answer' },
            { id: 'u2', role: 'user', content: 'Second question' }] } },
    activeConvId: 'chat', conversationOrder: ['chat'], characters: {}, worldBooks: {}, worldBookOrder: [] };
}
let defaultPreset;
function activation() {
    return { byPosition: {
        0: [{ uid: 1, content: 'Before lore {{setvar::wi::set}}{{getvar::mood}}', order: 1 }],
        1: [{ uid: 2, content: 'After lore {{addvar::counter::10}} <%- await getwi(null, "Example") %>', order: 2 }],
        2: [{ uid: 3, content: 'Before examples {{char}}', order: 3 }], 3: [{ uid: 4, content: 'After examples', order: 4 }],
        4: [{ uid: 5, content: 'Top note lore {{getvar::an}}', order: 5 }], 5: [{ uid: 6, content: 'Bottom note lore', order: 6 }],
        6: [{ uid: 7, content: 'At depth {{getvar::wi}}', depth: 1, role: 0, order: 7 }]
    }, outlets: {} };
}
const scenarios = [
    ['ordered', () => {}], ['seeded', () => {}, 'request-seed'],
    ['group', f => group(f)], ['group-transient', f => { group(f); f.conversations.chat._nextGroupSpeaker = { name: 'alpha' }; }],
    ['group-owner-simple-pass', f => { group(f); f.conversations.chat.group.activeSpeakerName = 'Alpha';
        f.conversations.chat.group.members[1].character.system_prompt = long + '{{charPrompt}}|{{charJailbreak}}|{{charDepthPrompt}}'; }],
    ['settings-overrides', f => { f.settings.systemPrompt = 'Override {{getvar::mood}}'; f.settings.postHistoryInstructions = 'Override post {{char}}'; }],
    ['native', f => { const p = preset(f); p.promptOrder = []; p.prompts[1].position = 'after_history'; }],
    ['native-group', f => { group(f); const p = preset(f); p.promptOrder = []; }],
    ['native-empty', f => { const p = preset(f); p.prompts = []; p.promptOrder = []; }],
    ['note-default-after', f => { delete f.conversations.chat.authorsNote; }],
    ['note-depth', f => { f.conversations.chat.authorsNote = { text: 'Depth note {{incvar::counter}}', position: 'depth', depth: 3, role: 'assistant' }; }],
    ['note-interval-hit', f => { f.conversations.chat.authorsNote.interval = 2; }],
    ['note-interval-miss', f => { f.conversations.chat.authorsNote.interval = 2; f.conversations.chat.messages.splice(2, 1); }],
    ['forbid-overrides', f => { preset(f).prompts.forEach(p => { p.forbid_overrides = true; }); }],
    ['note-disabled', f => { f.conversations.chat.authorsNote.enabled = false; }],
    ['note-empty-interval', f => { f.conversations.chat.authorsNote = { text: '  ', interval: 3 }; }],
    ['note-array', f => { f.conversations.chat.authorsNote = []; }],
    ['nested-getwi', f => { f.conversations.chat.worldInfo.entries.a.content = '<%- await getwi(null, "Second") %>'; }],
    ['no-character', f => { f.conversations.chat.character = null; }],
    ['no-world-info', f => {}, '', true]
];
function preset(f) { return f.settings.sillyTavernPresetLibrary.items[0].preset; }
function group(f) {
    f.conversations.chat.group = { name: 'Guild', activeSpeakerName: 'Beta', scenarioOverride: 'Guild {{char}} {{getvar::mood}}',
        members: [{ order: 2, character: card('Alpha') }, { order: 0, character: card('Beta') }] };
}
// Real legacy buildMessagesForAPI until the first depth insertion.
function legacy(input, seed, worldInfo) {
    const conv = input.conversations.chat, captured = {};
    const runtime = { state: input, structuredClone, console, JSON, Math: Object.assign(Object.create(Math), { random: () => 0.75 }),
        activePromptAssemblySeed: seed || null, OpenTavernPromptPhase2: phase2, MVU_STATE_VERSION: 1,
        getActiveConv: () => conv, normalizeConversation() {}, initializeMvuConversation() { throw Error('Legacy MVU initialization'); },
        lookupWorldInfoEntryContent: (_, name) => {
            const row = Object.values(conv.worldInfo.entries).find(entry => entry.comment === String(name).trim());
            return row ? row.content : '';
        },
        getActivatedWorldInfo: () => ({ byPosition: structuredClone(worldInfo.byPosition), outlets: {}, diagnostics: [] }),
        formatMessage: (text, options) => options && options.sourcePlacement === 'WORLD_INFO' ? '«' + text + '»' : text,
        ensureSillyTavernPresetSettings: () => runtime.preparedPreset,
        depthPromptToInjection: () => null, applyUserImagesToApiMessages: messages => messages,
        insertMessagesAtDepth(messages, entries, charName, userName, env) {
            if (!captured.messages) Object.assign(captured, { messages: structuredClone(messages), wiAtDepth: structuredClone(entries),
                envVars: structuredClone(env.vars), pickCounter: env.pickCounter, store: structuredClone(conv.stLocalVars) });
            else if (!captured.inChat) captured.inChat = structuredClone(entries);
            else if (entries[0] && entries[0]._otSource === 'authorsNote') { captured.anDepthEntry = structuredClone(entries[0]); delete captured.anDepthEntry._otSource; }
        } };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    runtime.preparedPreset = runtime.normalizeRuntimeSillyTavernPreset(structuredClone(input.settings.sillyTavernPresetLibrary.items[0].preset));
    runtime.buildMessagesForAPI('normal');
    return { ...captured, anDepthEntry: captured.anDepthEntry || null, vars: structuredClone(conv.stLocalVars) };
}
const cases = [];
{
    const probe = { console }; vm.createContext(probe); vm.runInContext(extract('defaultSillyTavernPreset'), probe);
    defaultPreset = () => JSON.parse(JSON.stringify(probe.defaultSillyTavernPreset()));
}
for (const lang of ['en', 'zh-TW', 'zh-CN']) for (const [name, configure, seed = '', noWorldInfo] of scenarios) {
    if (lang !== 'en' && name.startsWith('group-owner')) continue;
    const input = fixture(lang); configure(input);
    const worldInfo = noWorldInfo ? { byPosition: {}, outlets: {} } : activation();
    cases.push({ name: name + '/' + lang, input, seed, worldInfo, expected: legacy(structuredClone(input), seed, worldInfo) });
}
const page = '<!doctype html><script>' + bundle + '\n' + (displayMacroFunctions() + '\n' + [...shared, ...recordFunctions].map(extract).join('\n'))
    .replace(/<\/script/gi, '<\\/script') + '\nvar WI_POS = {BEFORE_CHAR:0,AFTER_CHAR:1,BEFORE_EX:2,AFTER_EX:3,TOP_AN:4,BOTTOM_AN:5,AT_DEPTH:6,OUTLET:7};</script>';
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 4000) + '\n' + String(JSON.stringify(b)).slice(0, 4000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        for (const key of ['state', 'getActiveConv', 'ensureSillyTavernPresetSettings', 'lookupWorldInfoEntryContent', 'activePromptAssemblySeed',
            'getEffectiveAuthorsNote', 'ensureAuthorsNoteSettings', 'getConversationMessageCount', 'createSillyTavernMacroEnv',
            'persistSillyTavernMacroEnv', 'applySillyTavernPromptMacros', 'getMvuDataForMessage', 'resolveSillyTavernCharacterPromptText',
            'getCharacterDepthPrompt', 'getCurrentSpeakerCharacter', 'formatMessage']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit prompt dependency: ' + key); } });
        }
        Math.random = () => 0.75;
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-macros', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        const format = entry => '«' + (entry.content || '') + '»';
        const rounds = {};
        for (const item of cases) {
            await install(item.input);
            const view = await app.acquireConversationView(), before = app.status().revision.revision;
            const prepared = await prepareRecordPromptBase(view, 'chat', { worldInfo: item.worldInfo, formatWorldInfo: format,
                session: { promptSeed: item.seed || undefined } });
            const base = prepared.base;
            equal(base.messages, item.expected.messages, 'Base messages mismatch ' + item.name);
            equal(base.inChat, item.expected.inChat, 'In-chat entries mismatch ' + item.name);
            equal(base.anDepthEntry, item.expected.anDepthEntry, 'Author note depth mismatch ' + item.name);
            equal(base.wiByPos[6] || [], item.expected.wiAtDepth, 'Depth world info mismatch ' + item.name);
            equal({ ...base.macroEnv.vars }, item.expected.envVars, 'Request macro variables mismatch ' + item.name);
            check(base.macroEnv.pickCounter === item.expected.pickCounter, 'Pick counter mismatch ' + item.name);
            equal(prepared.session.variables(), item.expected.store, 'Stored variables at depth insertion mismatch ' + item.name);
            prepared.session.persist(base.macroEnv);
            equal(prepared.session.variables(), item.expected.vars, 'Final variables mismatch ' + item.name);
            check(app.status().revision.revision === before && !app.status().pendingBatches, 'Prompt preparation wrote storage');
            rounds[item.name] = prepared.rounds;
            await view.release();
        }
        check(rounds['ordered/en'] === 2 && rounds['nested-getwi/en'] === 3 && rounds['no-world-info/en'] === 2, 'World info rounds ' + JSON.stringify(rounds));

        // Stored variables and macro sources stay pinned; budgets and cancellation fail without partial output.
        const input = cases[0].input; await install(input);
        const view = await app.acquireConversationView(), options = { worldInfo: cases[0].worldInfo, formatWorldInfo: format };
        const first = await prepareRecordPromptBase(view, 'chat', options);
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'stLocalVars', 'mood'], value: 'changed' }], { expectedRevision: app.status().revision }); await app.flush();
        const again = await prepareRecordPromptBase(view, 'chat', options);
        equal(again.base.messages, first.base.messages, 'Pinned view observed a later save');
        const fresh = await app.acquireConversationView();
        check(JSON.stringify((await prepareRecordPromptBase(fresh, 'chat', options)).base.messages).includes('changed'), 'Fresh view missed saved variables');
        await fresh.release();
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, session: { maxVariableBytes: 8 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, session: { maxExpandedBytes: 64 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, session: { maxOutputCodeUnits: 4 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, maxWorldInfoRounds: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, macros: { read: { maxBytes: 16 } } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, worldInfoLookup: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, formatWorldInfo: undefined }), 'TypeError');
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, formatWorldInfo: async () => '' }), 'TypeError');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, signal: cancelled.signal }), 'AbortError');
        const midway = new AbortController();
        await rejects(() => prepareRecordPromptBase(view, 'chat', { ...options, signal: midway.signal, formatWorldInfo: entry => { midway.abort(); return entry.content; } }), 'AbortError');
        const session = first.session, foreign = createRecordPromptMacroSession(first.macros, { lookupWorldInfo: () => '' });
        await rejects(async () => session.persist(foreign.createEnv({})), 'TypeError');
        await rejects(async () => session.applyMacros('x', Object.assign(session.createEnv({}), { persist: true })), 'TypeError');
        await rejects(() => view.countUserTurns('chat', { maxScan: 1 }), 'RECORD_READ_BUDGET');
        check((await view.countUserTurns('chat')).turns === 2, 'User turn count changed');
        await view.release();
        // Interval notes must count turns only when the inserted text needs it.
        let counted = 0; const counting = await app.acquireConversationView();
        const proxy = new Proxy(counting, { get(target, key) { return key === 'countUserTurns' ? (...args) => { counted++; return target.countUserTurns(...args); } : target[key]; } });
        await prepareRecordPromptMacros(proxy, 'chat'); check(counted === 0, 'Turns counted without interval');
        await counting.release();
        check(app.status().activeLeases === 0, 'Prompt macros leaked leases'); await app.close();
        return { cases: cases.length, rounds: rounds['nested-getwi/en'], pinned: true, budgets: true, cancellation: true, leases: 0 };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record prompt macros:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

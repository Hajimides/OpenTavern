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
const activation = ['normalizeWIEntry', 'normalizeWorldInfoActivationOverride', 'getWorldInfoActivationOverride', 'applyWorldInfoActivationOverride',
    'buildScanText', 'entryMatchesKeys', 'entryMatchesSecondary', 'escapeRegex', 'passesCharacterFilter', 'passesConversationCharacterFilter',
    'passesProbability', 'processTimedEffects', 'applyWorldInfoBudget', 'estimateTokens', 'getCharacterDepthPrompt',
    'normalizeCharacterDepthPrompt', 'appendWorldInfoActivationEntries', 'computeWorldInfoActivation', 'insertMessagesAtDepth', 'depthPromptToInjection',
    'applyUserImagesToApiMessages', 'buildMultimodalUserContent', 'getCharacterRegexScripts', 'characterHasRegexScripts'];
const recordFunctions = [...activation, 'getWorldInfoScanRowCount', 'prepareRecordWorldInfoActivation', 'buildRecordPromptMessages', 'prepareRecordPromptMessages', 'appendRecordPromptKindMessages', 'prepareRecordPromptPlan', 'commitRecordPromptPlan', 'buildRecordSecondStageMessages', 'prepareRecordSecondStagePlan', 'prepareRecordPromptPreset', 'prepareRecordPresetInputs', 'getRecordCharacterPromptText', 'createRecordCharacterSlotAdapters',
    'assembleRecordPresetMessages', 'prepareRecordPromptHistory', 'validateRecordCharacterPromptOptions', 'prepareRecordCharacterPrompt',
    'buildRecordCharacterPrompt', 'prepareRecordPromptMacros', 'createRecordPromptMacroSession', 'runRecordPromptMacroRounds',
    'formatRecordWorldInfoForPrompt', 'buildRecordPromptBase', 'prepareRecordPromptBase'];
const legacyFunctions = ['buildMessagesForAPI', 'formatWorldInfoEntriesForPrompt', 'applySillyTavernPromptMacros', 'persistSillyTavernMacroEnv',
    'buildPostHistoryInstructionsMessage', 'getEffectiveSystemPromptForConversation', 'getEffectivePostHistoryInstructionsForConversation',
    'joinGroupCharacterCardFields', 'getConversationMessageCount', 'getActivatedWorldInfo', 'getEffectiveWorldBookIds', 'normalizeWorldBookBindingIds',
    'getGlobalWorldBookIds', 'isSafeStorageId', 'getConversationCharacters', 'getEnabledRegexScripts', 'preparePromptAssembly', 'commitPromptAssembly',
    'promptAssemblyFingerprint', 'buildMessagesForContinue', 'getContinueInstructionText', 'buildMessagesForImpersonate', 'getImpersonationInstructionText', 'buildMessagesForSecondStage',
    'buildSecondStageRecentContextMessages', 'findPreviousMainAssistantMessage', 'findLinkedSecondStageMessage', 'findLatestUserMessageBefore', 'ensureMessageIdentity', ...activation];
const legacyScript = displayMacroFunctions({ legacy: true, regex: true }) + '\n' + [...shared, ...legacyFunctions].map(extract).join('\n') +
    '\nvar WI_POS = {BEFORE_CHAR:0,AFTER_CHAR:1,BEFORE_EX:2,AFTER_EX:3,TOP_AN:4,BOTTOM_AN:5,AT_DEPTH:6,OUTLET:7};';

let defaultPreset;
{
    const probe = { console }; vm.createContext(probe); vm.runInContext(extract('defaultSillyTavernPreset'), probe);
    defaultPreset = () => JSON.parse(JSON.stringify(probe.defaultSillyTavernPreset()));
}
const rule = (id, extra) => ({ id, scriptName: id, flags: 'g', ...extra });
function card(name, extra = {}) {
    return { name, system_prompt: 'System {{char}} {{getvar::mood}}', post_history_instructions: 'Post {{char}} {{lastUserMessage}}',
        description: 'Desc {{char}}', personality: 'Pers', scenario: 'Scene', mes_example: '{{char}}: hi', creator_notes: 'Notes',
        depth_prompt: { prompt: name + ' depth {{getvar::counter}}', depth: 1, role: 'assistant' }, regexScriptsPromptEnabled: true,
        extensions: { regex_scripts: [rule(name + '-ai', { findRegex: '/answer/i', replaceString: '{{char}}-answer-{{getvar::mood}}', placement: [2] })] }, ...extra };
}
function fixture(lang) {
    const mvu = { stat_data: { hp: 12 }, display_data: {}, schema: {}, initialized_lorebooks: {} };
    const ids = ['main', 'worldInfoBefore', 'personaDescription', 'charDescription', 'dialogueExamples', 'worldInfoAfter', 'chatHistory', 'jailbreak', 'outlet', 'depth'];
    const content = { outlet: 'Outlet: {{outlet::Lore}} {{incvar::counter}}', depth: 'Depth prompt {{getvar::counter}}', jailbreak: 'Jail {{getvar::wi}}' };
    const preset = { ...defaultPreset(), assistantPrefill: 'Prefill {{char}} {{incvar::counter}}', regexScriptsEnabled: true,
        regexScripts: [rule('preset-user', { findRegex: '/(question)/g', replaceString: '[$1|{{user}}]', placement: [1], minDepth: 3 })],
        prompts: ids.map((id, order) => ({ id, identifier: id, content: content[id] || id + ' {{getvar::counter}}', order,
            ...(id === 'depth' ? { position: 'in_chat', depth: 2, injection_order: 50, role: 'system' } : {}) })),
        promptOrder: ids.map((identifier, order) => ({ identifier, order })) };
    return { settings: { userName: 'Reader', userDescription: 'Persona {{user}}', lang, contextLength: 10, globalWorldBookIds: ['lore'],
        regexScriptsEnabled: true, regexScripts: [rule('global-wi', { findRegex: 'lore', replaceString: 'LORE<{{char}}>', placement: [5], promptOnly: true }),
            rule('display-only', { findRegex: 'First', replaceString: 'HIDDEN', placement: [1, 2], markdownOnly: true }),
            rule('remote', { findRegex: '/the/i', replaceString: 'REMOTE $& {{match}}', placement: [1], trimStrings: ['co'], maxDepth: 3 })],
        authorsNote: { text: 'Default note', position: 'after' },
        sillyTavernPresetLibrary: { version: 1, activeId: 'builtin', items: [{ id: 'builtin', preset }] } },
    worldBooks: { lore: { name: 'Lore', entries: {
        a: { uid: 'a', key: ['dragon'], content: 'Dragon lore {{setvar::wi::seen}}', position: 'before_char', order: 1 },
        b: { uid: 'b', key: ['castle'], content: 'Depth lore {{getvar::wi}}', position: 'at_depth', depth: 1, role: 1, order: 2 },
        c: { uid: 'c', constant: true, content: 'Outlet lore {{char}} {{setvar::outletVar::1}}', position: 'outlet', extensions: { outlet_name: 'Lore' } },
        d: { uid: 'd', key: ['dragon'], sticky: 2, content: 'Sticky lore', position: 'after_char', order: 3 },
        e: { uid: 'e', constant: true, content: 'Example <%- await getwi(null, "Named") %>', position: 'after_example' },
        f: { uid: 'f', comment: 'Named', content: 'named lore', disable: true } } } },
    conversations: { chat: { id: 'chat', character: card('Alpha'), stLocalVars: { mood: 'calm', counter: 1 },
        mvu: { version: 1, initial: mvu, current: mvu },
        messages: [{ id: 'u1', role: 'user', content: 'First question about the dragon', attachments: [{ type: 'image', dataUrl: 'data:image/png;base64,AAAA' }] },
            { id: 'a1', role: 'assistant', content: 'First answer', speaker: 'Alpha' },
            { id: 'u2', role: 'user', content: 'Second question at the castle {{getvar::mood}}\r\n<style>x{}</style>' }] } },
    activeConvId: 'chat', conversationOrder: ['chat'], characters: {}, worldBookOrder: ['lore'] };
}
const preset = f => f.settings.sillyTavernPresetLibrary.items[0].preset, chat = f => f.conversations.chat;
function group(f) {
    chat(f).group = { name: 'Guild', activeSpeakerName: 'Beta', members: [{ order: 2, character: card('Alpha') },
        { order: 0, character: card('Beta', { depth_prompt: undefined, extensions: { depth_prompt: { prompt: 'Beta ext depth', depth: 0 },
            regex_scripts: [rule('beta-ai', { findRegex: 'answer', replaceString: 'beta-{{char}}', placement: [2] })] } }) }] };
}


const twoStage = html.match(/var DEFAULT_TWO_STAGE_PROMPT = \[[\s\S]*?\]\.join\('\\n'\);/)[0];
const scenarios = [
    ['default'], ['custom-prompt', f => { f.settings.twoStageSystemPrompt = '  Options for {{char}} {{getvar::mood}} {{user}} '; }],
    ['recent', f => { f.settings.twoStageIncludeRecentContext = true; }],
    ['recent-linked', f => { f.settings.twoStageIncludeRecentContext = true;
        chat(f).messages.push({ id: 's1', role: 'assistant', stage: 'second', parentId: 'a1', content: 'Old options {{char}}' }, { id: 'a2', role: 'assistant', content: 'Newest reply' }); }],
    ['recent-linked-last', f => { f.settings.twoStageIncludeRecentContext = true;
        chat(f).messages.push({ id: 's1', role: 'assistant', stage: 'second', parentId: 'a1', content: 'Old options {{char}}' }); }],
    ['recent-main-without-id', f => { f.settings.twoStageIncludeRecentContext = true; delete chat(f).messages[1].id;
        chat(f).messages.push({ role: 'assistant', stage: 'second', parentId: undefined, content: 'unlinked' }); }],
    ['recent-users-after-main', f => { f.settings.twoStageIncludeRecentContext = true; chat(f).messages.push({ id: 'u3', role: 'user', content: 'Latest user' }); }],
    ['recent-no-user', f => { f.settings.twoStageIncludeRecentContext = true; chat(f).messages = chat(f).messages.filter(m => m.role !== 'user'); }],
    ['second-post', f => { f.settings.twoStagePostHistoryInstructions = ' Second post {{char}} '; }],
    ['main-post-only', f => { f.settings.postHistoryInstructions = 'Main override must not apply'; }],
    ['group', f => { group(f); f.settings.postHistoryInstructions = 'Main {{charJailbreak}}'; }],
    ['group-owner', f => { group(f); f.settings.twoStageIncludeRecentContext = true;
        chat(f).group.members[0].character.post_history_instructions = 'L'.repeat(500001) + '{{charJailbreak}}|{{charDepthPrompt}}'; }],
    ['empty-first', () => {}, { first: { content: '' } }],
    ['array-first', () => {}, { first: { content: ['part', 'two'] } }]
];
function legacy(input, options) {
    const conv = input.conversations.chat;
    const runtime = { state: input, structuredClone, console, JSON, Math: Object.assign(Object.create(Math), { random: () => 0.75 }),
        activePromptAssemblySeed: null, OpenTavernPromptPhase2: phase2, MVU_STATE_VERSION: 1, persists: 0, ids: 0,
        getActiveConv: () => runtime.state.conversations[runtime.state.activeConvId], normalizeConversation() {}, initializeMvuConversation() { throw Error('Legacy MVU initialization'); },
        lookupWorldInfoEntryContent: () => '', makeId: () => 'generated-' + (++runtime.ids),
        ensureSillyTavernPresetSettings: () => runtime.preparedPreset, persistState() { runtime.persists++; } };
    vm.createContext(runtime); vm.runInContext(legacyScript + '\n' + twoStage, runtime);
    runtime.preparedPreset = runtime.normalizeRuntimeSillyTavernPreset(structuredClone(input.settings.sillyTavernPresetLibrary.items[0].preset));
    const first = options.first || conv.messages.filter(m => m.role === 'assistant' && m.stage !== 'second').at(-1);
    const plan = runtime.preparePromptAssembly('second', { firstStageMessage: first });
    runtime.commitPromptAssembly(plan);
    return JSON.parse(JSON.stringify({ first: { content: first.content }, messages: plan.messages, diagnostics: plan.diagnostics, capacity: plan.capacity,
        vars: conv.stLocalVars, persisted: runtime.persists }));
}
const cases = [];
for (const lang of ['en', 'zh-TW', 'zh-CN']) for (const [name, configure = () => {}, options = {}] of scenarios) {
    if (lang !== 'en' && name === 'group-owner') continue;
    const input = fixture(lang); configure(input);
    cases.push({ name: name + '/' + lang, input, expected: legacy(structuredClone(input), options) });
}
const page = '<!doctype html><script>' + bundle + '\n' + (displayMacroFunctions({ regex: true }) + '\n' + [...shared, ...recordFunctions].map(extract).join('\n') + '\n' + twoStage)
    .replace(/<\/script/gi, '<\\/script') + '\nvar WI_POS = {BEFORE_CHAR:0,AFTER_CHAR:1,BEFORE_EX:2,AFTER_EX:3,TOP_AN:4,BOTTOM_AN:5,AT_DEPTH:6,OUTLET:7};</script>';
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 5000) + '\n' + String(JSON.stringify(b)).slice(0, 5000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        for (const key of ['state', 'getActiveConv', 'ensureSillyTavernPresetSettings', 'lookupWorldInfoEntryContent', 'activePromptAssemblySeed',
            'persistState', 'getCurrentSpeakerCharacter', 'getEffectivePostHistoryInstructionsForConversation', 'findPreviousMainAssistantMessage',
            'ensureMessageIdentity', 'makeId']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit prompt dependency: ' + key); } });
        }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-second-stage', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        for (const item of cases) {
            await install(item.input);
            const view = await app.acquireConversationView();
            const plan = await prepareRecordSecondStagePlan(view, 'chat', { firstStageMessage: item.expected.first });
            await view.release();
            equal(plan.messages, item.expected.messages, 'Second-stage messages mismatch ' + item.name);
            equal(plan.diagnostics, item.expected.diagnostics, 'Diagnostics mismatch ' + item.name);
            equal(plan.capacity, item.expected.capacity, 'Capacity mismatch ' + item.name);
            const before = app.status().revision;
            const commit = commitRecordPromptPlan(app, plan);
            check(!commit.changed && item.expected.persisted === 0 && !app.status().pendingBatches, 'Second stage wrote state ' + item.name);
        }
        await install(cases[0].input);
        const view = await app.acquireConversationView();
        await rejects(() => prepareRecordSecondStagePlan(view, 'chat', {}), 'TypeError');
        const stale = await prepareRecordSecondStagePlan(view, 'chat', { firstStageMessage: { content: 'x' } });
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'title'], value: 'changed' }], { expectedRevision: app.status().revision }); await app.flush();
        await rejects(async () => commitRecordPromptPlan(app, stale), 'RECORD_STALE_VIEW');
        await install(Object.assign({}, cases[2].input));
        const recentView = await app.acquireConversationView();
        await rejects(() => prepareRecordSecondStagePlan(recentView, 'chat', { firstStageMessage: { content: 'x' }, context: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => prepareRecordSecondStagePlan(recentView, 'chat', { firstStageMessage: { content: 'x' }, signal: cancelled.signal }), 'AbortError');
        await view.release(); await recentView.release();
        check(app.status().activeLeases === 0, 'Second stage leaked leases'); await app.close();
        return { cases: cases.length };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record second stage plan:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

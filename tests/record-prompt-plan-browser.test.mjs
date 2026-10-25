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
const recordFunctions = [...activation, 'getWorldInfoScanRowCount', 'prepareRecordWorldInfoActivation', 'buildRecordPromptMessages', 'prepareRecordPromptMessages', 'appendRecordPromptKindMessages', 'prepareRecordPromptPlan', 'commitRecordPromptPlan', 'prepareRecordPromptPreset', 'prepareRecordPresetInputs', 'getRecordCharacterPromptText', 'createRecordCharacterSlotAdapters',
    'assembleRecordPresetMessages', 'prepareRecordPromptHistory', 'validateRecordCharacterPromptOptions', 'prepareRecordCharacterPrompt',
    'buildRecordCharacterPrompt', 'prepareRecordPromptMacros', 'createRecordPromptMacroSession', 'runRecordPromptMacroRounds',
    'formatRecordWorldInfoForPrompt', 'buildRecordPromptBase', 'prepareRecordPromptBase'];
const legacyFunctions = ['buildMessagesForAPI', 'formatWorldInfoEntriesForPrompt', 'applySillyTavernPromptMacros', 'persistSillyTavernMacroEnv',
    'buildPostHistoryInstructionsMessage', 'getEffectiveSystemPromptForConversation', 'getEffectivePostHistoryInstructionsForConversation',
    'joinGroupCharacterCardFields', 'getConversationMessageCount', 'getActivatedWorldInfo', 'getEffectiveWorldBookIds', 'normalizeWorldBookBindingIds',
    'getGlobalWorldBookIds', 'isSafeStorageId', 'getConversationCharacters', 'getEnabledRegexScripts', 'preparePromptAssembly', 'commitPromptAssembly',
    'promptAssemblyFingerprint', 'buildMessagesForContinue', 'getContinueInstructionText', 'buildMessagesForImpersonate', 'getImpersonationInstructionText', ...activation];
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

const scenarios = [
    ['normal'], ['regenerate', () => {}, { kind: 'regenerate' }],
    ['continue-default', () => {}, { kind: 'continue' }],
    ['continue-nudge', f => { preset(f).continueNudgePrompt = 'Keep going as {{char}} {{getvar::mood}} {{incvar::counter}}'; }, { kind: 'continue' }],
    ['continue-group', f => { group(f); preset(f).continueNudgePrompt = 'Nudge {{char}}'; }, { kind: 'continue' }],
    ['impersonate-default', () => {}, { kind: 'impersonate' }],
    ['impersonate-hint', f => { preset(f).impersonationPrompt = 'As {{user}} reply to {{char}}'; }, { kind: 'impersonate', hint: '  say hi to {{char}} ' }],
    ['impersonate-group', group, { kind: 'impersonate', hint: 'hint' }],
    ['capacity', f => { f.settings.promptContextCapacity = 50; f.settings.maxTokens = 20; f.settings.contextLength = 1; }],
    ['no-change', f => { preset(f).prompts = []; preset(f).promptOrder = []; preset(f).assistantPrefill = ''; f.settings.globalWorldBookIds = []; }],
    ['timed', f => { chat(f)._wiTimedEffects = { [JSON.stringify(['book:lore', 'd'])]: { lastActivatedTurn: 1, stickyUntil: 3, cooldownUntil: 3 } }; }]
];
function legacy(input, options) {
    const conv = input.conversations.chat;
    const runtime = { state: input, structuredClone, console, JSON, Math: Object.assign(Object.create(Math), { random: () => 0.75 }),
        activePromptAssemblySeed: null, OpenTavernPromptPhase2: phase2, MVU_STATE_VERSION: 1, persists: 0,
        getActiveConv: () => runtime.state.conversations[runtime.state.activeConvId], normalizeConversation() {}, initializeMvuConversation() { throw Error('Legacy MVU initialization'); },
        lookupWorldInfoEntryContent: (_, name) => {
            const row = Object.values(input.worldBooks.lore.entries).find(entry => entry.comment === String(name).trim());
            return row ? row.content : '';
        },
        rewriteRegexRemoteHtmlReplacement: text => String(text).replace('REMOTE', 'rewritten'),
        getActiveSillyTavernPreset: () => input.settings.sillyTavernPresetLibrary.items[0].preset,
        ensureSillyTavernPresetSettings: () => runtime.preparedPreset, persistState() { runtime.persists++; } };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    runtime.preparedPreset = runtime.normalizeRuntimeSillyTavernPreset(structuredClone(input.settings.sillyTavernPresetLibrary.items[0].preset));
    const plan = runtime.preparePromptAssembly(options.kind || 'normal', { hint: options.hint });
    const untouched = JSON.stringify(conv.stLocalVars) + JSON.stringify(conv._wiTimedEffects);
    runtime.commitPromptAssembly(plan);
    return JSON.parse(JSON.stringify({ messages: plan.messages, diagnostics: plan.diagnostics, capacity: plan.capacity, untouched,
        vars: conv.stLocalVars, timed: conv._wiTimedEffects, warning: conv._wiBudgetWarning, persisted: runtime.persists }));
}
const cases = [];
for (const lang of ['en', 'zh-TW', 'zh-CN']) for (const [name, configure = () => {}, options = {}] of scenarios) {
    const input = fixture(lang); configure(input);
    cases.push({ name: name + '/' + lang, input, options, expected: legacy(structuredClone(input), options) });
}
const page = '<!doctype html><script>' + bundle + '\n' + (displayMacroFunctions({ regex: true }) + '\n' + [...shared, ...recordFunctions].map(extract).join('\n'))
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
            'persistState', 'getEnabledRegexScripts', 'getActiveSillyTavernPreset', 'rewriteRegexRemoteHtmlReplacement', 'getActivatedWorldInfo',
            'getContinueInstructionText', 'getImpersonationInstructionText', 'getCurrentSpeakerCharacter']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit prompt dependency: ' + key); } });
        }
        Math.random = () => 0.75;
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-plan', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot;
            const chat = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat');
            const data = (await snapshot.readFields(chat, ['stLocalVars', '_wiTimedEffects', '_wiBudgetWarning'], { maxBytes: 1024 * 1024 })).data;
            await lease.release(); return data;
        }
        const rewriteReplacement = text => String(text).replace('REMOTE', 'rewritten');
        for (const item of cases) {
            await install(item.input);
            const view = await app.acquireConversationView();
            const plan = await prepareRecordPromptPlan(view, 'chat', item.options.kind, { hint: item.options.hint, rewriteReplacement });
            await view.release();
            equal(plan.messages, item.expected.messages, 'Plan messages mismatch ' + item.name);
            check(plan.messages._otPlan === plan, 'Plan not attached');
            equal(plan.diagnostics, item.expected.diagnostics, 'Diagnostics mismatch ' + item.name);
            equal(plan.capacity, item.expected.capacity, 'Capacity mismatch ' + item.name);
            check(JSON.stringify((await stored()).stLocalVars) + JSON.stringify((await stored())._wiTimedEffects) === item.expected.untouched, 'Planning wrote effects ' + item.name);
            const commit = commitRecordPromptPlan(app, plan); await app.flush();
            check(commit.changed === (item.expected.persisted > 0), 'Commit change flag mismatch ' + item.name);
            const after = await stored();
            equal(after.stLocalVars, item.expected.vars, 'Committed variables mismatch ' + item.name);
            equal(after._wiTimedEffects, item.expected.timed, 'Committed timers mismatch ' + item.name);
            equal(after._wiBudgetWarning, item.expected.warning, 'Budget warning must not be committed ' + item.name);
            check(commitRecordPromptPlan(app, plan) === null, 'Second commit was not a no-op');
        }
        // Seed: stable for one revision, different after any save; stale plans cannot commit.
        await install(cases[0].input);
        let view = await app.acquireConversationView();
        const first = await prepareRecordPromptPlan(view, 'chat', 'normal', { rewriteReplacement });
        const again = await prepareRecordPromptPlan(view, 'chat', 'normal', { rewriteReplacement });
        const other = await prepareRecordPromptPlan(view, 'chat', 'continue', { rewriteReplacement });
        check(first.seed === again.seed && first.seed !== other.seed, 'Seed is not revision/kind deterministic');
        await view.release();
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'title'], value: 'changed' }], { expectedRevision: app.status().revision }); await app.flush();
        await rejects(async () => commitRecordPromptPlan(app, first), 'RECORD_STALE_VIEW');
        check(!first.committed, 'Stale plan was marked committed');
        view = await app.acquireConversationView();
        const fresh = await prepareRecordPromptPlan(view, 'chat', 'normal', { rewriteReplacement });
        check(fresh.seed !== first.seed, 'Seed survived a save');
        await rejects(() => prepareRecordPromptPlan(view, 'chat', 'second', { rewriteReplacement }), 'TypeError');
        await rejects(() => prepareRecordPromptPlan(view, 'chat', 'normal', { rewriteReplacement, inputs: { history: { maxScan: 1 } } }), 'RECORD_READ_BUDGET');
        await view.release();
        check(app.status().activeLeases === 0, 'Plan leaked leases'); await app.close();
        check(cases.some(item => item.expected.persisted === 0) && cases.some(item => item.expected.persisted > 0), 'Commit paths not both covered');
        return { cases: cases.length };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record prompt plan:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

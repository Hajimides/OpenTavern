import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = ['ot-record-application', 'ot-phase2-core'].map(id => html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'))[1]).join('\n');
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name); const end = /\r?\n}\r?\n/.exec(html.slice(start));
    assert.ok(end, name); return html.slice(start, start + end.index + end[0].length);
}
const functions = ['defaultSillyTavernPreset', 'presetHasContent', 'countSubstantialSnapshotParts', 'normalizeRuntimeSillyTavernPreset',
    'normalizePromptRole', 'normalizeSillyTavernMarkerId', 'isSillyTavernDynamicMarker', 'isSillyTavernSystemPromptIdentifier',
    'normalizeSillyTavernInjectionTrigger', 'normalizeSillyTavernOrderItems', 'pickSillyTavernPromptOrderGroup', 'applySillyTavernPresetOrderGroup',
    'prepareRecordPromptPreset', 'prepareRecordPresetInputs', 'getRecordCharacterPromptText', 'createRecordCharacterSlotAdapters', 'assembleRecordPresetMessages',
    'buildSillyTavernCharacterSlot', 'buildSillyTavernDialogueExamplesContent', 'buildSillyTavernOrderedPromptMessages',
    'buildSillyTavernPresetMessageBuckets', 'getSillyTavernPresetPlacement', 'parseSillyTavernDepth', 'compareSillyTavernInChatEntries',
    'sillyTavernPromptMatchesTrigger', 'resolveSillyTavernOverridablePrompt', 'applySillyTavernOriginalMacro', 'applySillyTavernPromptFormat',
    'isSillyTavernChatHistoryMarker', 'joinSillyTavernWorldInfoEntries', 'isGroupChat', 'getGroupMembers', 'getCharacterCardText',
    'joinGroupCharacterCardFields', 'getEffectiveSystemPromptForConversation', 'getEffectivePostHistoryInstructionsForConversation',
    'getMessagePlainText', 'getSummaryMessageImages', 'getValidSummaryCoverage', 'getSummaryHistoryMessages', 'prepareRecordPromptHistory'].map(extract).join('\n');
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '\n' + functions +
        '\nvar WI_POS = {BEFORE_CHAR:0,AFTER_CHAR:1,BEFORE_EX:2,AFTER_EX:3,TOP_AN:4,BOTTOM_AN:5,AT_DEPTH:6,OUTLET:7};</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 3000) + '\n' + String(JSON.stringify(b)).slice(0, 3000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-preset-assembly', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const card = name => ({ name, system_prompt: 'system {{char}} {{original}}', post_history_instructions: 'post {{char}} {{original}}',
            description: 'description {{char}}', personality: 'personality', scenario: 'scenario', mes_example: '{{char}}: dialogue' });
        const fixture = () => ({ conv: { id: 'chat', character: card('Alpha'), group: { name: 'Group', activeSpeakerName: 'Beta', scenarioOverride: 'group {{char}}',
            members: [{ order: 1, character: card('Alpha') }, { order: 0, muted: true, character: card('Beta') }] },
            messages: [{ id: 'u', role: 'user', content: 'history', attachments: [{ type: 'image', url: 'image' }] }, { id: 'a', role: 'assistant', content: 'reply' }],
            summaries: [{ text: 'legacy summary' }] }, settings: { userName: 'Reader', userDescription: 'persona {{user}}', lang: 'en', contextLength: 2 } });
        const identifiers = ['main', 'worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario', 'dialogueExamples',
            'worldInfoAfter', 'chatHistory', 'jailbreak', 'nsfw', 'custom', 'depth'];
        function preset() { return { ...defaultSillyTavernPreset(), groupNudgePrompt: 'group nudge {{counter}}', newExampleChatPrompt: 'example header {{char}}',
            wiFormat: 'lore:{0}', personalityFormat: 'personality:{0}', personaDescriptionFormat: 'persona:{0}',
            prompts: identifiers.map((id, i) => ({ id, identifier: id, content: id + ' {{counter}}', order: i,
                ...(id === 'depth' ? { position: 'in_chat', depth: -1, injection_order: 80, role: 'user' } : {}) })),
            promptOrder: identifiers.map((identifier, order) => ({ identifier, order })) }; }
        const scenarios = [
            ['ordered', () => {}], ['single', f => { delete f.conv.group; }],
            ['fallback-main', (f, p) => { p.promptOrder = p.promptOrder.filter(x => x.identifier !== 'main'); }],
            ['disabled-main', (f, p) => { p.promptOrder.find(x => x.identifier === 'main').enabled = false; }],
            ['trigger-skips-main', (f, p) => { p.prompts[0].injection_trigger = ['continue']; }],
            ['forbid-overrides', (f, p) => { p.prompts.forEach(x => x.forbid_overrides = true); }],
            ['depth-main-and-post', (f, p) => { p.promptOrder.filter(x => ['main', 'jailbreak'].includes(x.identifier)).forEach(x => { x.position = 'in_chat'; x.depth = 2; x.role = 'assistant'; }); }],
            ['duplicate-history', (f, p) => { p.promptOrder.push({ identifier: 'chatHistory', order: 99 }); }],
            ['settings-overrides', f => { f.settings.systemPrompt = 'override {{original}}'; f.settings.postHistoryInstructions = 'override post'; }],
            ['no-characters', f => { delete f.conv.group; f.conv.character = null; }],
            ['buckets', (f, p) => { p.promptOrder = []; p.prompts[0].position = 'after_history'; p.prompts[1].enabled = false; }],
            ['empty-preset', (f, p) => { p.prompts = []; p.promptOrder = []; }]
        ];
        let calls = [], persists = 0, expectedPreset, notePlan;
        const replace = (text, name, user, owner) => {
            const ownerName = owner?.character?.name ?? (owner?.characterIndex === undefined ? undefined : owner.context.characters[owner.characterIndex].data.name);
            calls.push(['replace', text, name, user, ownerName]);
            return String(text).replaceAll('{{char}}', name || '').replaceAll('{{user}}', user || 'User');
        };
        const apply = (text, env) => { calls.push(['apply', text]); env.vars.count++;
            return String(text || '').replaceAll('{{counter}}', String(env.vars.count)).replaceAll('{{char}}', env.charName || ''); };
        const note = () => { calls.push(['note']); return structuredClone(notePlan); };
        window.replacePlaceholders = replace; window.applySillyTavernPromptMacros = apply; window.planAuthorsNoteInsertion = note;
        window.ensureSillyTavernPresetSettings = () => expectedPreset; window.persistSillyTavernMacroEnv = () => { persists++; };
        window.createSillyTavernMacroEnv = () => { throw Error('Implicit macro environment'); };
        const wi = { 0: [{ content: 'before lore' }], 1: [{ content: 'after lore' }], 2: [{ content: 'before examples' }], 3: [{ content: 'after examples' }] };
        let cases = 0, last;
        for (const lang of ['en', 'zh-TW', 'zh-CN']) for (const [name, configure] of scenarios) {
            const f = fixture(), p = preset(); configure(f, p); f.settings.lang = lang;
            f.settings.sillyTavernPresetLibrary = { version: 1, activeId: 'builtin', items: [{ id: 'builtin', preset: p }] };
            app.enqueue([{ op: 'set', path: ['settings'], value: f.settings }, { op: 'set', path: ['conversations', 'chat'], value: f.conv }], { expectedRevision: app.status().revision }); await app.flush();
            const view = await app.acquireConversationView(), inputs = await prepareRecordPresetInputs(view, 'chat');
            const { preset: prepared, characters: chars, history } = inputs;
            check(inputs.revision === view.revision, 'Inputs did not retain pinned revision');
            expectedPreset = normalizeRuntimeSillyTavernPreset(structuredClone(p)); notePlan = cases % 2 ? { before: 'note before', after: '', depth: null }
                : { before: '', after: 'note after', depth: { content: 'note depth', role: 'user', depth: 1 } };
            const context = () => ({ conv: f.conv, charName: chars.sharedCharName, userName: 'Reader', isGroup: chars.group.isGroup,
                generationType: cases % 3 ? 'normal' : 'continue', wiByPos: wi, historyMessages: history.historyMessages, summaryMessages: [],
                macroEnv: { vars: { count: 0 }, charName: chars.sharedCharName, userName: 'Reader', conv: null, persist: false } });
            window.state = { settings: f.settings }; calls = []; persists = 0;
            const legacyContext = context(), ordered = expectedPreset.prompts.length && expectedPreset.promptOrder.length;
            const expected = ordered ? buildSillyTavernOrderedPromptMessages(legacyContext) : buildSillyTavernPresetMessageBuckets(legacyContext.charName, legacyContext.userName, legacyContext.macroEnv);
            const expectedCalls = structuredClone(calls), expectedCount = legacyContext.macroEnv.vars.count;
            check(persists === (ordered ? 1 : 0), 'Legacy persistence oracle wrong');
            window.state = new Proxy({}, { get() { throw Error('Legacy state accessed'); } });
            const ensure = window.ensureSillyTavernPresetSettings; window.ensureSillyTavernPresetSettings = () => { throw Error('Legacy preset accessed'); };
            const adapters = { ...createRecordCharacterSlotAdapters(chars, prepared.preset, replace), applyMacros: apply, authorsNote: note };
            calls = []; persists = 0; const ctx = context(); delete ctx.conv;
            let actual;
            try { actual = assembleRecordPresetMessages(prepared, ctx, adapters); } finally { window.ensureSillyTavernPresetSettings = ensure; }
            equal(actual.result, expected, 'Assembly mismatch ' + name + '/' + lang);
            equal(calls, expectedCalls, 'Callback order mismatch ' + name + '/' + lang);
            check(!persists && actual.macroEnv.vars.count === expectedCount, 'Record assembly persisted or lost macro state');
            check(ctx.macroEnv.vars.count === 0 && actual.macroEnv !== ctx.macroEnv, 'Assembly mutated the supplied variable environment');
            check(!Object.hasOwn(ctx, 'anDepthEntry'), 'Assembly changed caller note state');
            const before = app.status().revision.revision;
            if (ordered) {
                await rejects(() => assembleRecordPresetMessages(prepared, context(), adapters, { maxOutputBytes: 1 }), 'RECORD_READ_BUDGET');
                await rejects(() => assembleRecordPresetMessages(prepared, context(), adapters, { maxExpandedBytes: 1 }), 'RECORD_READ_BUDGET');
                await rejects(() => assembleRecordPresetMessages(prepared, context(), adapters, { maxMessages: 1 }), 'RECORD_READ_BUDGET');
                await rejects(() => assembleRecordPresetMessages(prepared, context(), adapters, { maxVariableBytes: 1 }), 'RECORD_READ_BUDGET');
                const failedContext = context();
                await rejects(() => assembleRecordPresetMessages(prepared, failedContext, { ...adapters, applyMacros: (text, env) => { env.vars.uncommitted = 'x'.repeat(1000); return text; } }, { maxVariableBytes: 128 }), 'RECORD_READ_BUDGET');
                check(!failedContext.macroEnv.vars.uncommitted, 'Failed assembly leaked variable changes');
                const unsafe = context(); unsafe.macroEnv.conv = f.conv;
                await rejects(() => assembleRecordPresetMessages(prepared, unsafe, adapters), 'TypeError');
                await rejects(() => assembleRecordPresetMessages(prepared, context(), { applyMacros: apply }), 'TypeError');
                await rejects(() => assembleRecordPresetMessages(prepared, context(), { ...adapters, authorsNote: async () => notePlan }), 'TypeError');
                await rejects(() => assembleRecordPresetMessages(prepared, context(), { ...adapters, applyMacros: async () => '' }), 'TypeError');
                const abort = new AbortController(); abort.abort(); await rejects(() => assembleRecordPresetMessages(prepared, context(), adapters, { signal: abort.signal }), 'AbortError');
                const midway = new AbortController(); await rejects(() => assembleRecordPresetMessages(prepared, context(), { ...adapters, applyMacros: () => { midway.abort(); return 'text'; } }, { signal: midway.signal }), 'AbortError');
            }
            check(app.status().revision.revision === before && !app.status().pendingBatches, 'Assembly wrote to storage');
            last = { prepared, chars, history }; await view.release(); cases++;
        }
        check(app.status().activeLeases === 0, 'Assembly leaked snapshots'); await app.close();
        return { cases, languages: 3, modes: ['ordered', 'buckets'], callbacksAndMacroState: true, noLegacyReadsOrPersistence: true,
            duplicateHistoryAndDepth: true, budgetsAndCancellation: true, leases: 0 };
    });
    console.log('record preset assembly:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

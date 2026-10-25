import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const brace = source.indexOf('{', start);
    let depth = 0;
    for (let i = brace; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error('Unclosed function ' + name);
}

const alice = {
    name: 'Alice',
    system_prompt: '',
    post_history_instructions: '',
    description: 'A detective',
    personality: 'Careful',
    scenario: 'Rainy city'
};

const state = {
    settings: {
        userName: 'Tester',
        userDescription: 'A visitor',
        systemPrompt: '',
        postHistoryInstructions: '',
        contextLength: 20,
        maxTokens: 8192,
        temperature: 0.7,
        sillyTavernPreset: null
    }
};

const context = {
    console,
    Date,
    JSON,
    Number,
    String,
    Array,
    Object,
    Math,
    RegExp,
    parseInt,
    isNaN,
    ST_MACRO_MAX_TEXT: 500000,
    ST_MACRO_MAX_DEPTH: 8,
    ST_MACRO_MAX_STEPS: 20000,
    WI_POS: { BEFORE_CHAR: 0, AFTER_CHAR: 1, BEFORE_EX: 2, AFTER_EX: 3, TOP_AN: 4, BOTTOM_AN: 5, AT_DEPTH: 6, OUTLET: 7 },
    DEFAULT_TWO_STAGE_PROMPT: 'unused',
    state,
    defaultSettings: () => ({}),
    t: key => key,
    isGroupChat: conv => !!(conv && conv.group),
    getGroupMembers: conv => (conv && conv.group && conv.group.members) || [],
    getActiveConv: () => ({ character: alice, stLocalVars: context._conv && context._conv.stLocalVars }),
    getCurrentSpeakerCharacter: () => alice,
    getCharacterCardText(character, field) {
        return character && character[field] ? String(character[field]) : '';
    },
    joinGroupCharacterCardFields() { return ''; },
    getEffectiveSystemPromptForConversation() { return ''; },
    getEffectivePostHistoryInstructionsForConversation() { return ''; },
    applySillyTavernPromptFormat(format, placeholder, content) {
        content = String(content || '').trim();
        if (!content) return '';
        format = String(format == null ? '' : format);
        if (!format.trim()) return content;
        return format.replace(/\{0\}/g, content).replace(new RegExp('\\{\\{' + placeholder + '\\}\\}', 'gi'), content);
    },
    buildSillyTavernCharacterSlot() { return ''; },
    getRegexScriptDisplayName(script) { return String(script.scriptName || script.name || 'regex'); },
    getRegexScriptFindSource(script) { return String(script.findRegex || script.regex || script.find || ''); },
    getRegexScriptReplacement(script) { return String(script.replaceString || script.replacement || script.replace || ''); },
    normalizeMvuData: data => data,
    getMvuDataForMessage: conv => conv && conv.mvu,
    getMvuPathValue(root, path) {
        if (!root) return undefined;
        return String(path || '').split('.').reduce((cur, key) => (cur == null ? undefined : cur[key]), root);
    }
};
vm.createContext(context);

[
    'sillyTavernMacroOpenToken',
    'sillyTavernMacroCloseToken',
    'hashSillyTavernPickSeed',
    'createSillyTavernMacroEnv',
    'persistSillyTavernMacroEnv',
    'findSillyTavernMacroClose',
    'parseSillyTavernMacroBody',
    'splitSillyTavernMacroArgs',
    'splitSillyTavernRandomOptions',
    'coerceSillyTavernVarNumber',
    'serializeSillyTavernVar',
    'lookupSillyTavernGetvar',
    'resolveSillyTavernMacro',
    'evaluateSillyTavernMacros',
    'applySillyTavernPromptMacros',
    'replacePlaceholders',
    'getSillyTavernPresetPromptContent',
    'resolveSillyTavernCharacterFieldOwner',
    'resolveSillyTavernCharacterPromptText',
    'defaultSillyTavernPreset',
    'normalizeSummaryPromptStyle',
    'normalizePromptRole',
    'normalizeSillyTavernMarkerId',
    'isSillyTavernDynamicMarker',
    'isSillyTavernSystemPromptIdentifier',
    'normalizeSillyTavernInjectionTrigger',
    'sillyTavernPromptMatchesTrigger',
    'applySillyTavernOriginalMacro',
    'resolveSillyTavernOverridablePrompt',
    'normalizeRuntimeSillyTavernPreset',
    'ensureSillyTavernPresetSettings',
    'getSillyTavernPresetPlacement',
    'parseSillyTavernDepth',
    'joinSillyTavernWorldInfoEntries',
    'buildSillyTavernDialogueExamplesContent',
    'compareSillyTavernInChatEntries',
    'insertMessagesAtDepth',
    'buildSillyTavernOrderedPromptMessages',
    'normalizeSillyTavernOrderItems',
    'normalizeSillyTavernRegexScripts',
    'collectSillyTavernPromptOrderGroups',
    'pickSillyTavernPromptOrderGroup',
    'selectSillyTavernPromptOrder',
    'applySillyTavernPresetOrderGroup',
    'listIgnoredSillyTavernSamplerKeys',
    'normalizeSillyTavernPreset'
].forEach(name => vm.runInContext(extractFunction(name), context));

const env = context.createSillyTavernMacroEnv({ id: 'c1', stLocalVars: {} }, {
    charName: 'Alice',
    userName: 'Tester',
    historyMessages: [
        { role: 'user', content: 'Hello there' },
        { role: 'assistant', content: 'Hi' }
    ]
});

assert.equal(context.evaluateSillyTavernMacros('{{setvar::style::Noir}}', env), '');
assert.equal(env.vars.style, 'Noir');
assert.equal(context.evaluateSillyTavernMacros('Voice {{getvar::style}}', env), 'Voice Noir');
assert.equal(context.evaluateSillyTavernMacros('{{setvar::empty::}}{{getvar::empty}}x', env), 'x');
assert.equal(context.evaluateSillyTavernMacros('{{// secret}}visible', env), 'visible');
assert.equal(
    context.evaluateSillyTavernMacros('{{setvar::sys_lang::zh-CN}}{{trim}}lang={{getvar::sys_lang}}', env),
    'lang=zh-CN'
);
assert.equal(
    context.evaluateSillyTavernMacros('{{setvar::greet::Hi {{user}}!}}{{getvar::greet}}', env),
    'Hi Tester!'
);
assert.equal(context.evaluateSillyTavernMacros('last={{lastUserMessage}}', env), 'last=Hello there');

const frozen = context.evaluateSillyTavernMacros('{{setvar::leaked::BAD}}keep', env, { mutate: false });
assert.equal(frozen, 'keep');
assert.notEqual(env.vars.leaked, 'BAD');

const options = ['red', 'green', 'blue'];
const originalRandom = Math.random;
Math.random = () => 0;
assert.equal(context.evaluateSillyTavernMacros('{{random::red::green::blue}}', env), 'red');
Math.random = () => 0.99;
assert.equal(context.evaluateSillyTavernMacros('{{random::red,green,blue}}', env), 'blue');
Math.random = originalRandom;

const pickA = context.evaluateSillyTavernMacros('{{pick::one::two::three}}', env);
const pickB = context.evaluateSillyTavernMacros('{{pick::one::two::three}}', context.createSillyTavernMacroEnv({ id: 'c1' }, { charName: 'Alice', userName: 'Tester' }));
assert.equal(['one', 'two', 'three'].includes(pickA), true);
assert.equal(pickA, pickB);

const mvuConv = { mvu: { stat_data: { hp: 7 } }, stLocalVars: {} };
const mvuEnv = context.createSillyTavernMacroEnv(mvuConv, { charName: 'Alice', userName: 'Tester' });
assert.equal(context.evaluateSillyTavernMacros('HP={{getvar::stat_data.hp}}', mvuEnv), 'HP=7');
context.evaluateSillyTavernMacros('{{setvar::stat_data.hp::local}}', mvuEnv);
assert.equal(context.evaluateSillyTavernMacros('{{getvar::stat_data.hp}}', mvuEnv), 'local');

function assemble(preset, history) {
    state.settings.sillyTavernPreset = preset;
    return context.buildSillyTavernOrderedPromptMessages({
        conv: { character: alice, id: 'chat-1' },
        charName: 'Alice',
        userName: 'Tester',
        wiByPos: { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [] },
        summaryMessages: [],
        historyMessages: history || [{ role: 'user', content: 'Hi' }],
        generationType: 'normal',
        isGroup: false
    });
}

const ordered = {
    name: 'ordered',
    prompts: [
        { id: 'init', identifier: 'init', role: 'system', content: '{{setvar::style::Noir}}', marker: false, enabled: true, order: 0 },
        {
            id: 'inject',
            identifier: 'inject',
            role: 'system',
            content: '{{setvar::style::FromDepth}}',
            marker: false,
            enabled: true,
            order: 1,
            injection_position: 1,
            injection_depth: 0
        },
        { id: 'jailbreak', identifier: 'jailbreak', role: 'system', content: 'Voice: {{getvar::style}}', marker: false, enabled: true, order: 2 },
        { id: 'chatHistory', identifier: 'chatHistory', role: 'system', content: '', marker: true, enabled: true, order: 3 }
    ],
    promptOrder: [
        { identifier: 'init', enabled: true, order: 0 },
        { identifier: 'inject', enabled: true, order: 1, position: 1, depth: 0 },
        { identifier: 'jailbreak', enabled: true, order: 2 },
        { identifier: 'chatHistory', enabled: true, order: 3 }
    ],
    promptOrderGroups: []
};
const assembled = assemble(ordered);
assert.equal(assembled.messages.some(m => /\{\{setvar::/.test(m.content || '')), false);
assert.equal(assembled.messages.find(m => m._stSource === 'jailbreak').content, 'Voice: FromDepth');
assert.equal(assembled.inChat.length, 0);

function blob(messages) {
    return messages.map(m => m.content || '').join('\n');
}

function loadPreset(fileName) {
    const full = path.join(root, fileName);
    if (!fs.existsSync(full)) return null;
    return context.normalizeSillyTavernPreset(JSON.parse(fs.readFileSync(full, 'utf8')));
}

const fox = loadPreset('[主预设] V19.1 狐神抚 · 毓忻-輕量版.json');
if (fox) {
    fox.regexScriptsEnabled = true;
    const foxResult = assemble(fox, [{ role: 'user', content: '继续' }]);
    const foxText = blob(foxResult.messages);
    assert.equal(/\{\{setvar::others1::/.test(foxText), false, 'fox setvar others1 must not be sent');
    assert.match(foxText, /狐策行动选项|fox_selc/);
    assert.equal(/\{\{getvar::others1\}\}/.test(foxText), false);
}

const dual = loadPreset('双人成行v10.0—青云上 (1) (1).json');
if (dual) {
    const dualResult = assemble(dual, [{ role: 'user', content: '继续' }]);
    const dualText = blob(dualResult.messages);
    assert.equal(/\{\{\s*\/\//.test(dualText), false, 'comments must be stripped');
    assert.equal(/\{\{setvar::base_writing::/.test(dualText), false);
    assert.equal(/\{\{getvar::base_writing\}\}/.test(dualText), false);
}

assert.equal(
    context.replacePlaceholders('{{setvar::fromHistory::1}}{{getvar::fromHistory}}', 'Alice', 'Tester'),
    ''
);

console.log('st-local-macros: all assertions passed');

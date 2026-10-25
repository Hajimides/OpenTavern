import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

const worldBook = {
    entries: {
        0: { uid: 0, key: [], content: 'lore', comment: 'sample' }
    }
};
const communityPreset = {
    name: 'Community',
    temperature: 0.8,
    openai_max_context: 2000000,
    openai_max_tokens: 300000,
    prompts: [
        { identifier: 'main', name: 'Main Prompt', content: '', role: 'system', marker: false, enabled: true },
        { identifier: 'nsfw', name: 'Auxiliary Prompt', content: '', role: 'system', marker: false, enabled: true },
        { identifier: 'jailbreak', name: 'Post-History Instructions', content: '', role: 'system', marker: false, enabled: true },
        { identifier: 'chatHistory', name: 'Chat History', content: '', role: 'system', marker: true, enabled: true }
    ],
    prompt_order: [
        {
            character_id: 100000,
            order: [
                { identifier: 'main', enabled: true },
                { identifier: 'nsfw', enabled: true },
                { identifier: 'chatHistory', enabled: true },
                { identifier: 'jailbreak', enabled: true }
            ]
        },
        {
            character_id: 100001,
            order: [
                { identifier: 'main', enabled: false },
                { identifier: 'nsfw', enabled: true },
                { identifier: 'chatHistory', enabled: true },
                { identifier: 'jailbreak', enabled: false }
            ]
        }
    ]
};

const alice = {
    name: 'Alice',
    system_prompt: 'Card system {{original}}',
    post_history_instructions: 'Card PHI {{original}}',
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
    getActiveConv: () => ({ character: alice }),
    getCurrentSpeakerCharacter: () => alice,
    getCharacterCardText(character, field) {
        return character && character[field] ? String(character[field]) : '';
    },
    joinGroupCharacterCardFields() { return ''; },
    getEffectiveSystemPrompt(character) {
        const custom = String(state.settings.systemPrompt || '').trim();
        if (custom) return custom;
        return character && character.system_prompt ? String(character.system_prompt) : '';
    },
    getEffectivePostHistoryInstructions(character) {
        const custom = String(state.settings.postHistoryInstructions || '').trim();
        if (custom) return custom;
        return character && character.post_history_instructions ? String(character.post_history_instructions) : '';
    },
    getEffectiveSystemPromptForConversation(conv) {
        const custom = String(state.settings.systemPrompt || '').trim();
        if (custom) return custom;
        return conv && conv.character ? String(conv.character.system_prompt || '') : '';
    },
    getEffectivePostHistoryInstructionsForConversation(conv) {
        const custom = String(state.settings.postHistoryInstructions || '').trim();
        if (custom) return custom;
        return conv && conv.character ? String(conv.character.post_history_instructions || '') : '';
    },
    applySillyTavernPromptFormat(format, placeholder, content) {
        content = String(content || '').trim();
        if (!content) return '';
        format = String(format == null ? '' : format);
        if (!format.trim()) return content;
        return format.replace(/\{0\}/g, content).replace(new RegExp('\\{\\{' + placeholder + '\\}\\}', 'gi'), content);
    },
    buildSillyTavernCharacterSlot(conv, slot) {
        if (slot === 'chardescription') return alice.description;
        if (slot === 'charpersonality') return alice.personality;
        if (slot === 'scenario') return alice.scenario;
        if (slot === 'personadescription') return state.settings.userDescription;
        return '';
    },
    getRegexScriptDisplayName(script) { return String(script.scriptName || script.name || 'regex'); },
    getRegexScriptFindSource(script) { return String(script.findRegex || script.regex || script.find || ''); },
    getRegexScriptReplacement(script) { return String(script.replaceString || script.replacement || script.replace || ''); }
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
    'isSillyTavernMainPromptOrderEnabled',
    'buildRegexScriptPattern',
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
    'listIgnoredSillyTavernSamplerKeys',
    'classifySillyTavernJson',
    'getSillyTavernRegexScriptList',
    'normalizeSillyTavernRegexScripts',
    'normalizeSillyTavernOrderItems',
    'collectSillyTavernPromptOrderGroups',
    'pickSillyTavernPromptOrderGroup',
    'selectSillyTavernPromptOrder',
    'applySillyTavernPresetOrderGroup',
    'normalizeRuntimeSillyTavernPreset',
    'ensureSillyTavernPresetSettings',
    'getSillyTavernPresetPlacement',
    'parseSillyTavernDepth',
    'joinSillyTavernWorldInfoEntries',
    'buildSillyTavernDialogueExamplesContent',
    'compareSillyTavernInChatEntries',
    'buildSillyTavernOrderedPromptMessages',
    'normalizeSillyTavernPreset'
].forEach(name => vm.runInContext(extractFunction(name), context));

assert.equal(context.classifySillyTavernJson(communityPreset), 'openai_preset');
assert.equal(context.classifySillyTavernJson(worldBook), 'world_info');
assert.equal(context.classifySillyTavernJson([{ findRegex: '/a/', replaceString: 'b' }]), 'regex');
assert.equal(context.classifySillyTavernJson({
    scriptName: 'Ny-去除之前的四个选项',
    findRegex: '<small>[\\s\\S]*?</small>',
    replaceString: '',
    placement: [1, 2],
    markdownOnly: true,
    promptOnly: true,
    minDepth: 2
}), 'regex');
const sidecarScripts = context.normalizeSillyTavernRegexScripts({
    id: 'fa003b02-00f0-4dfc-b155-48466e29c822',
    scriptName: 'Ny-去除之前的四个选项',
    findRegex: '<small>[\\s\\S]*?</small>',
    replaceString: '',
    placement: [1, 2],
    markdownOnly: true,
    promptOnly: true,
    minDepth: 2
});
assert.equal(sidecarScripts.length, 1);
assert.equal(sidecarScripts[0].scriptName, 'Ny-去除之前的四个选项');
assert.equal(sidecarScripts[0].minDepth, 2);
const set3Sidecar = path.join(root, 'sqk/set3/V1/regex-ny-去除之前的四个选项.json');
if (fs.existsSync(set3Sidecar)) {
    const sidecarJson = JSON.parse(fs.readFileSync(set3Sidecar, 'utf8'));
    assert.equal(context.classifySillyTavernJson(sidecarJson), 'regex');
    assert.equal(context.normalizeSillyTavernRegexScripts(sidecarJson)[0].scriptName, 'Ny-去除之前的四个选项');
}
assert.equal(context.classifySillyTavernJson({ story_string: '{{system}}', input_sequence: 'User:' }), 'text_completion');
assert.equal(context.classifySillyTavernJson({ hello: true }), 'unknown');

const dual = context.collectSillyTavernPromptOrderGroups(communityPreset.prompt_order);
assert.equal(dual.length, 2);
const picked = context.pickSillyTavernPromptOrderGroup(dual);
assert.equal(Number(picked.characterId), 100001);
const onlyLegacy = context.pickSillyTavernPromptOrderGroup([{ characterId: 100000, items: [{ identifier: 'main', enabled: true }] }]);
assert.equal(Number(onlyLegacy.characterId), 100000);

const imported = context.normalizeSillyTavernPreset(communityPreset);
assert.equal(Number(imported.promptOrderCharacterId), 100001);
assert.ok(imported.ignoredSamplerKeys.includes('temperature'));
assert.ok(imported.ignoredSamplerKeys.includes('openai_max_context'));
assert.equal(imported.promptOrderGroups.length, 2);
const mainInDefault = imported.promptOrder.find(item => item.identifier === 'main');
const jailbreakInDefault = imported.promptOrder.find(item => item.identifier === 'jailbreak');
assert.equal(mainInDefault.enabled, false);
assert.equal(jailbreakInDefault.enabled, false);

const beforeContext = state.settings.contextLength;
const beforeTokens = state.settings.maxTokens;
const beforeTemp = state.settings.temperature;
state.settings.sillyTavernPreset = imported;
assert.equal(state.settings.contextLength, beforeContext);
assert.equal(state.settings.maxTokens, beforeTokens);
assert.equal(state.settings.temperature, beforeTemp);

const mainPrompt = {
    identifier: 'main',
    role: 'system',
    content: 'Preset main',
    forbid_overrides: false,
    enabled: true
};
assert.equal(
    context.resolveSillyTavernOverridablePrompt('Preset main', 'Card system {{original}}', false),
    'Card system Preset main'
);
assert.equal(
    context.resolveSillyTavernOverridablePrompt('Preset main', 'Card system {{original}}', true),
    'Preset main'
);
assert.equal(
    context.resolveSillyTavernOverridablePrompt('Preset main', '', false),
    'Preset main'
);

function assemble(preset, extras) {
    state.settings.sillyTavernPreset = preset;
    state.settings.systemPrompt = extras && extras.systemPrompt != null ? extras.systemPrompt : '';
    state.settings.postHistoryInstructions = extras && extras.postHistoryInstructions != null ? extras.postHistoryInstructions : '';
    return context.buildSillyTavernOrderedPromptMessages({
        conv: { character: alice },
        charName: 'Alice',
        userName: 'Tester',
        wiByPos: { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [] },
        summaryMessages: [],
        historyMessages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello STATUS' }],
        generationType: extras && extras.generationType || 'normal',
        isGroup: false
    });
}

const overridePreset = {
    name: 'override',
    prompts: [
        { id: 'main', identifier: 'main', role: 'system', content: 'Preset main', marker: false, forbid_overrides: false, enabled: true, order: 0 },
        { id: 'chatHistory', identifier: 'chatHistory', role: 'system', content: '', marker: true, enabled: true, order: 1 },
        { id: 'jailbreak', identifier: 'jailbreak', role: 'system', content: 'Preset PHI', marker: false, forbid_overrides: false, enabled: true, order: 2 }
    ],
    promptOrder: [
        { identifier: 'main', enabled: true, order: 0 },
        { identifier: 'chatHistory', enabled: true, order: 1 },
        { identifier: 'jailbreak', enabled: true, order: 2 }
    ],
    promptOrderGroups: []
};
let result = assemble(overridePreset);
assert.match(result.messages.find(m => m._stSource === 'main').content, /Card system Preset main/);
assert.match(result.messages.find(m => m._stSource === 'jailbreak').content, /Card PHI Preset PHI/);

overridePreset.prompts[0].forbid_overrides = true;
overridePreset.prompts[2].forbid_overrides = true;
result = assemble(overridePreset);
assert.equal(result.messages.find(m => m._stSource === 'main').content, 'Preset main');
assert.equal(result.messages.find(m => m._stSource === 'jailbreak').content, 'Preset PHI');

result = assemble(overridePreset, { systemPrompt: 'Settings system {{original}}' });
assert.equal(result.messages.find(m => m._stSource === 'main').content, 'Preset main');

overridePreset.prompts[0].forbid_overrides = false;
result = assemble(overridePreset, { systemPrompt: 'Settings system {{original}}' });
assert.equal(result.messages.find(m => m._stSource === 'main').content, 'Settings system Preset main');

const closedJailbreak = {
    name: 'closed-jb',
    prompts: [
        { id: 'chatHistory', identifier: 'chatHistory', role: 'system', content: '', marker: true, enabled: true, order: 0 },
        { id: 'jailbreak', identifier: 'jailbreak', role: 'system', content: 'Preset PHI', marker: false, enabled: false, order: 1 }
    ],
    promptOrder: [
        { identifier: 'chatHistory', enabled: true, order: 0 },
        { identifier: 'jailbreak', enabled: false, order: 1 }
    ],
    promptOrderGroups: []
};
result = assemble(closedJailbreak);
assert.equal(result.messages.some(m => m._stSource === 'jailbreak'), false);
assert.equal(result.messages.some(m => /Card PHI|Preset PHI/.test(m.content || '')), false);

const nsfwPreset = {
    name: 'nsfw',
    prompts: [
        { id: 'nsfw', identifier: 'nsfw', role: 'system', content: 'Auxiliary style', marker: false, enabled: true, order: 0 },
        { id: 'chatHistory', identifier: 'chatHistory', role: 'system', content: '', marker: true, enabled: true, order: 1 }
    ],
    promptOrder: [
        { identifier: 'nsfw', enabled: true, order: 0 },
        { identifier: 'chatHistory', enabled: true, order: 1 }
    ],
    promptOrderGroups: []
};
result = assemble(nsfwPreset);
assert.equal(result.messages.some(m => m.content === 'Auxiliary style'), true);
assert.equal(result.messages[0]._stSource, 'characterSystemPrompt');
assert.match(result.messages[0].content, /Card system/);

const triggerPreset = {
    name: 'trigger',
    prompts: [
        { id: 'only-continue', identifier: 'only-continue', role: 'system', content: 'Continue only', marker: false, enabled: true, order: 0, injection_trigger: ['continue'] },
        { id: 'chatHistory', identifier: 'chatHistory', role: 'system', content: '', marker: true, enabled: true, order: 1 }
    ],
    promptOrder: [
        { identifier: 'only-continue', enabled: true, order: 0 },
        { identifier: 'chatHistory', enabled: true, order: 1 }
    ],
    promptOrderGroups: []
};
result = assemble(triggerPreset, { generationType: 'normal' });
assert.equal(result.messages.some(m => m.content === 'Continue only'), false);
result = assemble(triggerPreset, { generationType: 'continue' });
assert.equal(result.messages.some(m => m.content === 'Continue only'), true);

const regexScripts = context.normalizeSillyTavernRegexScripts([
    { scriptName: 'strip-status', findRegex: 'STATUS', replaceString: 'CLEAN', promptOnly: true, placement: [2] }
]);
assert.equal(regexScripts.length, 1);
assert.equal(regexScripts[0].findRegex, 'STATUS');

assert.equal(context.replacePlaceholders('{{newline}}{{noop}}{{persona}}', 'Alice', 'Tester'), '\nA visitor');
assert.equal(context.applySillyTavernOriginalMacro('Keep {{original}}', 'BASE'), 'Keep BASE');

const varPreset = {
    name: 'vars',
    prompts: [
        { id: 'init', identifier: 'init', role: 'system', content: '{{setvar::style::Noir}}{{trim}}', marker: false, enabled: true, order: 0 },
        { id: 'jailbreak', identifier: 'jailbreak', role: 'system', content: 'Voice: {{getvar::style}}', marker: false, enabled: true, order: 1 },
        { id: 'chatHistory', identifier: 'chatHistory', role: 'system', content: '', marker: true, enabled: true, order: 2 }
    ],
    promptOrder: [
        { identifier: 'init', enabled: true, order: 0 },
        { identifier: 'jailbreak', enabled: true, order: 1 },
        { identifier: 'chatHistory', enabled: true, order: 2 }
    ],
    promptOrderGroups: []
};
result = assemble(varPreset);
assert.equal(result.messages.some(m => /\{\{setvar::/.test(m.content || '')), false);
assert.equal(result.messages.find(m => m._stSource === 'jailbreak').content, 'Card PHI Voice: Noir');
assert.equal(result.messages.some(m => m.content === 'Noir'), false);

const hijackedMainPreset = {
    name: 'hijacked-main',
    prompts: [
        {
            id: 'main',
            identifier: 'main',
            name: '➡️扩写/转述输入',
            role: 'user',
            content: '你需注意，本轮回复是完整扩写任务。',
            marker: false,
            forbid_overrides: true,
            enabled: false,
            order: 0
        },
        { id: 'charDescription', identifier: 'charDescription', role: 'system', content: '', marker: true, enabled: true, order: 1 },
        { id: 'chatHistory', identifier: 'chatHistory', role: 'system', content: '', marker: true, enabled: true, order: 2 }
    ],
    promptOrder: [
        { identifier: 'main', enabled: false, order: 0 },
        { identifier: 'charDescription', enabled: true, order: 1 },
        { identifier: 'chatHistory', enabled: true, order: 2 }
    ],
    promptOrderGroups: []
};
assert.equal(context.isSillyTavernMainPromptOrderEnabled(hijackedMainPreset), false);
result = assemble(hijackedMainPreset);
const fallbackSystem = result.messages.find(m => m._stSource === 'characterSystemPrompt');
assert.ok(fallbackSystem, 'disabled main must still inject the character system prompt');
assert.equal(fallbackSystem.role, 'system');
assert.match(fallbackSystem.content, /Card system/);
assert.equal(result.messages.some(m => String(m.content || '').includes('完整扩写任务')), false);
assert.equal(result.messages[0]._stSource, 'characterSystemPrompt');
assert.equal(result.messages.some(m => m.content === 'A detective'), true);

const wrapPattern = context.buildRegexScriptPattern('^([\\s\\S]*)$');
assert.equal('hello'.replace(wrapPattern, '<最新互动>\n$1\n</最新互动>'), '<最新互动>\nhello\n</最新互动>');
assert.equal(fallbackSystem.content.includes('<最新互动>'), false);

const charMacros = context.replacePlaceholders(
    'P={{charPrompt}} J={{charJailbreak}}',
    'Bob',
    'Tester',
    {
        conv: { character: { name: 'Bob', system_prompt: 'Stay in character.', post_history_instructions: 'Keep secrets.' } },
        skipStMacros: true
    }
);
assert.equal(charMacros, 'P=Stay in character. J=Keep secrets.');
assert.equal(
    context.replacePlaceholders('{{charPrompt}}', 'Alice', 'Tester', { conv: { character: alice }, skipStMacros: true }),
    alice.system_prompt
);
assert.notEqual(
    context.replacePlaceholders('{{charPrompt}}', 'Alice', 'Tester', { conv: { character: alice }, skipStMacros: true }),
    context.getSillyTavernPresetPromptContent('main')
);

console.log('sillytavern-preset-compat: all assertions passed');

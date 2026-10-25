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

const preset = {
    name: 'Prompt Manager Test',
    prompts: [{
        id: 'dialogueExamples',
        identifier: 'dialogueExamples',
        name: 'Chat Examples',
        role: 'system',
        content: '',
        marker: true,
        enabled: true,
        order: 0
    }],
    promptOrder: [{ identifier: 'dialogueExamples', enabled: true, order: 0 }]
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
    DEFAULT_TWO_STAGE_PROMPT: 'unused',
    WI_POS: { BEFORE_EX: 'before_examples', AFTER_EX: 'after_examples' },
    state: {
        settings: {
            userName: 'Tester',
            twoStageSystemPrompt: 'unused',
            sillyTavernPreset: structuredClone(preset)
        }
    },
    defaultSettings: () => ({}),
    isGroupChat: conv => !!(conv && conv.group),
    getGroupMembers: conv => conv.group.members,
    getActiveConv: () => null,
    getEffectiveSystemPromptForConversation: () => '',
    getEffectivePostHistoryInstructionsForConversation: () => '',
    t: key => key,
    ST_MACRO_MAX_TEXT: 500000,
    ST_MACRO_MAX_DEPTH: 8,
    ST_MACRO_MAX_STEPS: 20000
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
    'normalizeSillyTavernOrderItems',
    'collectSillyTavernPromptOrderGroups',
    'pickSillyTavernPromptOrderGroup',
    'applySillyTavernPresetOrderGroup',
    'normalizeRuntimeSillyTavernPreset',
    'ensureSillyTavernPresetSettings',
    'getSillyTavernPresetPlacement',
    'parseSillyTavernDepth',
    'joinSillyTavernWorldInfoEntries',
    'buildSillyTavernDialogueExamplesContent',
    'compareSillyTavernInChatEntries',
    'buildSillyTavernOrderedPromptMessages'
].forEach(name => vm.runInContext(extractFunction(name), context));

const alice = {
    name: 'Alice',
    mes_example: '{{char}} greets {{user}}.\n{{user}}: Keep this as card text.'
};
const bob = {
    name: 'Bob',
    mes_example: '{{char}} answers {{user}}.\n{{char}}: Still raw mes_example content.'
};
const group = { group: { members: [{ character: alice }, { character: bob }] } };

const assembled = context.buildSillyTavernOrderedPromptMessages({
    conv: group,
    charName: 'Alice',
    userName: 'Tester',
    wiByPos: { before_examples: [], after_examples: [] },
    summaryMessages: [],
    historyMessages: [],
    postHistoryMessage: null
});

assert.equal(assembled.messages.length, 1, 'Chat Examples must produce one API message');
assert.equal(assembled.messages[0].role, 'system');
assert.equal(assembled.messages[0]._isDialogueExample, true);
assert.equal(
    assembled.messages[0].content,
    '<mes_example>\n' +
    'Alice greets Tester.\nTester: Keep this as card text.\n\n' +
    'Bob answers Tester.\nBob: Still raw mes_example content.\n' +
    '</mes_example>'
);
assert.doesNotMatch(assembled.messages[0].content, /"role"\s*:/, 'mes_example must not be parsed into role dialogue JSON');

const single = context.buildSillyTavernDialogueExamplesContent({ character: alice }, 'Alice', 'Tester');
assert.equal(single, '<mes_example>\nAlice greets Tester.\nTester: Keep this as card text.\n</mes_example>');

console.log('preset-chat-examples: all assertions passed');

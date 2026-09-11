/**
 * Custom settings override character-card system_prompt / post_history_instructions.
 * Empty settings fall back to the card.
 */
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

const alice = {
    name: 'Alice',
    system_prompt: 'Card system for {{char}}.',
    post_history_instructions: 'Card PHI for {{char}}.',
    personality: 'Careful',
    description: 'A detective'
};
const bob = {
    name: 'Bob',
    system_prompt: 'Bob card system.',
    post_history_instructions: 'Bob card PHI.'
};

const context = {
    console,
    Date,
    JSON,
    String,
    Array,
    Object,
    state: {
        settings: {
            userName: 'Tester',
            systemPrompt: '',
            postHistoryInstructions: '',
            twoStagePostHistoryInstructions: ''
        }
    },
    isGroupChat(conv) { return !!(conv && conv.group); },
    getGroupMembers(conv) { return conv && conv.group && conv.group.members ? conv.group.members : []; },
    getCurrentSpeakerCharacter(conv) { return conv && conv.character ? conv.character : alice; },
    normalizeSillyTavernMarkerId(identifier) {
        return String(identifier || '').toLowerCase().replace(/[\s_-]/g, '');
    },
    getSillyTavernPresetPromptContent() { return ''; }
};
vm.createContext(context);
[
    'sillyTavernMacroOpenToken',
    'sillyTavernMacroCloseToken',
    'resolveSillyTavernCharacterFieldOwner',
    'resolveSillyTavernCharacterPromptText',
    'replacePlaceholders',
    'getCharacterCardText',
    'joinGroupCharacterCardFields',
    'getEffectiveSystemPrompt',
    'getEffectiveSystemPromptForConversation',
    'getEffectivePostHistoryInstructions',
    'getEffectivePostHistoryInstructionsForConversation',
    'buildPostHistoryInstructionsMessage',
    'buildSystemPrompt'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

function setSettings(overrides) {
    context.state.settings.systemPrompt = '';
    context.state.settings.postHistoryInstructions = '';
    context.state.settings.twoStagePostHistoryInstructions = '';
    Object.assign(context.state.settings, overrides || {});
}

// --- settings empty: use card ---
setSettings();
assert.equal(context.getEffectiveSystemPrompt(alice), 'Card system for {{char}}.');
assert.equal(context.getEffectivePostHistoryInstructions(alice), 'Card PHI for {{char}}.');

const cardSys = context.buildSystemPrompt(alice);
assert.match(cardSys, /Card system for Alice\./);
assert.match(cardSys, /A detective/);

const cardPhi = context.buildPostHistoryInstructionsMessage({ character: alice });
assert.equal(cardPhi.role, 'system');
assert.equal(cardPhi.content, 'Card PHI for Alice.');

// --- settings override card ---
setSettings({
    systemPrompt: 'User system for {{char}}.',
    postHistoryInstructions: 'User PHI for {{char}}.'
});
assert.equal(context.getEffectiveSystemPrompt(alice), 'User system for {{char}}.');
assert.equal(context.getEffectivePostHistoryInstructions(alice), 'User PHI for {{char}}.');
assert.match(context.buildSystemPrompt(alice), /User system for Alice\./);
assert.doesNotMatch(context.buildSystemPrompt(alice), /Card system/);
assert.equal(
    context.buildPostHistoryInstructionsMessage({ character: alice }).content,
    'User PHI for Alice.'
);

// --- whitespace-only settings still fall back to the card ---
setSettings({ systemPrompt: '   ', postHistoryInstructions: '\n\t' });
assert.equal(context.getEffectiveSystemPrompt(alice), 'Card system for {{char}}.');
assert.equal(context.getEffectivePostHistoryInstructions(alice), 'Card PHI for {{char}}.');

// --- empty settings + empty card: inject nothing ---
setSettings();
assert.equal(context.getEffectiveSystemPrompt({ name: 'Empty' }), '');
assert.equal(context.getEffectivePostHistoryInstructions({ name: 'Empty' }), '');
assert.equal(context.buildPostHistoryInstructionsMessage({ character: { name: 'Empty' } }), null);

// --- second-stage custom overrides card; empty uses card ---
setSettings({ twoStagePostHistoryInstructions: 'Stage-two user PHI' });
assert.equal(context.getEffectivePostHistoryInstructions(alice, 'second'), 'Stage-two user PHI');
assert.equal(context.getEffectivePostHistoryInstructions(alice), 'Card PHI for {{char}}.');
setSettings();
assert.equal(context.getEffectivePostHistoryInstructions(alice, 'second'), 'Card PHI for {{char}}.');

// --- group: custom overrides every card; empty joins all cards ---
const group = {
    character: alice,
    group: { members: [{ character: alice }, { character: bob }] }
};
setSettings({ systemPrompt: 'Shared user system', postHistoryInstructions: 'Shared user PHI' });
assert.equal(context.getEffectiveSystemPromptForConversation(group), 'Shared user system');
assert.equal(context.getEffectivePostHistoryInstructionsForConversation(group), 'Shared user PHI');

setSettings();
const groupSys = context.getEffectiveSystemPromptForConversation(group);
assert.match(groupSys, /=== Alice ===/);
assert.match(groupSys, /Card system for Alice\./);
assert.match(groupSys, /=== Bob ===/);
assert.match(groupSys, /Bob card system\./);

const groupPhi = context.getEffectivePostHistoryInstructionsForConversation(group);
assert.match(groupPhi, /=== Alice ===/);
assert.match(groupPhi, /Card PHI for Alice\./);
assert.match(groupPhi, /=== Bob ===/);
assert.match(groupPhi, /Bob card PHI\./);

console.log('prompt-card-overrides: all assertions passed');

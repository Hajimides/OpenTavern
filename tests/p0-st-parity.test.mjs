/**
 * P0 SillyTavern parity: jsonl import, Author's Note wrapping,
 * delayUntilRecursion is covered in world-info-activation-override.test.mjs,
 * depth prompt round-trip in phase0-card-compat.test.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const jsonl = fs.readFileSync(path.join(testDir, 'fixtures/st-chat.jsonl'), 'utf8');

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

const context = {
    console,
    Date,
    JSON,
    Number,
    String,
    Array,
    Object,
    Math,
    parseInt,
    isNaN,
    WI_POS: { BEFORE_CHAR: 0, AFTER_CHAR: 1, BEFORE_EX: 2, AFTER_EX: 3, TOP_AN: 4, BOTTOM_AN: 5, AT_DEPTH: 6, OUTLET: 7 },
    CONVERSATION_SCHEMA_VERSION: 2,
    state: {
        settings: {
            userName: 'Tester',
            authorsNote: { text: 'Default note', position: 'after', depth: 4, role: 'system', interval: 1, enabled: true }
        },
        characters: {},
        conversations: {},
        conversationOrder: []
    },
    t(key) { return key; },
    makeId() { return 'conv-jsonl'; },
    cloneJsonData(value) { return JSON.parse(JSON.stringify(value)); },
    isPlainObject(value) { return !!value && typeof value === 'object' && !Array.isArray(value); },
    ensureMessageIdentity(msg) {
        if (msg && !msg.id) msg.id = 'm-' + Math.random().toString(36).slice(2, 8);
        return msg;
    },
    persistState() {},
    renderLibraryGrids() {},
    requestRender() {},
    switchView() {},
    normalizeConversation(conv) { return conv; },
    joinSillyTavernWorldInfoEntries(entries) {
        return (entries || []).map(function(e) { return e && e.content; }).filter(Boolean).join('\n\n');
    },
    createSillyTavernMacroEnv() { return { persist: true }; },
    applySillyTavernPromptMacros(text) { return text; },
    persistSillyTavernMacroEnv() {},
    replacePlaceholders(text) { return text; },
    getConversationMessageCount(conv) { return ((conv && conv.messages) || []).length; }
};
vm.createContext(context);

[
    'defaultAuthorsNote',
    'mapSillyTavernNotePosition',
    'mapSillyTavernNoteRole',
    'normalizeAuthorsNote',
    'ensureAuthorsNoteSettings',
    'getChatAuthorsNote',
    'getEffectiveAuthorsNote',
    'shouldInsertAuthorsNote',
    'defaultConversation',
    'looksLikeSillyTavernJsonl',
    'parseSillyTavernJsonl',
    'convertSillyTavernJsonlToConversation',
    'composeAuthorsNoteBlock',
    'planAuthorsNoteInsertion',
    'getImpersonationInstructionText'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.looksLikeSillyTavernJsonl(jsonl, 'chat.jsonl'), true);
assert.equal(context.looksLikeSillyTavernJsonl('{"type":"opentavern-full-export"}', 'backup.json'), false);

const parsed = context.parseSillyTavernJsonl(jsonl);
assert.equal(parsed.header.character_name, 'Phase Zero');
assert.equal(parsed.records.length, 3);

const conv = context.convertSillyTavernJsonlToConversation(parsed);
assert.equal(conv.character.name, 'Phase Zero');
assert.equal(conv.messages.length, 3);
assert.equal(conv.messages[0].role, 'assistant');
assert.equal(conv.messages[1].role, 'user');
assert.equal(conv.messages[1].content, 'Hi there.');
assert.equal(conv.messages[0].swipes.length, 2);
assert.equal(conv.messages[2].cot, 'Stay in character.');
assert.equal(conv.authorsNote.text, 'Keep the lamp filled.');
assert.equal(conv.authorsNote.position, 'after');

const wiByPos = {
    4: [{ content: 'Top of AN' }],
    5: [{ content: 'Bottom of AN' }]
};
const plan = context.planAuthorsNoteInsertion(conv, wiByPos, 'Phase Zero', 'Tester');
assert.match(plan.after, /Top of AN/);
assert.match(plan.after, /Keep the lamp filled/);
assert.match(plan.after, /Bottom of AN/);
assert.equal(plan.before, '');
assert.equal(plan.depth, null);

const beforeNote = context.normalizeAuthorsNote({ text: 'Before block', position: 'before' });
const beforePlan = context.planAuthorsNoteInsertion({ authorsNote: beforeNote }, wiByPos, 'A', 'U');
assert.match(beforePlan.before, /Before block/);
assert.equal(beforePlan.after, '');

const depthNote = context.normalizeAuthorsNote({ text: 'At depth', position: 'depth', depth: 2, role: 'system' });
const depthPlan = context.planAuthorsNoteInsertion({ authorsNote: depthNote }, {}, 'A', 'U');
assert.equal(depthPlan.depth.depth, 2);
assert.match(depthPlan.depth.content, /At depth/);

const instruction = context.getImpersonationInstructionText();
assert.match(instruction, /\{\{user\}\}/);
assert.match(instruction, /\{\{char\}\}/);

assert.match(source, /id="composerPlusBtn"/);
assert.match(source, /id="composerPlusMenu"/);
assert.match(source, /id="composerPlusImpersonateItem"/);
assert.match(source, /id="composerPlusUploadItem"/);
assert.doesNotMatch(source, /id="impersonateBtn"/);
assert.doesNotMatch(source, /id="showImpersonateBtn"/);
assert.doesNotMatch(source, /showImpersonateBtn:\s*false/);
assert.match(source, /id="authorsNoteDialog"/);
assert.match(source, /id="charEditGreetingsList"/);
assert.match(source, /id="charEditDepthPrompt"/);
assert.match(source, /delayUntilRecursion && override !== 'constant'/);
assert.match(source, /accept="\.json,\.jsonl/);

console.log('p0-st-parity: all assertions passed');

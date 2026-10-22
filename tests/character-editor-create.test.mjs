import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
/**
 * Creating a character from the library must not preload the active chat's card.
 */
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
    const from = source.slice(Math.max(0, start - 6), start) === 'async ' ? start - 6 : start;
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(from, next).trim();
}

assert.match(
    source,
    /openCharacterEditor\(\{\s*mode:\s*'create'\s*\}\)/,
    'Library "新建角色" must open the editor in create mode'
);

function field(value = '', extras = {}) {
    return Object.assign({ value, checked: false, disabled: false, focus() {} }, extras);
}

function classList(initial) {
    const set = new Set(initial || []);
    return {
        add(name) { set.add(name); },
        remove(name) { set.delete(name); },
        contains(name) { return set.has(name); }
    };
}

const existingCharacter = {
    name: 'Phase Zero',
    description: 'Original description',
    personality: 'Careful',
    scenario: 'Compatibility test',
    first_mes: 'Hello {{user}}',
    mes_example: '<START>',
    system_prompt: 'Stay in character.',
    post_history_instructions: 'Card note',
    creator_notes: 'Fixture',
    tags: ['test', 'v3'],
    alternate_greetings: ['Alternate one.'],
    extensions: { regex_scripts: [{ scriptName: 'keep-regex' }] },
    rawCard: { spec: 'chara_card_v3', data: { name: 'Phase Zero' } },
    regexScriptsEnabled: true,
    regexScriptsPromptEnabled: true
};

const titleEl = {
    attrs: { 'data-i18n': 'char_editor_title' },
    textContent: '编辑角色卡',
    setAttribute(name, value) { this.attrs[name] = value; },
    getAttribute(name) { return this.attrs[name]; }
};
const editorBody = { scrollTop: 80 };

const existingConv = {
    id: 'conv-1',
    title: '与 Phase Zero',
    character: JSON.parse(JSON.stringify(existingCharacter)),
    messages: [{ role: 'assistant', content: 'Hello' }]
};

const context = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    charEditorMode: 'conversation',
    state: {
        characters: {
            'phase zero': JSON.parse(JSON.stringify(existingCharacter))
        }
    },
    persistCalls: 0,
    libraryRenders: 0,
    conversationRenders: 0,
    t(key) {
        return key === 'char_create_new' ? '创建新角色' : key === 'char_editor_title' ? '编辑角色卡' : key;
    },
    getActiveConv() { return existingConv; },
    characterHasRegexScripts() { return true; },
    isPlainObject(value) {
        return !!value && typeof value === 'object' && !Array.isArray(value);
    },
    mapSillyTavernNoteRole(value) {
        var raw = String(value == null ? 'system' : value).toLowerCase();
        if (raw === 'user' || raw === 'assistant') return raw;
        return 'system';
    },
    getCharacterDepthPrompt(character) {
        return character && character.depth_prompt ? character.depth_prompt : null;
    },
    cloneJsonData(value) {
        return JSON.parse(JSON.stringify(value));
    },
    persistState() { context.persistCalls += 1; },
    renderLibraryGrids() { context.libraryRenders += 1; },
    renderCharacterUI() { context.conversationRenders += 1; },
    renderMessagesOnly() { context.conversationRenders += 1; },
    renderConversationListOnly() { context.conversationRenders += 1; },
    appStore: { notify() {} },
    requestCharacterRegexConsent(character) { return Promise.resolve(character); },
    createGreetingMessage() { return null; },
    Date,
    JSON,
    Object,
    Array
};

context.dom = {
    charEditName: field(),
    charEditTags: field(),
    charEditDescription: field(),
    charEditPersonality: field(),
    charEditScenario: field(),
    charEditFirstMes: field(),
    charEditMesExample: field(),
    charEditSystemPrompt: field(),
    charEditPostHistory: field(),
    charEditCreatorNotes: field(),
    charEditGreetingsList: {
        innerHTML: '',
        querySelectorAll() { return []; },
        appendChild() {}
    },
    charEditDepthPrompt: field(),
    charEditDepthPromptDepth: field('4'),
    charEditDepthPromptRole: field('system'),
    charEditRegexEnabled: field('', { checked: true, disabled: false }),
    charEditRegexPromptEnabled: field('', { checked: true, disabled: false }),
    charEditorModal: {
        classList: classList(['hidden']),
        querySelector(selector) {
            if (String(selector).includes('data-i18n')) return titleEl;
            if (String(selector).includes('overflow-y-auto')) return editorBody;
            return null;
        }
    }
};

vm.createContext(context);
[
    'parseCharacterEditorTags',
    'collectCharacterEditorGreetings',
    'renderCharacterEditorGreetings',
    'collectCharacterEditorDepthPrompt',
    'fillCharacterEditorForm',
    'fillCharacterEditorRegexControls',
    'setCharEditorTitle',
    'openCharacterEditor',
    'copyMissingCharacterArt',
    'buildCharacterFromEditorForm',
    'upsertCharacterInLibrary',
    'closeCharacterEditor',
    'getCharacterRegistryKey',
    'conversationCharacterFromRegistry',
    'writeConversationCharacter',
    'saveCharacterEdits'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

context.openCharacterEditor();
assert.equal(context.dom.charEditName.value, 'Phase Zero');
assert.equal(context.dom.charEditDescription.value, 'Original description');
assert.equal(context.dom.charEditTags.value, 'test, v3');
assert.equal(titleEl.getAttribute('data-i18n'), 'char_editor_title');

context.openCharacterEditor({ mode: 'create' });
assert.equal(context.charEditorMode, 'create');
assert.equal(context.dom.charEditName.value, '');
assert.equal(context.dom.charEditTags.value, '');
assert.equal(context.dom.charEditDescription.value, '');
assert.equal(context.dom.charEditPersonality.value, '');
assert.equal(context.dom.charEditScenario.value, '');
assert.equal(context.dom.charEditFirstMes.value, '');
assert.equal(context.dom.charEditMesExample.value, '');
assert.equal(context.dom.charEditSystemPrompt.value, '');
assert.equal(context.dom.charEditPostHistory.value, '');
assert.equal(context.dom.charEditCreatorNotes.value, '');
assert.equal(context.dom.charEditRegexEnabled.checked, false);
assert.equal(context.dom.charEditRegexEnabled.disabled, true);
assert.equal(titleEl.getAttribute('data-i18n'), 'char_create_new');
assert.equal(titleEl.textContent, '创建新角色');
assert.equal(editorBody.scrollTop, 0);

context.dom.charEditName.value = 'Blank Hero';
context.dom.charEditDescription.value = 'A new empty card';
context.dom.charEditTags.value = 'fresh';
context.dom.charEditRegexEnabled.checked = true;

await context.saveCharacterEdits();

assert.equal(existingConv.character.name, 'Phase Zero');
assert.equal(existingConv.character.description, 'Original description');
assert.deepEqual(existingConv.character.alternate_greetings, ['Alternate one.']);
assert.equal(context.state.characters['phase zero'].name, 'Phase Zero');
assert.equal(context.state.characters['blank hero'].name, 'Blank Hero');
assert.equal(context.state.characters['blank hero'].description, 'A new empty card');
assert.deepEqual(context.state.characters['blank hero'].tags, ['fresh']);
assert.deepEqual(context.state.characters['blank hero'].alternate_greetings, []);
assert.deepEqual(context.state.characters['blank hero'].extensions, {});
assert.equal(context.state.characters['blank hero'].rawCard, null);
assert.equal(context.state.characters['blank hero'].regexScriptsEnabled, false);
assert.equal(context.conversationRenders, 0);
assert.ok(context.persistCalls >= 1);
assert.ok(context.libraryRenders >= 1);
assert.equal(context.charEditorMode, 'conversation');
assert.equal(context.dom.charEditorModal.classList.contains('hidden'), true);

context.openCharacterEditor({ mode: 'create' });
context.dom.charEditName.value = 'After Read';
const readLease = await context.backupAccessCoordinator.acquireRead();
const deferredSave = context.saveCharacterEdits();
assert.equal(context.state.characters['after read'], undefined);
assert.equal(context.dom.charEditName.value, 'After Read');
assert.equal(context.dom.charEditorModal.classList.contains('hidden'), false);
readLease.release();
await deferredSave;
assert.equal(context.state.characters['after read'].name, 'After Read');
assert.equal(context.backupAccessCoordinator.getState().activeWrites, 0);
console.log('character-editor-create: all assertions passed');

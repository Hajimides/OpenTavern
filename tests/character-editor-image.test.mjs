import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
/**
 * Editing a character card must keep library cover/avatar art that lives only
 * on the registry. Conversation copies omit data URLs on purpose.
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

const COVER = 'data:image/jpeg;base64,cover-bytes';
const AVATAR = 'data:image/png;base64,avatar-bytes';
const NEW_COVER = 'data:image/jpeg;base64,replacement-cover';
const PATH_COVER = '/cards/Hajimides/example.png';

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

function makeCharacter(extra) {
    return Object.assign({
        name: 'Phase Zero',
        description: 'Original description',
        personality: 'Careful',
        scenario: 'Compatibility test',
        first_mes: 'Hello',
        mes_example: '',
        system_prompt: '',
        post_history_instructions: '',
        creator_notes: '',
        tags: ['test'],
        alternate_greetings: [],
        extensions: {},
        rawCard: null
    }, extra || {});
}

const context = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    charEditorMode: 'conversation',
    state: { characters: {} },
    t(key) { return key; },
    isPlainObject(value) {
        return !!value && typeof value === 'object' && !Array.isArray(value);
    },
    mapSillyTavernNoteRole(value) {
        var raw = String(value == null ? 'system' : value).toLowerCase();
        if (raw === 'user' || raw === 'assistant') return raw;
        return 'system';
    },
    cloneJsonData(value) {
        return JSON.parse(JSON.stringify(value));
    },
    isAutoManagedConversationTitle() { return false; },
    persistState() {},
    renderLibraryGrids() {},
    renderCharacterUI() {},
    renderMessagesOnly() {},
    renderConversationListOnly() {},
    appStore: { notify() {} },
    requestCharacterRegexConsent(character) { return Promise.resolve(character); },
    createGreetingMessage() { return null; },
    Date,
    JSON,
    Object,
    Array,
    String
};

context.dom = {
    charEditName: field('Phase Zero'),
    charEditTags: field('test'),
    charEditDescription: field('Original description'),
    charEditPersonality: field('Careful'),
    charEditScenario: field('Compatibility test'),
    charEditFirstMes: field('Hello'),
    charEditMesExample: field(''),
    charEditSystemPrompt: field(''),
    charEditPostHistory: field(''),
    charEditCreatorNotes: field(''),
    charEditGreetingsList: {
        innerHTML: '',
        querySelectorAll() { return []; },
        appendChild() {}
    },
    charEditDepthPrompt: field(''),
    charEditDepthPromptDepth: field('4'),
    charEditDepthPromptRole: field('system'),
    charEditRegexEnabled: field('', { checked: false, disabled: false }),
    charEditRegexPromptEnabled: field('', { checked: false, disabled: false }),
    charEditorModal: { classList: classList(['hidden']), querySelector() { return null; } }
};

context.getActiveConv = function() { return context.conv; };

vm.createContext(context);
[
    'parseCharacterEditorTags',
    'collectCharacterEditorGreetings',
    'collectCharacterEditorDepthPrompt',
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

function loadCard(registryExtra, convExtra) {
    const registry = makeCharacter(registryExtra);
    const convCharacter = makeCharacter(convExtra);
    context.charEditorMode = 'conversation';
    context.state.characters = {
        'phase zero': JSON.parse(JSON.stringify(registry))
    };
    context.conv = {
        id: 'conv-1',
        title: '与 Phase Zero',
        titleCustom: true,
        character: convCharacter,
        messages: [{ role: 'assistant', content: 'Hello' }]
    };
    context.dom.charEditName.value = convCharacter.name;
    context.dom.charEditDescription.value = 'Edited description';
    context.dom.charEditTags.value = 'test';
    context.dom.charEditRegexEnabled.checked = false;
    context.dom.charEditRegexPromptEnabled.checked = false;
}

loadCard({ previewImage: COVER });
await context.saveCharacterEdits();
assert.equal(context.state.characters['phase zero'].previewImage, COVER);
assert.equal(context.state.characters['phase zero'].description, 'Edited description');
assert.equal(context.conv.character.description, 'Edited description');
assert.equal(context.conv.character.previewImage, undefined);

loadCard({ avatar: AVATAR });
await context.saveCharacterEdits();
assert.equal(context.state.characters['phase zero'].avatar, AVATAR);
assert.equal(context.state.characters['phase zero'].description, 'Edited description');
assert.equal(context.conv.character.avatar, undefined);

loadCard({ previewImage: COVER }, { previewImage: NEW_COVER });
await context.saveCharacterEdits();
assert.equal(context.state.characters['phase zero'].previewImage, NEW_COVER);
assert.equal(context.conv.character.previewImage, undefined);

loadCard({ previewImage: COVER });
context.dom.charEditName.value = 'Phase One';
await context.saveCharacterEdits();
assert.equal(context.state.characters['phase zero'].previewImage, COVER);
assert.equal(context.state.characters['phase zero'].description, 'Original description');
assert.equal(context.state.characters['phase one'].previewImage, COVER);
assert.equal(context.state.characters['phase one'].description, 'Edited description');
assert.equal(context.state.characters['phase one'].name, 'Phase One');
assert.equal(context.conv.character.name, 'Phase One');
assert.equal(context.conv.character.previewImage, undefined);

loadCard({ previewImage: COVER, avatar: PATH_COVER });
context.charEditorMode = 'create';
context.dom.charEditName.value = 'Blank Hero';
context.dom.charEditDescription.value = 'A new empty card';
context.dom.charEditTags.value = 'fresh';
await context.saveCharacterEdits();
assert.equal(context.state.characters['phase zero'].previewImage, COVER);
assert.equal(context.state.characters['blank hero'].previewImage, undefined);
assert.equal(context.state.characters['blank hero'].avatar, undefined);
assert.equal(context.conv.character.name, 'Phase Zero');
assert.equal(context.conv.character.description, 'Original description');

loadCard({ previewImage: COVER, avatar: AVATAR });
context.charEditorMode = 'create';
context.dom.charEditName.value = 'Phase Zero';
context.dom.charEditDescription.value = 'Replacement text';
await context.saveCharacterEdits();
assert.equal(context.state.characters['phase zero'].description, 'Replacement text');
assert.equal(context.state.characters['phase zero'].previewImage, undefined);
assert.equal(context.state.characters['phase zero'].avatar, undefined);
assert.equal(context.conv.character.name, 'Phase Zero');
assert.equal(context.conv.character.description, 'Original description');
assert.equal(context.conv.character.previewImage, undefined);

console.log('character-editor-image: all assertions passed');

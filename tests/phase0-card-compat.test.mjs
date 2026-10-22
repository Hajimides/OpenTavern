import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(testDir, 'fixtures', 'phase0-card-v3.json'), 'utf8'));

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
    structuredClone,
    state: { settings: { userName: 'Tester' } },
    t: key => key,
    getCharacterBookForExport: () => null,
    makeId: () => 'greeting-id',
    ensureMessageIdentity: msg => {
        if (msg && !msg.id) msg.id = 'greeting-id';
        return msg;
    }
};
vm.createContext(context);
[
    'cloneJsonData',
    'isPlainObject',
    'cloneStringArray',
    'defaultAuthorsNote',
    'mapSillyTavernNotePosition',
    'mapSillyTavernNoteRole',
    'normalizeAuthorsNote',
    'normalizeCharacterDepthPrompt',
    'getCharacterDepthPrompt',
    'resolveCharacterCardPayload',
    'importCharacterCard',
    'normalizeSillyTavernMarkerId',
    'getSillyTavernPresetPromptContent',
    'resolveSillyTavernCharacterFieldOwner',
    'resolveSillyTavernCharacterPromptText',
    'sillyTavernMacroOpenToken',
    'sillyTavernMacroCloseToken',
    'replacePlaceholders',
    'getCharacterGreetingOptions',
    'createGreetingMessage',
    'buildCharacterCardForExport'
].forEach(name => vm.runInContext(extractFunction(name), context));
vm.runInContext("var CHARACTER_CARD_V3_SPEC = 'chara_card_v3';", context);

const imported = context.importCharacterCard(fixture);
assert.deepEqual(JSON.parse(JSON.stringify(imported.rawCard)), fixture);
assert.deepEqual(JSON.parse(JSON.stringify(imported.extensions)), fixture.data.extensions);
assert.deepEqual(JSON.parse(JSON.stringify(imported.alternate_greetings)), fixture.data.alternate_greetings);
assert.deepEqual(JSON.parse(JSON.stringify(imported.group_only_greetings)), fixture.data.group_only_greetings);
assert.deepEqual(JSON.parse(JSON.stringify(imported.assets)), fixture.data.assets);
assert.equal(imported.depth_prompt.prompt, 'Keep the lantern lit.');
assert.equal(imported.depth_prompt.depth, 3);
assert.equal(imported.depth_prompt.role, 'system');

imported.description = 'Edited description';
const exported = JSON.parse(JSON.stringify(context.buildCharacterCardForExport({ character: imported })));
assert.equal(exported.spec, 'chara_card_v3');
assert.equal(exported.spec_version, '3.0');
assert.equal(exported.data.description, 'Edited description');
assert.deepEqual(JSON.parse(JSON.stringify(exported.root_vendor_metadata)), fixture.root_vendor_metadata);
assert.deepEqual(JSON.parse(JSON.stringify(exported.data.unknown_data_field)), fixture.data.unknown_data_field);
assert.deepEqual(JSON.parse(JSON.stringify(exported.data.extensions)), fixture.data.extensions);
assert.deepEqual(JSON.parse(JSON.stringify(exported.data.character_book)), fixture.data.character_book);
assert.deepEqual(JSON.parse(JSON.stringify(exported.data.alternate_greetings)), fixture.data.alternate_greetings);
assert.deepEqual(JSON.parse(JSON.stringify(exported.data.group_only_greetings)), fixture.data.group_only_greetings);
assert.deepEqual(JSON.parse(JSON.stringify(exported.data.extensions.depth_prompt)), fixture.data.extensions.depth_prompt);

const singleGreeting = context.createGreetingMessage(imported, false);
assert.equal(singleGreeting.content, 'Hello Tester, I am Phase Zero.');
assert.equal(singleGreeting.swipes.length, 3);
assert.equal(singleGreeting.swipe_id, 0);

const groupGreeting = context.createGreetingMessage(imported, true);
assert.equal(groupGreeting.swipes.length, 4);
assert.equal(groupGreeting.swipes[3], 'Group-only greeting.');

const exportSource = extractFunction('buildCharacterCardForExport');
assert.match(exportSource, /cloneJsonData\(c\.rawCard\)/);
assert.doesNotMatch(extractFunction('exportCharacter'), /extensions\s*:\s*\{\s*\}/);
assert.match(source, /data-action="greeting-prev"/);
assert.match(source, /data-action="greeting-next"/);
assert.match(source, /msg\.content = msg\.swipes\[swipeId\]/);

console.log('phase0-card-compat: all assertions passed');
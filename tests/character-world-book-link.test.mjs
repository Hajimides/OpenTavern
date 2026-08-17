import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const emaCard = JSON.parse(fs.readFileSync(
    path.join(root, 'cards/Hajimides/Manosaba/Sakuraba_Ema.json'),
    'utf8'
));

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const context = {
    state: { worldBooks: {}, characters: {} },
    console,
    WI_POS: {
        BEFORE_CHAR: 0, AFTER_CHAR: 1,
        BEFORE_EX: 2, AFTER_EX: 3,
        TOP_AN: 4, BOTTOM_AN: 5,
        AT_DEPTH: 6, OUTLET: 7
    },
    Date,
    Math
};
vm.createContext(context);

[
    'getCharacterRegistryKey',
    'normalizeWIEntry',
    'normalizeImportedWorldInfo',
    'createNewWorldBook',
    'getCharacterBookPayload',
    'resolveCharacterForWorldBook',
    'rememberCharacterWorldBookId',
    'upsertCharacterWorldBook',
    'linkConversationToCharacterWorldBook',
    'linkConversationCharacterWorldBooks'
].forEach((name) => {
    vm.runInContext(extractFunction(name), context);
});

const character = {
    name: emaCard.data.name,
    character_book: emaCard.data.character_book,
    rawCard: emaCard
};

const first = context.upsertCharacterWorldBook(character);
assert.ok(first, 'upsert should create a book from the embedded character_book');
assert.equal(first.name, '魔法少女的魔女审判');
assert.ok(Object.keys(first.entries).length >= 20, 'book should keep imported entries');
assert.ok(Array.isArray(first.entries['0'].key) && first.entries['0'].key.includes('牢屋敷'), 'normalized entries must expose key[]');
assert.equal(character.linkedWorldBookId, first.id);

const again = context.upsertCharacterWorldBook(character);
assert.equal(again.id, first.id, 'second upsert must reuse the same book');
assert.equal(Object.keys(context.state.worldBooks).length, 1, 'must not clone a book per chat');

const conv = { id: 'c1', character, worldBookIds: [] };
context.linkConversationCharacterWorldBooks(conv);
assert.deepEqual(conv.worldBookIds, [first.id], 'new conversation should link the character book');

const other = { name: emaCard.data.name, character_book: emaCard.data.character_book, rawCard: emaCard };
context.state.characters[emaCard.data.name.trim().toLowerCase()] = character;
const resolved = context.linkConversationToCharacterWorldBook({ worldBookIds: [] }, other);
assert.equal(resolved.id, first.id, 'registry character should reuse the stored book id');

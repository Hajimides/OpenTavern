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
    'canonicalizeWorldInfoUid',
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

// In-chat editor writes to state.worldBooks. loadConversation re-runs upsert on every
// chat open, so a second upsert must not clobber those user edits.
first.entries['0'].content = 'user-edited world book content';
first.name = 'My edited book';
const afterEdit = context.upsertCharacterWorldBook(character);
assert.equal(afterEdit.id, first.id, 'edited book must keep the same id');
assert.equal(afterEdit.entries['0'].content, 'user-edited world book content', 'upsert must not clobber user-edited entries');
assert.equal(afterEdit.name, 'My edited book', 'upsert must not clobber a user-renamed book');

const conv = { id: 'c1', character, worldBookIds: [] };
context.linkConversationCharacterWorldBooks(conv);
assert.deepEqual(conv.worldBookIds, [first.id], 'new conversation should link the character book');
assert.equal(
    context.state.worldBooks[first.id].entries['0'].content,
    'user-edited world book content',
    'reopening a conversation must keep in-chat world book edits'
);

const other = { name: emaCard.data.name, character_book: emaCard.data.character_book, rawCard: emaCard };
context.state.characters[emaCard.data.name.trim().toLowerCase()] = character;
const resolved = context.linkConversationToCharacterWorldBook({ worldBookIds: [] }, other);
assert.equal(resolved.id, first.id, 'registry character should reuse the stored book id');

const stringIds = context.normalizeImportedWorldInfo({
    entries: [
        { id: 'npc_suluo_001', keys: ['苏洛'], content: 'a', enabled: true },
        { id: 'npc_lin_001', keys: ['林清许'], content: 'b', enabled: true }
    ]
});
assert.equal(Object.keys(stringIds.entries).length, 2, 'string world-book ids must not collapse');
assert.equal(stringIds.entries.npc_suluo_001.uid, 'npc_suluo_001');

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

let idSeq = 0;
const context = {
    state: {
        worldBooks: {},
        worldBookOrder: [],
        characters: {},
        conversations: {},
        conversationOrder: [],
        activeConvId: null,
        settings: {}
    },
    console,
    WI_POS: {
        BEFORE_CHAR: 0, AFTER_CHAR: 1,
        BEFORE_EX: 2, AFTER_EX: 3,
        TOP_AN: 4, BOTTOM_AN: 5,
        AT_DEPTH: 6, OUTLET: 7
    },
    Date,
    Math,
    JSON,
    structuredClone,
    CONVERSATION_SCHEMA_VERSION: 2,
    currentCharacterName: null,
    makeId: function() { return 'id-' + (++idSeq); },
    t: function(key) { return key; },
    isAutoManagedConversationTitle: function() { return true; },
    saveCurrentConversation: function() {},
    applyPreferredWorldInfoActivationOverride: function() {},
    createGreetingMessage: function(character) {
        if (!character || !character.first_mes) return null;
        return { role: 'assistant', content: String(character.first_mes) };
    },
    newConversation: function() {
        throw new Error('newConversation should not run when an active conversation exists');
    },
    getCharacterDepthPrompt: function() { return null; }
};
vm.createContext(context);
vm.runInContext("var CHARACTER_CARD_V3_SPEC = 'chara_card_v3';", context);

[
    'cloneJsonData',
    'isPlainObject',
    'getCharacterRegistryKey',
    'normalizeWIEntry',
    'canonicalizeWorldInfoUid',
    'normalizeImportedWorldInfo',
    'createNewWorldBook',
    'getCharacterBookPayload',
    'getEmbeddedCharacterBook',
    'characterHasEmbeddedWorldBook',
    'resolveCharacterForWorldBook',
    'forEachKnownCharacter',
    'rememberCharacterWorldBookId',
    'rememberCharacterExtraWorldBookIds',
    'getWorldBookContentFingerprint',
    'findReusableWorldBook',
    'getOpenTavernWorldBookSpecs',
    'pruneMissingWorldBookIds',
    'dismissCharacterWorldBook',
    'forgetWorldBook',
    'upsertCharacterWorldBook',
    'materializeOpenTavernExtraWorldBooks',
    'linkConversationToCharacterWorldBook',
    'linkCharacterExtraWorldBooksToConversation',
    'linkConversationCharacterWorldBooks',
    'getActiveConv',
    'defaultConversation',
    'conversationCharacterFromRegistry',
    'attachImportedCharacterToChat',
    'registerImportedCharacter',
    'entriesToSTFormat',
    'worldInfoToCharacterBook',
    'getWorldBookExportPlan',
    'getCharacterBookForExport',
    'buildCharacterCardForExport'
].forEach((name) => {
    vm.runInContext(extractFunction(name), context);
});

function makeCharacter() {
    return {
        name: emaCard.data.name,
        character_book: emaCard.data.character_book,
        rawCard: emaCard
    };
}

const character = makeCharacter();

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

// Unlink must survive the loadConversation path (prune, do not re-link).
conv.worldBookIds = [];
context.pruneMissingWorldBookIds(conv);
assert.deepEqual(conv.worldBookIds, [], 'opening a chat must not re-link an unlinked character book');
const lookupOnly = context.upsertCharacterWorldBook(character, { materialize: false });
assert.equal(lookupOnly.id, first.id, 'lookup-only upsert still finds the existing book');
assert.deepEqual(conv.worldBookIds, [], 'lookup-only upsert must not push the book onto the chat');

// Extra user world books stay separate on export instead of merging into character_book.
const extra = context.createNewWorldBook('战斗规则');
extra.entries = {
    extra1: { uid: 'extra1', comment: 'combat', content: 'only extra', key: ['战斗'] }
};
conv.worldBookIds = [first.id, extra.id];
const plan = context.getWorldBookExportPlan(conv);
assert.equal(plan.characterBook.name, 'My edited book', 'ST character_book is the primary book only');
assert.equal(
    plan.characterBook.entries.some(function(e) { return (e.content || '').indexOf('user-edited world book content') !== -1; }),
    true,
    'primary export keeps live edits'
);
assert.equal(
    plan.characterBook.entries.some(function(e) { return e.content === 'only extra'; }),
    false,
    'primary export must not swallow extra-book entries'
);
assert.equal(plan.extraBooks.length, 1, 'extra linked books export as OpenTavern extras');
assert.equal(plan.extraBooks[0].name, '战斗规则');
assert.equal(plan.characterBook.name.indexOf(' + '), -1, 'must not join world-book names');

const exported = context.buildCharacterCardForExport(conv);
assert.equal(exported.data.character_book.name, 'My edited book');
assert.equal(exported.data.extensions.world, '魔法少女的魔女审判', 'must not overwrite an existing extensions.world');
assert.ok(Array.isArray(exported.data.extensions.opentavern.world_books));
assert.equal(exported.data.extensions.opentavern.world_books.length, 1);
assert.equal(exported.data.extensions.opentavern.world_books[0].name, '战斗规则');

// Re-import extras: reuse by fingerprint, do not clone.
const reimported = {
    name: emaCard.data.name,
    character_book: emaCard.data.character_book,
    rawCard: emaCard,
    extensions: exported.data.extensions,
    linkedWorldBookId: first.id
};
context.registerImportedCharacter(reimported);
const roundTripConv = { id: 'c2', character: reimported, worldBookIds: [] };
context.linkConversationCharacterWorldBooks(roundTripConv);
assert.equal(roundTripConv.worldBookIds.includes(first.id), true, 'round-trip keeps the primary book');
assert.equal(roundTripConv.worldBookIds.includes(extra.id), true, 'round-trip reuses the extra book by fingerprint');
assert.equal(Object.keys(context.state.worldBooks).length, 2, 'round-trip must not clone extra books');
extra.entries.extra1.content = 'edited after import';
context.materializeOpenTavernExtraWorldBooks(reimported);
assert.equal(Object.keys(context.state.worldBooks).length, 2, 'edited linked extra book must not be cloned from the old card snapshot');
assert.equal(context.state.worldBooks[extra.id].entries.extra1.content, 'edited after import');

// Deleting the character's book must stick: no rematerialize until a card re-import restores it.
context.state.conversations = { c1: conv };
context.forgetWorldBook(first.id);
assert.equal(!!context.state.worldBooks[first.id], false, 'forgetWorldBook removes the book');
assert.equal(character.characterBookDismissed, true, 'deleting the primary book dismisses it');
assert.equal(!!character.linkedWorldBookId, false, 'dismissed characters drop linkedWorldBookId');
assert.equal(conv.worldBookIds.includes(first.id), false, 'deleted book is unlinked from chats');

const afterDelete = context.upsertCharacterWorldBook(character);
assert.equal(afterDelete, null, 'dismissed character_book must not rematerialize');
assert.equal(!!context.state.worldBooks[first.id], false);

conv.character = character;
const dismissedPlan = context.getWorldBookExportPlan(conv);
assert.equal(dismissedPlan.characterBook, null, 'dismissed primary is omitted from character_book');
assert.equal(dismissedPlan.extraBooks.length, 1, 'extras still export after primary deletion');

const dismissedExport = context.buildCharacterCardForExport(conv);
assert.equal(Object.prototype.hasOwnProperty.call(dismissedExport.data, 'character_book'), false, 'stale rawCard character_book must not be re-exported');

const restored = context.upsertCharacterWorldBook(character, { materialize: true, restore: true });
assert.ok(restored, 're-import restore rematerializes the embedded book');
assert.notEqual(restored.id, first.id, 'restored book is a new id');
assert.equal(!!character.characterBookDismissed, false);

// Same-name re-import of a card with character_book clears dismissed.
character.characterBookDismissed = true;
delete character.linkedWorldBookId;
context.state.characters[emaCard.data.name.trim().toLowerCase()] = character;
const incoming = makeCharacter();
const registered = context.registerImportedCharacter(incoming);
assert.equal(!!registered.character.characterBookDismissed, false, 're-importing a card with character_book clears dismissed');
assert.equal(!!incoming.characterBookDismissed, false);

// Fingerprint reuse: a standalone book with the same entries is not cloned.
context.state.worldBooks = {};
context.state.characters = {};
const standaloneChar = makeCharacter();
const standaloneBook = context.createNewWorldBook('魔法少女的魔女审判');
standaloneBook.entries = context.normalizeImportedWorldInfo(emaCard.data.character_book).entries;
const reused = context.upsertCharacterWorldBook(standaloneChar);
assert.equal(reused.id, standaloneBook.id, 'upsert reuses a fingerprint-matching existing book');
assert.equal(Object.keys(context.state.worldBooks).length, 1, 'fingerprint reuse must not create a second book');

// A user-created-only book (no linkedWorldBookId) still round-trips via extras, not a merged clone.
context.state.worldBooks = {};
context.state.characters = {};
const nativeChar = { name: 'Local Hero', extensions: {} };
const nativeBook = context.createNewWorldBook('本地规则');
nativeBook.entries = {
    r1: { uid: 'r1', comment: 'rule', content: 'native only', key: ['规则'] }
};
const nativeConv = { character: nativeChar, worldBookIds: [nativeBook.id] };
const nativePlan = context.getWorldBookExportPlan(nativeConv);
assert.equal(nativePlan.characterBook.name, '本地规则', 'single OT-native book fills the ST slot');
assert.equal(nativePlan.extraBooks.length, 0);

const extra2 = context.createNewWorldBook('人设补充');
extra2.entries = {
    r2: { uid: 'r2', comment: 'persona', content: 'persona extra', key: ['人设'] }
};
nativeConv.worldBookIds = [nativeBook.id, extra2.id];
const nativeMulti = context.getWorldBookExportPlan(nativeConv);
assert.equal(nativeMulti.characterBook.name, '本地规则');
assert.equal(nativeMulti.characterBook.entries.some(function(e) { return e.content === 'persona extra'; }), false);
assert.equal(nativeMulti.extraBooks.length, 1);
assert.equal(nativeMulti.extraBooks[0].name, '人设补充');

function bookIds(conv) {
    return JSON.parse(JSON.stringify((conv && conv.worldBookIds) || []));
}

function bookNames(conv) {
    return bookIds(conv).map(function(id) {
        const book = context.state.worldBooks[id];
        return book ? String(book.name || '') : String(id);
    });
}

function cardWithBook(name, bookName, content, options) {
    options = options || {};
    const book = {
        name: bookName,
        entries: [
            { id: 1, keys: [name], content: content, enabled: true }
        ]
    };
    const data = { name: name, character_book: book };
    if (options.extras) {
        data.extensions = { opentavern: { world_books: options.extras } };
    }
    const character = {
        name: name,
        first_mes: Object.prototype.hasOwnProperty.call(options, 'first_mes') ? options.first_mes : ('Hello from ' + name),
        character_book: book,
        rawCard: { data: data },
        extensions: data.extensions || {}
    };
    if (options.noBook) {
        delete character.character_book;
        delete character.rawCard.data.character_book;
    }
    return character;
}

function resetImportState() {
    context.state.worldBooks = {};
    context.state.worldBookOrder = [];
    context.state.characters = {};
    const conv = context.defaultConversation();
    context.state.conversations = {};
    context.state.conversations[conv.id] = conv;
    context.state.conversationOrder = [conv.id];
    context.state.activeConvId = conv.id;
    context.currentCharacterName = null;
    return conv;
}

resetImportState();
const importA = context.registerImportedCharacter(cardWithBook('Alice', 'Alice World', 'alice-only lore'));
const firstImport = context.attachImportedCharacterToChat(importA.character);
const firstConvId = firstImport.conv.id;
const firstBookIds = bookIds(firstImport.conv);
assert.equal(firstBookIds.length, 1, 'first import binds the card book');
assert.deepEqual(bookNames(firstImport.conv), ['Alice World']);
assert.equal(firstImport.conv.messages.length, 1, 'greeting makes the first chat non-empty');

const importB = context.registerImportedCharacter(cardWithBook('Bob', 'Bob World', 'bob-only lore'));
const secondImport = context.attachImportedCharacterToChat(importB.character);
assert.notEqual(secondImport.conv.id, firstConvId, 'importing into a chat with messages starts a new conversation');
assert.deepEqual(bookNames(secondImport.conv), ['Bob World'], 'new chat must bind only the new card book');
assert.equal(bookIds(secondImport.conv).includes(firstBookIds[0]), false, 'previous card book must not stay linked');
assert.deepEqual(bookNames(context.state.conversations[firstConvId]), ['Alice World'], 'old chat keeps its own book');
assert.equal(Object.keys(context.state.worldBooks).length, 2, 'both books remain globally');
assert.equal(secondImport.conv.worldInfo, null, 'legacy worldInfo is not copied onto the new chat');

resetImportState();
const emptyA = context.registerImportedCharacter(cardWithBook('Alice', 'Alice World', 'alice-only lore', { first_mes: '' }));
const emptyFirst = context.attachImportedCharacterToChat(emptyA.character);
assert.equal(emptyFirst.conv.messages.length, 0, 'no greeting leaves the chat empty');
const emptyFirstId = emptyFirst.conv.id;
const emptyFirstBook = bookIds(emptyFirst.conv)[0];
const emptyB = context.registerImportedCharacter(cardWithBook('Bob', 'Bob World', 'bob-only lore', { first_mes: '' }));
const emptySecond = context.attachImportedCharacterToChat(emptyB.character);
assert.equal(emptySecond.conv.id, emptyFirstId, 'empty chat is reused');
assert.deepEqual(bookNames(emptySecond.conv), ['Bob World'], 'reused empty chat drops the previous card book');
assert.equal(bookIds(emptySecond.conv).includes(emptyFirstBook), false);
assert.equal(Object.keys(context.state.worldBooks).length, 2, 'reused chat does not delete the previous global book');

resetImportState();
context.attachImportedCharacterToChat(
    context.registerImportedCharacter(cardWithBook('Alice', 'Alice World', 'alice-only lore')).character
);
const extraSpec = {
    name: 'Combat Rules',
    entries: [{ id: 2, keys: ['fight'], content: 'only extra combat', enabled: true }]
};
const extraB = context.registerImportedCharacter(cardWithBook('Bob', 'Bob World', 'bob-only lore', { extras: [extraSpec] }));
const extraImport = context.attachImportedCharacterToChat(extraB.character);
assert.deepEqual(bookNames(extraImport.conv), ['Bob World', 'Combat Rules'], 'OpenTavern extras still link on the new card');
assert.equal(bookNames(extraImport.conv).includes('Alice World'), false, 'previous card book is not kept as an extra');

resetImportState();
context.attachImportedCharacterToChat(
    context.registerImportedCharacter(cardWithBook('Alice', 'Alice World', 'alice-only lore')).character
);
const bare = {
    name: 'Bare Hero',
    first_mes: 'Hi bare',
    rawCard: { data: { name: 'Bare Hero' } },
    extensions: {}
};
const bareImport = context.attachImportedCharacterToChat(context.registerImportedCharacter(bare).character);
assert.deepEqual(bookIds(bareImport.conv), [], 'a card with no world book must not inherit previous links');
assert.equal(Object.keys(context.state.worldBooks).length, 1, 'previous global book is kept');

console.log('character-world-book-link: all assertions passed');

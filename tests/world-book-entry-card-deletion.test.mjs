import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const markerStart = source.indexOf(marker);
    assert.notEqual(markerStart, -1, 'Missing ' + name);
    const start = source.slice(markerStart - 6, markerStart) === 'async ' ? markerStart - 6 : markerStart;
    const brace = source.indexOf('{', start);
    let depth = 0;
    for (let i = brace; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
    }
    throw new Error('Unclosed ' + name);
}

let nextDecision = { accepted: false, checked: true };
let saveSucceeds = true;
let alertCount = 0;
let lastDialog;
let idSequence = 0;
const context = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    state: { characters: {}, worldBooks: {}, worldBookOrder: [], conversations: {} },
    console,
    document: { getElementById: () => null },
    normalizeWIEntry: entry => ({ ...entry, order: entry.order ?? entry.insertion_order ?? 100 }),
    t: key => ({
        char_delete_confirm_library: 'Delete {name}?',
        char_delete_with_books: 'Delete {name}? Books: {books}; chats: {chats}',
        char_delete_keep_books: 'Keep books',
        char_delete_shared_books: 'Shared: {books}',
        char_delete_save_failed: 'Save failed'
    })[key] || key,
    showGlassConfirm: async (message, options) => {
        lastDialog = { message, options };
        return nextDecision;
    },
    showGlassAlert: async () => { alertCount++; },
    persistState: async () => saveSucceeds,
    cloneJsonData: value => structuredClone(value),
    renderLibraryGrids: () => {},
    renderWorldInfoBadge: () => {},
    showNewChatCharacterPicker: () => {},
    characterHasEmbeddedWorldBook: character => !!character.character_book?.entries?.length,
    getEmbeddedCharacterBook: character => character.character_book || null,
    getOpenTavernWorldBookSpecs: character => character.extensions?.opentavern?.world_books || [],
    normalizeImportedWorldInfo: spec => ({
        entries: Object.fromEntries((spec.entries || []).map((entry, index) => [String(entry.uid ?? index), entry]))
    }),
    upsertCharacterWorldBook: character => {
        if (!character.character_book?.entries?.length) return null;
        if (character.linkedWorldBookId && context.state.worldBooks[character.linkedWorldBookId]) {
            return context.state.worldBooks[character.linkedWorldBookId];
        }
        const id = 'created-' + (++idSequence);
        const book = { id, name: character.character_book.name,
            entries: Object.fromEntries(character.character_book.entries.map((entry, index) => [String(index), entry])) };
        context.state.worldBooks[id] = book;
        context.state.worldBookOrder.unshift(id);
        character.linkedWorldBookId = id;
        return book;
    },
    materializeOpenTavernExtraWorldBooks: character => {
        const specs = character.extensions?.opentavern?.world_books || [];
        character.linkedExtraWorldBookIds ||= [];
        specs.forEach(spec => {
            if (!spec.entries?.length) return;
            const id = 'extra-' + (++idSequence);
            context.state.worldBooks[id] = { id, name: spec.name, entries: { 0: spec.entries[0] } };
            context.state.worldBookOrder.unshift(id);
            character.linkedExtraWorldBookIds.push(id);
        });
    },
    getCharacterRegistryKey: character => character?.name?.trim().toLowerCase() || '',
    forEachKnownCharacter: fn => {
        Object.values(context.state.characters).forEach(fn);
        Object.values(context.state.conversations).forEach(conv => {
            if (conv.character) fn(conv.character);
            (conv.group?.members || []).forEach(member => { if (member.character) fn(member.character); });
        });
    },
    dismissCharacterWorldBook: (character, id) => {
        if (character.linkedWorldBookId === id) {
            delete character.linkedWorldBookId;
            character.characterBookDismissed = true;
        }
        character.linkedExtraWorldBookIds = (character.linkedExtraWorldBookIds || []).filter(item => item !== id);
    }
};
vm.createContext(context);
for (const name of [
    'getWIEntryDisplayOrder', 'moveWIEntryInDisplayOrder', 'nextWIEntryUid', 'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'forgetWorldBook',
    'forEachConversationCopyOfCharacter', 'getCharacterLibraryDeletionPlan', 'deleteCharacterFromLibrary'
]) vm.runInContext(extractFunction(name), context);

function list(value) { return Array.from(value); }
function reset() {
    context.state.characters = {};
    context.state.worldBooks = {};
    context.state.worldBookOrder = [];
    context.state.conversations = {};
    nextDecision = { accepted: false, checked: true };
    saveSucceeds = true;
    lastDialog = null;
}

const book = { entries: {
    a: { uid: 'a', order: 100 }, b: { uid: 'b', order: 200 }, c: { uid: 'c', order: 100 }
} };
assert.deepEqual(list(context.getWIEntryDisplayOrder(book)), ['b', 'a', 'c']);
assert.equal(context.moveWIEntryInDisplayOrder(book, 'a', -1), true);
assert.deepEqual(list(book.entryDisplayOrder), ['a', 'b', 'c']);
assert.equal(context.moveWIEntryInDisplayOrder(book, 'c', -1, ['a', 'c']), true);
assert.deepEqual(list(book.entryDisplayOrder), ['c', 'b', 'a']);
assert.equal(context.moveWIEntryInDisplayOrder(book, 'c', -1, ['c', 'a']), false);
assert.equal(book.entries.a.order, 100);
assert.equal(book.entries.b.order, 200);
book.entries.d = { uid: 'd', order: 50 };
delete book.entries.b;
assert.deepEqual(list(context.getWIEntryDisplayOrder(book)), ['d', 'c', 'a']);
const firstUid = context.nextWIEntryUid(book);
book.entries[String(firstUid)] = { uid: firstUid, order: 100 };
assert.equal(context.nextWIEntryUid(book), firstUid + 1, 'new entries never reuse a UID in the same book');

reset();
context.state.characters.alice = { name: 'Alice', character_book: {
    name: 'Alice Book', entries: [{ uid: 0, content: 'lore' }]
} };
assert.equal(await context.deleteCharacterFromLibrary('alice'), false, 'cancel must not mutate');
assert.equal(Object.keys(context.state.worldBooks).length, 0);
nextDecision = { accepted: true, checked: true };
assert.equal(await context.deleteCharacterFromLibrary('alice'), true);
assert.equal(lastDialog.options.checkbox.checked, true, 'keep books is the default');
assert.equal(context.state.characters.alice, undefined);
assert.equal(Object.values(context.state.worldBooks)[0].entries['0'].content, 'lore');

reset();
context.state.characters.alice = { name: 'Alice', linkedWorldBookId: 'book-1' };
context.state.worldBooks['book-1'] = { id: 'book-1', name: 'Alice Book', entries: { 0: { content: 'lore' } } };
context.state.worldBookOrder = ['book-1'];
context.state.conversations.chat = { character: { name: 'Alice', linkedWorldBookId: 'book-1' }, worldBookIds: ['book-1'] };
nextDecision = { accepted: true, checked: false };
assert.equal(await context.deleteCharacterFromLibrary('alice'), true);
assert.equal(context.state.worldBooks['book-1'], undefined);
assert.deepEqual(list(context.state.conversations.chat.worldBookIds), []);
assert.equal(context.state.conversations.chat.character.characterBookDismissed, true);

reset();
context.state.characters.alice = { name: 'Alice', character_book: {
    name: 'Alice Book', entries: [{ uid: 0, content: 'lore' }]
} };
context.state.conversations.chat = { character: { name: 'Alice', character_book: {
    name: 'Alice Book', entries: [{ uid: 0, content: 'lore' }]
} }, worldBookIds: [] };
nextDecision = { accepted: true, checked: false };
assert.equal(await context.deleteCharacterFromLibrary('alice'), true);
assert.equal(context.state.conversations.chat.character.characterBookDismissed, true,
    'deleting an unmaterialized book dismisses it on the surviving chat copy');
assert.equal(context.state.conversations.chat.character.extraWorldBooksDismissed, true);

reset();
context.state.characters.alice = { name: 'Alice', character_book: {
    name: 'Alice Book', entries: [{ uid: 0, content: 'lore' }]
} };
context.state.conversations.chat = { character: { name: 'Alice', character_book: {
    name: 'Alice Book', entries: [{ uid: 0, content: 'lore' }]
} }, worldBookIds: [] };
nextDecision = { accepted: true, checked: true };
assert.equal(await context.deleteCharacterFromLibrary('alice'), true);
assert.equal(context.state.conversations.chat.character.linkedWorldBookId,
    Object.keys(context.state.worldBooks)[0],
    'keeping an unmaterialized book records its new ID on the surviving chat copy');

reset();
context.state.characters.alice = { name: 'Alice', linkedWorldBookId: 'shared' };
context.state.characters.bob = { name: 'Bob', linkedWorldBookId: 'shared' };
context.state.worldBooks.shared = { id: 'shared', name: 'Shared', entries: {} };
nextDecision = { accepted: true, checked: false };
assert.equal(await context.deleteCharacterFromLibrary('alice'), true);
assert.ok(context.state.worldBooks.shared, 'another character keeps the shared book');
assert.ok(context.state.characters.bob);

reset();
context.state.characters.alice = { name: 'Alice', linkedWorldBookId: 'book-1' };
context.state.worldBooks['book-1'] = { id: 'book-1', name: 'Alice Book', entries: {} };
nextDecision = { accepted: true, checked: false };
saveSucceeds = false;
const alertsBefore = alertCount;
assert.equal(await context.deleteCharacterFromLibrary('alice'), false);
assert.ok(context.state.characters.alice, 'failed persistence restores the card');
assert.ok(context.state.worldBooks['book-1'], 'failed persistence restores the book');
assert.equal(alertCount, alertsBefore + 1);

reset();
context.state.settings = { globalWorldBookIds: ['shared'] };
context.state.characters.alice = { name: 'Alice', linkedWorldBookId: 'shared' };
context.state.worldBooks.shared = { id: 'shared', name: 'Global Book', entries: {} };
nextDecision = { accepted: true, checked: false };
assert.equal(await context.deleteCharacterFromLibrary('alice'), true);
assert.ok(context.state.worldBooks.shared, 'a global binding protects the book when deleting its card');
assert.ok(lastDialog.options.details.some(detail => detail.text.includes('char_delete_global_books')), 'dialog explains global use');
assert.deepEqual(Array.from(context.state.settings.globalWorldBookIds), ['shared']);
context.forgetWorldBook('shared');
assert.deepEqual(Array.from(context.state.settings.globalWorldBookIds), [], 'explicit book deletion cleans the global selection');

reset();
context.state.characters.alice = { name: 'Alice', linkedWorldBookId: 'backup-book' };
context.state.worldBooks['backup-book'] = { id: 'backup-book', name: 'Backup Book', entries: {} };
nextDecision = { accepted: true, checked: false };
let releaseFailedSave;
let deletionSaves = 0;
context.persistState = () => ++deletionSaves === 1
    ? new Promise(resolve => { releaseFailedSave = resolve; }) : Promise.resolve(true);
const deleting = context.deleteCharacterFromLibrary('alice');
await new Promise(resolve => setImmediate(resolve));
assert.equal(context.state.characters.alice, undefined);
const reading = context.backupAccessCoordinator.acquireRead();
assert.equal(context.backupAccessCoordinator.getState().phase, 'waiting');
releaseFailedSave(false);
assert.equal(await deleting, false);
const lease = await reading;
assert.ok(context.state.characters.alice, 'read waits for failed deletion to restore the card');
assert.ok(context.state.worldBooks['backup-book'], 'read waits for its book rollback as well');
assert.equal(deletionSaves, 2, 'rollback persistence also finishes before reading');
lease.release();
console.log('world-book-entry-card-deletion: all assertions passed');

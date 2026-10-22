import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const match = new RegExp('(?:async\\s+)?function ' + name + '\\(').exec(source);
    assert.ok(match, name);
    const tail = source.slice(match.index + match[0].length);
    const next = /\n(?:async\s+)?function [\w$]+\(/.exec(tail);
    assert.ok(next, 'boundary after ' + name);
    return source.slice(match.index, match.index + match[0].length + next.index);
}
const plain = value => JSON.parse(JSON.stringify(value));
const writes = [];
const alerts = [];
let save = async () => true;
const runtime = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    state: {
        settings: {}, conversations: { chat: { id: 'chat', worldBookIds: ['local'] } },
        worldBooks: {
            local: { id: 'local', name: 'Local', entries: { 0: { uid: 0, content: 'local lore' } } },
            global: { id: 'global', name: 'Global', entries: { 0: { uid: 0, content: 'global lore' } } }
        }
    },
    wiState: {},
    StorageService: { _savesArmed: true, saveAll: async snapshot => { writes.push(plain(snapshot)); return save(snapshot); } },
    buildCurrentPersistenceSnapshot: () => ({
        settings: runtime.getSafeSettingsForPersist(), conversations: plain(runtime.state.conversations)
    }),
    refreshWorldBookBindingControls() {}, announceWorldBookBindingStatus() {}, updateStorageCommitStatusUI() {}, showStorageSaveProblem() {},
    showGlassAlert: async message => { alerts.push(message); },
    t: key => key === 'world_book_effective_count' ? '{entries} entries from {books} books' : key,
    dom: { wiEntryCount: {} }, getActiveConv: () => runtime.state.conversations.chat,
    renderWorldInfoActivationOverrideBtn() {},
    document: { getElementById: () => null }, console,
    hashFrontendText: text => text, getConversationCharacters: () => [],
    getMvuEntryLabel: entry => entry.comment || '',
};
vm.createContext(runtime);
vm.runInContext('var _persistRevision = 0, _persistCommittedRevision = 0, _persistInFlight = 0, _persistQueue = Promise.resolve();', runtime);
for (const name of [
    'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds',
    'worldBookBindingKey', 'setWorldBookBinding', 'queueWorldBookBindingFlush', 'queueStatePersistence', 'getSafeSettingsForPersist',
    'passesCharacterFilter', 'getActiveWI', 'getWorldInfo', 'getMergedWorldInfoForConv', 'passesConversationCharacterFilter', 'collectMvuWorldBookEntries', 'getWorldBookExportPlan', 'worldInfoToCharacterBook', 'entriesToSTFormat', 'renderWorldInfoBadge'
]) vm.runInContext(extract(name), runtime);

const state = runtime.state;
assert.deepEqual(plain(runtime.getGlobalWorldBookIds()), [], 'old settings do not enable books');
assert.deepEqual(plain(runtime.getEffectiveWorldBookIds(null)), []);
state.settings.globalWorldBookIds = ['global', 'local', 'global', 'missing', null, {}, '__proto__', 'constructor'];
assert.deepEqual(plain(runtime.getGlobalWorldBookIds()), ['global', 'local']);
assert.deepEqual(plain(runtime.getEffectiveWorldBookIds(state.conversations.chat)), ['local', 'global']);
assert.deepEqual(plain(runtime.getSafeSettingsForPersist().globalWorldBookIds), ['global', 'local'], 'all persisted settings normalize references');
state.settings.globalWorldBookIds = 'global';
assert.deepEqual(plain(runtime.getGlobalWorldBookIds()), []);

state.settings.globalWorldBookIds = ['global'];
state.worldBookOrder = ['global', 'local'];
assert.deepEqual(plain(runtime.getEffectiveWorldBookIds(state.conversations.chat)), ['local', 'global'], 'display ordering does not affect runtime order');
assert.deepEqual(plain(runtime.collectMvuWorldBookEntries(state.conversations.chat).map(row => row.entry.content)), ['local lore', 'global lore']);
// A global-only book keeps each entry's character filter for MVU reads; a chat's own book does not change.
state.worldBooks.global.entries[1] = { uid: 1, content: 'filtered lore', characterFilter: { isExclude: false, names: ['Alice'], tags: [] } };
state.worldBooks.local.entries[1] = { uid: 1, content: 'local filtered lore', characterFilter: { isExclude: false, names: ['Alice'], tags: [] } };
const mvuContents = () => plain(runtime.collectMvuWorldBookEntries(state.conversations.chat).map(row => row.entry.content));
assert.deepEqual(mvuContents(), ['local lore', 'local filtered lore', 'global lore'], 'a filtered global entry stays out of other chats');
runtime.getConversationCharacters = () => [{ name: 'Bob' }, { name: 'alice', tags: [] }];
assert.deepEqual(mvuContents(), ['local lore', 'local filtered lore', 'global lore', 'filtered lore'], 'a matching chat member keeps it');
runtime.getConversationCharacters = () => [];
delete state.worldBooks.global.entries[1];
delete state.worldBooks.local.entries[1];

// Editor fallbacks use the books that apply to the chat, including global ones.
runtime.state.conversations.blank = { id: 'blank', worldBookIds: [] };
runtime.getActiveConv = () => runtime.state.conversations.blank;
assert.equal(runtime.getActiveWI(), state.worldBooks.global, 'a chat with only global books edits the global book');
assert.equal(runtime.state.conversations.blank.worldInfo, undefined, 'no empty legacy store is created');
runtime.getActiveConv = () => runtime.state.conversations.chat;
assert.equal(runtime.getActiveWI(), state.worldBooks.local, 'the chat\'s own book comes first');
delete runtime.state.conversations.blank;

const exported = runtime.getWorldBookExportPlan(state.conversations.chat);
assert.equal(exported.characterBook.entries.length, 1);
assert.equal(exported.characterBook.entries[0].content, 'local lore');
assert.equal(exported.extraBooks.length, 0, 'a globally enabled book is not exported with a card');
runtime.renderWorldInfoBadge();
assert.equal(runtime.dom.wiEntryCount.textContent, 2);
assert.equal(runtime.dom.wiEntryCount.title, '2 entries from 2 books');
state.conversations.chat.worldInfo = { entries: { 0: { content: 'legacy lore' } } };
runtime.renderWorldInfoBadge();
assert.equal(runtime.dom.wiEntryCount.title, '3 entries from 3 books', 'badge includes the legacy source too');
delete state.conversations.chat.worldInfo;

assert.equal(await runtime.setWorldBookBinding('global', 'conversation', true, 'chat'), true);
assert.deepEqual(plain(state.conversations.chat.worldBookIds), ['local', 'global']);
assert.equal(await runtime.setWorldBookBinding('global', 'conversation', false, 'chat'), true);
assert.deepEqual(plain(runtime.getEffectiveWorldBookIds(state.conversations.chat)), ['local', 'global'], 'global binding survives unlinking this chat');
assert.equal(await runtime.setWorldBookBinding('global', 'global', false), true);
assert.deepEqual(plain(state.settings.globalWorldBookIds), []);
assert.deepEqual(plain(state.conversations.chat.worldBookIds), ['local']);

save = async () => false;
assert.equal(await runtime.setWorldBookBinding('global', 'global', true), false);
assert.deepEqual(plain(state.settings.globalWorldBookIds), [], 'failed save rolls back the selection');
assert.equal(alerts.at(-1), 'world_book_binding_failed');
assert.deepEqual(Object.keys(runtime.wiState.bindingPending), []);

// A later intent is kept while the earlier save is still pending. Queue rollback
// happens before the next intent is applied, so it cannot undo the later selection.
let finishFirst;
let startedFirst;
const started = new Promise(resolve => { startedFirst = resolve; });
let calls = 0;
save = () => {
    if (++calls === 1) { startedFirst(); return new Promise(resolve => { finishFirst = resolve; }); }
    return Promise.resolve(true);
};
const first = runtime.setWorldBookBinding('global', 'global', true);
await started;
const second = runtime.setWorldBookBinding('global', 'global', false);
const third = runtime.setWorldBookBinding('global', 'global', true);
const key = runtime.worldBookBindingKey('global', 'global');
assert.equal(runtime.wiState.bindingPending[key].enabled, true);
finishFirst(false);
assert.deepEqual(await Promise.all([first, second, third]), [false, true, true]);
assert.deepEqual(plain(state.settings.globalWorldBookIds), ['global']);
assert.deepEqual(writes.at(-1).settings.globalWorldBookIds, ['global']);
assert.deepEqual(Object.keys(runtime.wiState.bindingPending), []);

// Clicks made before a queued save starts share one snapshot write.
const writesBefore = writes.length;
const burst = [
    runtime.setWorldBookBinding('global', 'global', false),
    runtime.setWorldBookBinding('global', 'conversation', true, 'chat'),
    runtime.setWorldBookBinding('global', 'global', true),
    runtime.setWorldBookBinding('local', 'global', true)
];
assert.deepEqual(await Promise.all(burst), [true, true, true, true]);
assert.equal(writes.length, writesBefore + 1, 'one write for the whole burst');
assert.deepEqual(writes.at(-1).settings.globalWorldBookIds, ['global', 'local']);
assert.deepEqual(plain(state.conversations.chat.worldBookIds), ['local', 'global']);
assert.equal(runtime.wiState.bindingFlush, null);
save = async () => false;
const failedBurst = [
    runtime.setWorldBookBinding('local', 'global', false),
    runtime.setWorldBookBinding('global', 'conversation', false, 'chat')
];
assert.deepEqual(await Promise.all(failedBurst), [false, false]);
assert.deepEqual(plain(state.settings.globalWorldBookIds), ['global', 'local'], 'a failed burst rolls back every change');
assert.deepEqual(plain(state.conversations.chat.worldBookIds), ['local', 'global']);
save = async () => true;
assert.equal(await runtime.setWorldBookBinding('local', 'global', false), true);
assert.equal(await runtime.setWorldBookBinding('global', 'conversation', false, 'chat'), true);
assert.deepEqual(plain(state.conversations.chat.worldBookIds), ['local']);

assert.equal(await runtime.setWorldBookBinding('missing', 'global', true), false);
assert.equal(await runtime.setWorldBookBinding('__proto__', 'global', true), false);
assert.equal(await runtime.setWorldBookBinding('constructor', 'global', true), false);
assert.equal(await runtime.setWorldBookBinding('local', 'conversation', true, 'missing'), false);
assert.equal(await runtime.setWorldBookBinding('local', 'invalid', true), false);

runtime.StorageService._savesArmed = false;
assert.equal(await runtime.setWorldBookBinding('global', 'global', false), false);
assert.deepEqual(plain(state.settings.globalWorldBookIds), ['global'], 'disarmed storage cannot change the selection');
console.log('global-world-book-binding: all assertions passed');

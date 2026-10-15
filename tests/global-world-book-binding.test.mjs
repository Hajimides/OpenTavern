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
    refreshWorldBookBindingControls() {}, updateStorageCommitStatusUI() {}, showStorageSaveProblem() {},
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
    'worldBookBindingKey', 'setWorldBookBinding', 'queueStatePersistence', 'getSafeSettingsForPersist',
    'collectMvuWorldBookEntries', 'getWorldBookExportPlan', 'worldInfoToCharacterBook', 'entriesToSTFormat', 'renderWorldInfoBadge'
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
assert.equal(await runtime.setWorldBookBinding('missing', 'global', true), false);
assert.equal(await runtime.setWorldBookBinding('__proto__', 'global', true), false);
assert.equal(await runtime.setWorldBookBinding('constructor', 'global', true), false);
assert.equal(await runtime.setWorldBookBinding('local', 'conversation', true, 'missing'), false);
assert.equal(await runtime.setWorldBookBinding('local', 'invalid', true), false);

runtime.StorageService._savesArmed = false;
assert.equal(await runtime.setWorldBookBinding('global', 'global', false), false);
assert.deepEqual(plain(state.settings.globalWorldBookIds), ['global'], 'disarmed storage cannot change the selection');
console.log('global-world-book-binding: all assertions passed');

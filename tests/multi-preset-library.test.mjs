import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
function extract(name) {
    const marker = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
    const found = marker.exec(source);
    assert.ok(found, name);
    const start = found.index;
    const rest = source.slice(start + found[0].length);
    const next = /\n(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/.exec(rest);
    assert.ok(next, 'Missing boundary after ' + name);
    return source.slice(start, start + found[0].length + next.index).trim();
}

const writes = [];
let allowSave = false;
const context = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    console, Date, JSON, Math, Promise, Object, Array, String, Number,
    state: { settings: {}, conversations: {}, conversationOrder: [], worldBookOrder: [],
        activeConvId: null, worldBooks: {}, characters: {}, isGenerating: false },
    defaultSettings: () => ({}), makeId: (() => { let n = 0; return () => String(++n); })(),
    StorageService: { _savesArmed: true, _idbExpectedKnown: true, _idbExpectedMeta: null,
        saveAll: async data => { writes.push(JSON.parse(JSON.stringify(data))); return allowSave; } },
    preparePersistableSnapshot: data => ({ data }),
    STATE_SCHEMA_VERSION: 5, MESSAGE_HISTORY_VERSION: 1,
    updateStorageCommitStatusUI: () => {}, showStorageSaveProblem: () => {},
    updateStorageInfo: () => {}, updateInputState: () => {}, renderSillyTavernPresetSettings: () => {},
    renderTokenBar: () => {}, renderMessages: () => {}, getActiveConv: () => null,
    appStore: { notify: () => {} }, document: { getElementById: () => null },
    t: key => key, setExportAllBusy: () => {}, recordBackupMade: () => {},
    // The full backup is streamed into a Blob; parsing it back also checks it is valid JSON.
    Blob,
    downloadBlobFile: async blob => { context.exported = JSON.parse(await blob.text()); },
    alertExportPrepareError: error => { throw error; },
    setTimeout, clearTimeout,
};
vm.createContext(context);
vm.runInContext('var _persistTimeout = null, _persistRevision = 0, _persistCommittedRevision = 0, _persistInFlight = 0, _persistQueue = Promise.resolve();', context);
for (const name of [
    'defaultSillyTavernPreset', 'presetHasContent', 'makeBuiltinPresetLibrary', 'makePresetLibraryFromLegacy',
    'normalizePresetLibrary', 'ensureSillyTavernPresetLibrary', 'presetLibraryIsReadOnly', 'getPresetById',
    'getActiveSillyTavernPreset', 'startPresetDraft', 'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'getSafeSettingsForPersist',
    'buildCurrentPersistenceSnapshot', 'queueStatePersistence', 'commitPresetDraft',
    'isPlaceholderConversationTitle', 'isPlaceholderConversation',
    'countSubstantialSnapshotParts', 'snapshotHasSubstantialUserData',
    'exportAllConversations', 'waitForPaint', 'settingsHaveApiKeys', 'backupSettings', 'backupJsonReplacer',
    'buildFullBackupBlob', 'isDerivedPersistenceKey', 'isUnsafePersistenceKey'
]) vm.runInContext(extract(name), context);
vm.runInContext('var pendingPresetDraft = null, presetLibraryMigrated = false;', context);

const old = context.defaultSillyTavernPreset();
old.name = 'Legacy';
old.prompts.push({ id: 'main', content: 'Keep me' });
old.regexScriptsEnabled = true;
context.state.settings.sillyTavernPreset = old;
const migrated = context.ensureSillyTavernPresetLibrary();
assert.equal(migrated.items.length, 2);
assert.equal(migrated.items[1].preset.prompts[0].content, 'Keep me');
assert.equal(migrated.items[1].preset.regexScriptsEnabled, true);
assert.equal(context.ensureSillyTavernPresetLibrary().items.length, 2, 'migration is idempotent');
assert.equal(context.snapshotHasSubstantialUserData({ settings: { sillyTavernPresetLibrary: migrated } }), true);
assert.equal(context.snapshotHasSubstantialUserData({ settings: { sillyTavernPresetLibrary: context.makeBuiltinPresetLibrary() } }), false);
assert.equal(context.getSafeSettingsForPersist().sillyTavernPreset, undefined, 'legacy object is not duplicated in new snapshots');

const beforeId = migrated.activeId;
let draft = context.startPresetDraft('activate');
draft.library.activeId = 'builtin';
assert.equal(context.getActiveSillyTavernPreset().name, 'Legacy', 'uncommitted switch does not affect runtime');
assert.equal(await context.commitPresetDraft(), false);
assert.equal(context.getActiveSillyTavernPreset().name, 'Legacy', 'failed switch leaves runtime on old preset');
assert.equal(context.pendingPresetDraft.status, 'failed');
await context.queueStatePersistence();
assert.equal(writes.at(-1).settings.sillyTavernPresetLibrary.activeId, beforeId, 'ordinary save excludes draft');

allowSave = true;
assert.equal(await context.commitPresetDraft(), true);
assert.equal(context.pendingPresetDraft, null);
assert.equal(context.ensureSillyTavernPresetLibrary().activeId, 'builtin');
await context.queueStatePersistence();
assert.equal(writes.at(-1).settings.sillyTavernPresetLibrary.activeId, 'builtin', 'later save sees committed switch');

await context.exportAllConversations();
assert.equal(context.exported.type, 'opentavern-full-export');
assert.equal(context.exported.conversations.length, 0);
assert.equal(context.exported.settings.sillyTavernPresetLibrary.items.length, 2);

context.state.settings = { sillyTavernPreset: context.defaultSillyTavernPreset() };
assert.equal(context.ensureSillyTavernPresetLibrary().items.length, 1, 'empty legacy preset creates only built-in item');
const duplicate = context.normalizePresetLibrary({ version: 1, activeId: 'missing', items: [
    { id: 'builtin', preset: context.defaultSillyTavernPreset() },
    { id: 'same', preset: old }, { id: 'same', preset: old }
] });
assert.equal(new Set(duplicate.items.map(item => item.id)).size, duplicate.items.length);
assert.equal(duplicate.activeId, 'builtin');
context.state.settings.sillyTavernPresetLibrary = {
    version: 1, activeId: 'same', items: [
        { id: 'builtin', preset: context.defaultSillyTavernPreset() },
        { id: 'same', preset: old }, { id: 'same', preset: old }
    ]
};
const repaired = context.ensureSillyTavernPresetLibrary();
assert.equal(new Set(repaired.items.map(item => item.id)).size, repaired.items.length,
    'loaded duplicate IDs are repaired once');
assert.equal(context.ensureSillyTavernPresetLibrary(), repaired, 'normal reads reuse the validated library');

assert.match(source, /confirmedEmptyDeletion[\s\S]*shouldRefuseEmptySnapshotWrite/);
assert.match(source, /STORAGE_PRESET_DELETE_KEY/);
assert.match(source, /function exportAllConversations\([\s\S]*?convs\.length === 0 && !snapshotHasSubstantialUserData\(state\)/);
console.log('multi-preset-library: passed');

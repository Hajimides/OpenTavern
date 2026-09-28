/**
 * Full backup restore (docs/android-large-backup-export-import-plan.md §6.1–6.2):
 * merge into this device (local copies win on collisions), each part valid on its own,
 * success reported only after the merged data is saved, and an unsaved restore undone in memory.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const from = source.slice(Math.max(0, start - 6), start) === 'async ' ? start - 6 : start;
    const next = source.indexOf('\nfunction ', start + marker.length);
    const nextAsync = source.indexOf('\nasync function ', start + marker.length);
    const end = [next, nextAsync].filter((i) => i !== -1).sort((a, b) => a - b)[0];
    return source.slice(from, end).trim();
}

const FUNCTIONS = [
    'isFullBackupData', 'backupConversationList', 'prepareImportedConversation', 'charactersFromConversations',
    'planFullBackupRestore', 'newImportChanges', 'undoImportChanges', 'renderAfterImport', 'commitImportChanges',
    'applyFullBackupRestore', 'fullBackupRestoreSummary', 'restoreFullBackup', 'runImportExclusively', 'importConversations',
    'importConversationExport', 'settingsHaveApiKeys', 'ensureSafeStorageId', 'isSafeStorageId',
    'isUnsafePersistenceKey', 'assignOwnSafe'
];

function templateT(key) {
    return {
        restore_line_conversations: 'conversations +{added} ={existing}',
        restore_line_characters: 'characters +{added} ={existing}',
        restore_line_world_books: 'worldBooks +{added} ={existing}',
        restore_line_invalid: ' !{invalid}',
        import_conv_success: 'imported ',
        import_conv_success_suffix: ' conversation(s)',
        import_conv_duplicate: ' duplicate(s)'
    }[key] || key;
}

function makeRuntime({ state, confirms = [], saved = true, presetImported = true } = {}) {
    const runtime = {
        state,
        alerts: [],
        confirmAsked: [],
        persistCalls: 0,
        presetCalls: [],
        reloads: 0,
        t: templateT,
        alert(message) { runtime.alerts.push(String(message)); },
        confirm(message) { runtime.confirmAsked.push(message); return confirms.shift() === true; },
        persistState() {
            runtime.persistCalls++;
            runtime.savedSnapshot = JSON.parse(JSON.stringify({
                conversations: Object.keys(runtime.state.conversations), characters: Object.keys(runtime.state.characters),
                worldBooks: Object.keys(runtime.state.worldBooks), settings: runtime.state.settings
            }));
            return typeof saved === 'function' ? saved() : Promise.resolve(saved);
        },
        importPresetLibraryData(data) { runtime.presetCalls.push(data); return Promise.resolve(presetImported); },
        location: { reload() { runtime.reloads++; } },
        console: { error() {}, warn() {} },
        normalizeConversation() {},
        ensureWorldBookOrder() {},
        requestRender() {},
        makeId: (() => { let n = 0; return () => 'new-' + (++n); })(),
        API_KEY_SETTING_FIELDS: ['apiKey', 'summarizeApiKey', 'ttsApiKey', 'saveApiKey', 'saveTtsApiKey'],
        _persistTimeout: null,
        Promise, JSON, Object, Array, String, Error, clearTimeout
    };
    vm.createContext(runtime);
    vm.runInContext(FUNCTIONS.map(extractFunction).join('\n'), runtime);
    return runtime;
}

function localState() {
    return {
        settings: {
            apiKey: 'sk-local', summarizeApiKey: '', ttsApiKey: '', saveApiKey: true, saveTtsApiKey: false,
            backupIncludeApiKeys: true, uiTheme: 'new-dark', lang: 'zh-CN',
            sillyTavernPresetLibrary: { version: 1, activeId: 'local', items: [] }
        },
        conversations: { c1: { id: 'c1', title: 'local c1', messages: [{ role: 'user', content: 'mine' }] } },
        conversationOrder: ['c1'],
        characters: { alice: { name: 'Alice', description: 'local' } },
        worldBooks: { wb1: { name: 'Local lore' } },
        worldBookOrder: ['wb1'],
        activeConvId: 'c1'
    };
}

function backup(extra = {}) {
    return {
        type: 'opentavern-full-export',
        settings: {
            apiKey: 'sk-backup', summarizeApiKey: 'sk-backup-sum', ttsApiKey: '', saveApiKey: true, saveTtsApiKey: false,
            backupIncludeApiKeys: false, uiTheme: 'classic', lang: 'en',
            sillyTavernPresetLibrary: { version: 1, activeId: 'backup', items: [{ id: 'backup' }] }
        },
        conversations: [
            { id: 'c1', title: 'backup c1', messages: [] },
            { id: 'c2', title: 'backup c2', messages: [{ role: 'user', content: 'restored' }], character: { name: 'Carol' } },
            { id: 'c3', title: 'backup c3', messages: [] },
            { title: 'no id', messages: [] },
            { id: 'c4', messages: 'not a list' }
        ],
        characters: { alice: { name: 'Alice', description: 'backup' }, bob: { name: 'Bob' } },
        worldBooks: { wb1: { name: 'Backup lore' }, wb2: { name: 'New lore' } },
        worldBookOrder: ['wb2', 'wb1'],
        ...extra
    };
}

// ------------------------------------------------------------------ merge: local copies win, counts per part
{
    const state = localState();
    const localC1 = state.conversations.c1;
    const localAlice = state.characters.alice;
    const localSettings = state.settings;
    const runtime = makeRuntime({ state, confirms: [false] });
    assert.equal(await runtime.restoreFullBackup(backup()), true);
    assert.deepEqual(runtime.confirmAsked, ['restore_settings_confirm'], 'settings are asked about, API Keys only with settings');
    assert.equal(runtime.persistCalls, 1);
    assert.equal(state.conversations.c1, localC1, 'a conversation already here is kept');
    assert.equal(state.conversations.c2.title, 'backup c2');
    assert.deepEqual([...state.conversationOrder], ['c2', 'c3', 'c1'], 'restored conversations keep the backup order, ahead of local ones');
    assert.equal(state.characters.alice, localAlice, 'a character card already here is kept');
    assert.equal(state.characters.bob.name, 'Bob');
    assert.equal(state.characters.carol.name, 'Carol', 'cards referenced by restored conversations are registered');
    assert.equal(state.worldBooks.wb1.name, 'Local lore');
    assert.equal(state.worldBooks.wb2.name, 'New lore');
    assert.deepEqual([...state.worldBookOrder], ['wb2', 'wb1']);
    assert.equal(state.settings, localSettings, 'declined settings leave the settings object untouched');
    assert.equal(runtime.presetCalls.length, 0);
    assert.equal(runtime.reloads, 0);
    assert.deepEqual(runtime.alerts, [[
        'restore_done', 'conversations +2 =1 !2', 'characters +2 =1', 'worldBooks +1 =1',
        'restore_line_settings_kept', 'restore_line_presets_skipped'
    ].join('\n')]);
}

// ------------------------------------------------------------------ a backup without conversations still restores
{
    const state = { ...localState(), conversations: {}, conversationOrder: [], activeConvId: null };
    const runtime = makeRuntime({ state, confirms: [false] });
    await runtime.restoreFullBackup({ type: 'opentavern-full-export', conversations: [],
        characters: { bob: { name: 'Bob' } }, worldBooks: { wb9: { name: 'Only lore' } } });
    assert.equal(runtime.persistCalls, 1);
    assert.equal(state.characters.bob.name, 'Bob');
    assert.equal(state.worldBooks.wb9.name, 'Only lore');
    assert.match(runtime.alerts[0], /conversations \+0 =0\ncharacters \+1 =0\nworldBooks \+1 =0/);
}

// ------------------------------------------------------------------ success is reported only after the data is saved
{
    const state = localState();
    let finishSave;
    const runtime = makeRuntime({ state, confirms: [false], saved: () => new Promise((resolve) => { finishSave = resolve; }) });
    const done = runtime.restoreFullBackup(backup());
    await Promise.resolve();
    assert.equal(runtime.persistCalls, 1);
    assert.deepEqual(runtime.alerts, [], 'nothing is reported while the save is pending');
    finishSave(true);
    await done;
    assert.equal(runtime.alerts.length, 1);
    assert.match(runtime.alerts[0], /^restore_done/);
}

// ------------------------------------------------------------------ an unsaved restore is undone in memory
{
    const state = localState();
    const before = JSON.parse(JSON.stringify(state));
    const runtime = makeRuntime({ state, confirms: [true, true], saved: false });
    assert.equal(await runtime.restoreFullBackup(backup()), false);
    assert.equal(runtime.persistCalls, 1);
    assert.deepEqual(runtime.savedSnapshot.conversations, ['c1', 'c2', 'c3'], 'the save attempt carried the merged data');
    assert.deepEqual(JSON.parse(JSON.stringify(state)), before, 'every part is back as it was');
    assert.deepEqual(runtime.alerts, ['restore_failed_not_saved']);
    assert.equal(runtime.presetCalls.length, 0, 'no preset import after a failed restore');
    assert.equal(runtime.reloads, 0);
}

// ------------------------------------------------------------------ undo removes only what the restore added (audit P1)
{
    const state = localState();
    let finishSave;
    const runtime = makeRuntime({ state, confirms: [true, false], saved: () => new Promise((resolve) => { finishSave = resolve; }) });
    const done = runtime.restoreFullBackup(backup());
    await Promise.resolve();
    // While the save is pending the user keeps working.
    const mine = { id: 'mine', title: 'written meanwhile', messages: [] };
    state.conversations.mine = mine;
    state.conversationOrder.unshift('mine');
    state.characters.dave = { name: 'Dave' };
    state.settings.model = 'chosen meanwhile';
    finishSave(false);
    await done;
    assert.deepEqual(runtime.alerts, ['restore_failed_not_saved']);
    assert.equal(state.conversations.mine, mine, 'a conversation created meanwhile stays');
    assert.deepEqual([...state.conversationOrder], ['mine', 'c1']);
    assert.equal(state.conversations.c2, undefined, 'the restored conversations are gone');
    assert.equal(state.characters.dave.name, 'Dave');
    assert.equal(state.characters.bob, undefined);
    assert.equal(state.worldBooks.wb2, undefined);
    assert.deepEqual([...state.worldBookOrder], ['wb1']);
    assert.equal(state.settings.model, 'chosen meanwhile', 'a setting changed meanwhile stays');
    assert.equal(state.settings.uiTheme, 'new-dark', 'settings the restore wrote are put back');
    assert.equal(state.settings.lang, 'zh-CN');
    assert.equal(state.activeConvId, 'c1');
}

// ------------------------------------------------------------------ a failure while adding undoes the partial import (audit P2)
{
    const state = localState();
    const before = JSON.parse(JSON.stringify(state));
    const runtime = makeRuntime({ state, confirms: [false] });
    runtime.ensureWorldBookOrder = () => { throw new Error('boom after conversations were added'); };
    assert.equal(await runtime.restoreFullBackup(backup()), false);
    assert.equal(runtime.persistCalls, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), before);
    assert.deepEqual(runtime.alerts, ['restore_failed_not_saved']);
}
{
    // A conversation that cannot be normalized is skipped before anything changes, not half-added.
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [false] });
    runtime.normalizeConversation = (conv) => { if (conv.id === 'c3') throw new TypeError("Cannot read properties of undefined (reading 'trim')"); };
    await runtime.restoreFullBackup(backup());
    assert.equal(state.conversations.c3, undefined);
    assert.equal(state.conversations.c2.title, 'backup c2');
    assert.match(runtime.alerts[0], /conversations \+1 =1 !3/);
}
{
    // A character with a non-text name is ignored instead of throwing.
    const runtime = makeRuntime({ state: localState() });
    assert.deepEqual(JSON.parse(JSON.stringify(runtime.charactersFromConversations([
        { character: { name: 42 } }, { group: { members: [{ character: { name: ' Eve ' } }, null] } }
    ]))), [{ key: 'eve', value: { name: ' Eve ' } }]);
}

// ------------------------------------------------------------------ cards deleted from the library stay deleted (audit P2)
{
    const state = { ...localState(), characters: {} };
    const runtime = makeRuntime({ state, confirms: [false] });
    await runtime.restoreFullBackup({ type: 'opentavern-full-export', charactersMigrated: true, characters: {},
        conversations: [{ id: 'old', messages: [], character: { name: 'Deleted Card' } }] });
    assert.equal(state.conversations.old.character.name, 'Deleted Card', 'the conversation keeps its copy');
    assert.deepEqual(Object.keys(state.characters), [], 'the card is not re-created in the library');
    assert.match(runtime.alerts[0], /characters \+0 =0/);
}
{
    // Backups from before the library migration still register the cards their conversations use, and count them.
    const state = { ...localState(), characters: {} };
    const runtime = makeRuntime({ state, confirms: [false] });
    await runtime.restoreFullBackup({ type: 'opentavern-full-export', characters: {},
        conversations: [{ id: 'old', messages: [], character: { name: 'Legacy' } }] });
    assert.equal(state.characters.legacy.name, 'Legacy');
    assert.match(runtime.alerts[0], /characters \+1 =0/);
}

// ------------------------------------------------------------------ stored snapshots keep their conversation order (audit P2)
{
    const runtime = makeRuntime({ state: localState() });
    const snapshot = { conversations: { older: { messages: [] }, newer: { messages: [] }, unlisted: { messages: [] } },
        conversationOrder: ['newer', 'missing', 'newer', 'older'], settings: {} };
    assert.deepEqual([...runtime.backupConversationList(snapshot)].map((conv) => conv.id), ['newer', 'older', 'unlisted']);
    const state = { ...localState(), conversations: {}, conversationOrder: [], activeConvId: null };
    const restoring = makeRuntime({ state, confirms: [false] });
    await restoring.restoreFullBackup(snapshot);
    assert.deepEqual([...state.conversationOrder], ['newer', 'older', 'unlisted']);
}

// ------------------------------------------------------------------ the emergency export never carries API Keys (audit P1)
{
    const exported = [];
    const context = {
        state: { settings: {}, conversationOrder: ['c1'], conversations: { c1: { id: 'c1', messages: [] } }, worldBookOrder: [], characters: {}, worldBooks: {} },
        STATE_SCHEMA_VERSION: 1, MESSAGE_HISTORY_VERSION: 1, Date,
        getSafeSettingsForPersist: () => ({ apiKey: 'sk-live', summarizeApiKey: 'sk-sum', ttsApiKey: 'sk-tts', saveApiKey: true, model: 'm' }),
        downloadJsonFile: (data) => { exported.push(data); return Promise.resolve(); }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('exportCurrentStorageSnapshot') + '\n' + extractFunction('backupSettings'), context);
    context.state.settings.backupIncludeApiKeys = true;
    await context.exportCurrentStorageSnapshot();
    assert.deepEqual([exported[0].settings.apiKey, exported[0].settings.summarizeApiKey, exported[0].settings.ttsApiKey], ['', '', '']);
    assert.equal(exported[0].settings.model, 'm');
}

// ------------------------------------------------------------------ settings and API Keys are separate choices
{
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [true, false] });
    const data = backup();
    await runtime.restoreFullBackup(data);
    assert.deepEqual(runtime.confirmAsked, ['restore_settings_confirm', 'restore_api_keys_confirm']);
    assert.equal(state.settings.uiTheme, 'classic');
    assert.equal(state.settings.lang, 'en');
    assert.equal(state.settings.apiKey, 'sk-local', 'declined keys stay local');
    assert.equal(state.settings.summarizeApiKey, '');
    assert.equal(state.settings.backupIncludeApiKeys, true, 'the backup-keys choice belongs to this device');
    assert.equal(state.settings.sillyTavernPresetLibrary.activeId, 'local', 'the preset library goes through its own import');
    assert.deepEqual(runtime.presetCalls, [data]);
    assert.equal(runtime.reloads, 1, 'restored settings are applied through a reload');
    assert.match(runtime.alerts[0], /restore_line_settings_applied\nrestore_line_api_keys_kept\nrestore_line_presets_imported$/);
}
{
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [true, true], presetImported: false });
    await runtime.restoreFullBackup(backup());
    assert.equal(state.settings.apiKey, 'sk-backup');
    assert.equal(state.settings.summarizeApiKey, 'sk-backup-sum');
    assert.match(runtime.alerts[0], /restore_line_api_keys_applied\nrestore_line_presets_skipped$/);
}
{
    // A backup made without keys never blanks the keys on this device.
    const state = localState();
    const data = backup();
    data.settings.apiKey = '';
    data.settings.summarizeApiKey = '';
    const runtime = makeRuntime({ state, confirms: [true] });
    await runtime.restoreFullBackup(data);
    assert.deepEqual(runtime.confirmAsked, ['restore_settings_confirm']);
    assert.equal(state.settings.apiKey, 'sk-local');
}

// ------------------------------------------------------------------ nothing new, nothing at all
{
    const state = localState();
    const runtime = makeRuntime({ state });
    await runtime.restoreFullBackup({ type: 'opentavern-full-export', conversations: [{ id: 'c1', messages: [] }],
        characters: { alice: { name: 'Alice' } } });
    assert.equal(runtime.persistCalls, 0, 'nothing to save when everything is already here');
    assert.match(runtime.alerts[0], /conversations \+0 =1\ncharacters \+0 =1/);
}
{
    const runtime = makeRuntime({ state: localState() });
    assert.equal(await runtime.restoreFullBackup({ type: 'opentavern-full-export', conversations: [] }), false);
    assert.deepEqual(runtime.alerts, ['restore_nothing']);
    assert.equal(runtime.persistCalls, 0);
}

// ------------------------------------------------------------------ what counts as a full backup
{
    const runtime = makeRuntime({ state: localState() });
    assert.equal(runtime.isFullBackupData({ type: 'opentavern-full-export', conversations: [] }), true);
    assert.equal(runtime.isFullBackupData({ conversations: { c9: { messages: [] } }, settings: {} }), true, 'an untyped stored snapshot');
    assert.equal(runtime.isFullBackupData({ type: 'opentavern-export', conversations: [], characters: {} }), false);
    assert.equal(runtime.isFullBackupData({ conversations: [{ id: 'c9', messages: [] }] }), false);
    assert.equal(runtime.backupConversationList({ conversations: { c9: { messages: [] } } })[0].id, 'c9');
}

// ------------------------------------------------------------------ plain conversation imports (not full backups)
class FakeFileReader {
    readAsText(file) { this.onload({ target: { result: file.text } }); }
}
async function importText(runtime, text) {
    runtime.FileReader = FakeFileReader;
    runtime.shouldRejectOversizedConversationImport = () => Promise.resolve(false);
    runtime.looksLikeSillyTavernJsonl = () => false;
    runtime.sanitizeLoadedSnapshot = () => {};
    await runtime.importConversations({ name: 'x.json', text });
}
{
    // No valid conversation: nothing is added, not even the export's character cards (N7).
    const state = localState();
    const runtime = makeRuntime({ state });
    await importText(runtime, JSON.stringify({ type: 'opentavern-export', conversations: [{ id: 'bad' }],
        characters: { zed: { name: 'Zed' } } }));
    assert.equal(state.characters.zed, undefined);
    assert.equal(runtime.persistCalls, 0);
    assert.deepEqual(runtime.alerts, ['import_conv_error']);
}
{
    // A plain import that cannot be saved is undone and not reported as imported (A5).
    const state = localState();
    const before = JSON.parse(JSON.stringify(state));
    const runtime = makeRuntime({ state, saved: false });
    await importText(runtime, JSON.stringify({ type: 'opentavern-export', conversations: [{ id: 'c1', messages: [] }],
        characters: { zed: { name: 'Zed' } } }));
    assert.equal(runtime.persistCalls, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), before);
    assert.deepEqual(runtime.alerts, ['restore_failed_not_saved']);
}
{
    // Plain imports keep their behaviour: a colliding conversation is added as a copy.
    const state = localState();
    const runtime = makeRuntime({ state });
    await importText(runtime, JSON.stringify({ type: 'opentavern-export', conversations: [{ id: 'c1', messages: [] }] }));
    assert.equal(runtime.persistCalls, 1);
    assert.ok(state.conversations['new-1']);
    assert.ok(state.conversations.c1);
    assert.deepEqual(runtime.alerts, ['imported 1 conversation(s) 1 duplicate(s)']);
}
{
    // A full backup chosen in the conversation import goes through the restore.
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [false] });
    await importText(runtime, JSON.stringify(backup()));
    assert.match(runtime.alerts[0], /^restore_done/);
}

// ------------------------------------------------------------------ overlapping imports run one after another (audit P2)
function deferredSaves() {
    const pending = [];
    return {
        pending,
        next: () => new Promise((resolve) => pending.push(resolve))
    };
}
function startImport(runtime, text) {
    runtime.FileReader = FakeFileReader;
    runtime.shouldRejectOversizedConversationImport = () => Promise.resolve(false);
    runtime.looksLikeSillyTavernJsonl = () => false;
    runtime.sanitizeLoadedSnapshot = () => {};
    return runtime.importConversations({ name: 'x.json', text });
}
async function settle() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
}
{
    // B must not count A's unsaved conversation as "already here" and report success without saving.
    const state = localState();
    const saves = deferredSaves();
    const runtime = makeRuntime({ state, confirms: [false, false], saved: saves.next });
    const onlyNew = JSON.stringify({ type: 'opentavern-full-export', conversations: [{ id: 'fresh', messages: [] }] });
    const first = startImport(runtime, onlyNew);
    const second = startImport(runtime, onlyNew);
    await settle();
    assert.equal(runtime.persistCalls, 1, 'the second import waits before planning');
    assert.deepEqual(runtime.alerts, []);
    saves.pending[0](false);
    await settle();
    assert.equal(runtime.alerts[0], 'restore_failed_not_saved');
    assert.equal(state.conversations.fresh.messages.length, 0, 'the second import plans against the undone state and adds it again');
    assert.equal(runtime.persistCalls, 2);
    saves.pending[1](true);
    await Promise.all([first, second]);
    assert.match(runtime.alerts[1], /conversations \+1 =0/);
    assert.ok(state.conversations.fresh);
}
{
    // Two settings restores that both fail leave the original settings, not the first restore's.
    const state = localState();
    const saves = deferredSaves();
    const runtime = makeRuntime({ state, confirms: [true, false, true, false], saved: saves.next });
    const a = backup(); a.settings.uiTheme = 'from-A'; delete a.settings.sillyTavernPresetLibrary;
    const b = backup(); b.settings.uiTheme = 'from-B'; delete b.settings.sillyTavernPresetLibrary;
    const first = startImport(runtime, JSON.stringify(a));
    const second = startImport(runtime, JSON.stringify(b));
    await settle();
    assert.equal(state.settings.uiTheme, 'from-A');
    saves.pending[0](false);
    await settle();
    assert.equal(runtime.persistCalls, 2, 'B planned and saved only after A was undone');
    assert.equal(state.settings.uiTheme, 'from-B');
    saves.pending[1](false);
    await Promise.all([first, second]);
    assert.equal(state.settings.uiTheme, 'new-dark', 'both failed: the original settings remain');
    assert.deepEqual(runtime.alerts, ['restore_failed_not_saved', 'restore_failed_not_saved']);
    assert.equal(runtime.reloads, 0);
}

// ------------------------------------------------------------------ the preset library entry accepts large full backups
const presetFileSource = extractFunction('importPresetLibraryFile');
assert.match(presetFileSource, /shouldRejectOversizedConversationImport\(file\)/, 'full backups over the plain JSON limit reach the preset import');
assert.doesNotMatch(presetFileSource, /!file \|\| rejectOversizedImportFile\(file\)/);
assert.match(extractFunction('importPresetLibraryData'), /commitPresetDraft\(\)/);

console.log('full-backup-restore: all assertions passed');

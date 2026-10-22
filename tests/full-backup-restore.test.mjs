import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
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
    'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'applyFullBackupRestore', 'fullBackupRestoreSummary', 'restoreFullBackup', 'runImportExclusively', 'importConversations',
    'importConversationExport', 'importSillyTavernJsonlText', 'saveEverythingBeforeReload', 'askToReloadAfterRestore', 'reloadWouldLoseWork', 'applySettingsToPage', 'hasStreamingDraft', 'hasOpenEditor', 'hasUnsentComposerInput', 'settingsHaveApiKeys', 'ensureSafeStorageId', 'isSafeStorageId',
    'isUnsafePersistenceKey', 'assignOwnSafe', 'isPlainObject', 'regexScriptHasId', 'regexScriptContentKey', 'mergeGlobalRegexScripts', 'restoreGlobalRegexSettings', 'buildCurrentPersistenceSnapshot', 'queueStatePersistence', 'persistState',
    // Full backups are read entity by entity (docs/android-large-backup-revised-plan.md §3).
    'isFullBackupImportFile', 'peekImportFileText', 'looksLikeOpenTavernFullExport', 'readFullBackupForImport', 'readFullBackupFile',
    'createFullBackupParser', 'makeFullBackupReadError', 'defineParsedProperty', 'describeFullBackupReadError', 'readExportBlobSlice',
    'formatExportBytes', 'isExportResourceError', 'importReadingLabel', 'setImportConvBusy', 'setButtonBusy'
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
        backupAccessCoordinator: createBackupReadCoordinator(),
        state,
        alerts: [],
        confirmAsked: [],
        persistCalls: 0,
        presetCalls: [],
        reloads: 0,
        t: templateT,
        alert(message) { runtime.alerts.push(String(message)); },
        confirm(message) { runtime.confirmAsked.push(message); return confirms.shift() === true; },
        // The page's own confirm dialog, used to ask whether to reload after restoring settings.
        reloadQuestions: [],
        reloadAnswer: true,
        showGlassConfirm(message) {
            // Restore questions (UI-12: page dialog instead of native confirm) keep their scripted answers.
            if (message === 'restore_settings_confirm' || message === 'restore_api_keys_confirm' || message === 'restore_global_regex_confirm') return Promise.resolve(runtime.confirm(message));
            runtime.reloadQuestions.push(String(message));
            return Promise.resolve(runtime.reloadAnswer);
        },
        // The real save queue runs against a stub of the storage boundary.
        StorageService: {
            _savesArmed: true,
            saveAll(data) {
                runtime.persistCalls++;
                runtime.savedSnapshot = JSON.parse(JSON.stringify({
                    conversations: Object.keys(data.conversations), characters: Object.keys(data.characters),
                    worldBooks: Object.keys(data.worldBooks), settings: data.settings
                }));
                const outcome = typeof saved === 'function' ? saved(data) : Promise.resolve(saved);
                return Promise.resolve(outcome).then((ok) => { if (ok === true) runtime.storedSnapshots.push(runtime.savedSnapshot); return ok; });
            }
        },
        storedSnapshots: [],
        pendingPresetDraft: null,
        STATE_SCHEMA_VERSION: 1,
        MESSAGE_HISTORY_VERSION: 1,
        Date,
        getSafeSettingsForPersist() { return Object.assign({}, runtime.state.settings); },
        updateStorageCommitStatusUI() {},
        showStorageSaveProblem() {},
        updateStorageInfo() {},
        document: { getElementById() { return null; } },
        setTimeout,
        importPresetLibraryData(data) { runtime.presetCalls.push(data); return Promise.resolve(presetImported); },
        location: { reload() { runtime.reloads++; } },
        console: { error() {}, warn() {} },
        normalizeConversation() {},
        ensureWorldBookOrder() {},
        requestRender() {},
        makeId: (() => { let n = 0; return () => 'new-' + (++n); })(),
        API_KEY_SETTING_FIELDS: ['apiKey', 'summarizeApiKey', 'ttsApiKey', 'saveApiKey', 'saveTtsApiKey'],
        _persistTimeout: null,
        Promise, JSON, Object, Array, String, Error, Math, clearTimeout, TextDecoder, Uint8Array,
        busyLabels: [],
        dom: { importConvBtn: {
            disabled: false, textContent: 'Import', attrs: {},
            getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; },
            setAttribute(name, value) { this.attrs[name] = value; },
            removeAttribute(name) { delete this.attrs[name]; }
        } }
    };
    vm.createContext(runtime);
    vm.runInContext('var _persistRevision = 0, _persistCommittedRevision = 0, _persistInFlight = 0, _persistQueue = Promise.resolve(), _settingsReplacedStamp = 0;', runtime);
    vm.runInContext('var FULL_BACKUP_READ_WINDOW_BYTES = 64, FULL_BACKUP_FRAGMENT_MAX_BYTES = 256 * 1024 * 1024, ' +
        "FULL_BACKUP_SPLIT_FIELDS = ['conversations', 'characters', 'worldBooks'], IMPORT_JSON_TYPE_PEEK_BYTES = 8 * 1024;", runtime);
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
    await settle();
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
    await settle();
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
    assert.equal(runtime.reloads, 1, 'restored settings are applied through a reload the user agreed to');
    assert.deepEqual(runtime.alerts, [], 'the summary is part of the reload question');
    assert.match(runtime.reloadQuestions[0], /restore_line_settings_applied\nrestore_line_api_keys_kept\nrestore_line_presets_imported\n\nrestore_reload_ask$/);
}
{
    // The page is never reloaded without asking: declining keeps it, and the page follows the
    // restored settings as far as it can without a reload.
    const state = localState();
    const data = backup();
    delete data.settings.sillyTavernPresetLibrary;
    const runtime = makeRuntime({ state, confirms: [true, false] });
    runtime.reloadAnswer = false;
    const applied = [];
    runtime.applyUiTheme = (theme) => applied.push(theme);
    await runtime.restoreFullBackup(data);
    assert.equal(runtime.reloadQuestions.length, 1);
    assert.equal(runtime.reloads, 0);
    assert.deepEqual(runtime.alerts, [], 'nothing more to say after "Later"');
    assert.deepEqual(applied, ['classic']);
    assert.equal(state.settings.uiTheme, 'classic', 'the restored settings stay');
}
{
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [true, true], presetImported: false });
    await runtime.restoreFullBackup(backup());
    assert.equal(state.settings.apiKey, 'sk-backup');
    assert.equal(state.settings.summarizeApiKey, 'sk-backup-sum');
    assert.match(runtime.alerts[0], /^restore_partial\n/, 'a skipped preset library is not reported as a finished restore');
    assert.match(runtime.alerts[0], /restore_line_api_keys_applied\nrestore_line_presets_skipped\nrestore_reload_deferred$/);
    assert.equal(runtime.reloads, 0, 'a failed preset import keeps the page (audit P1)');
}
{
    // An unsaved preset draft is never thrown away by the reload, even when the backup has no presets.
    const state = localState();
    const data = backup();
    delete data.settings.sillyTavernPresetLibrary;
    const runtime = makeRuntime({ state, confirms: [true, false, true, false] });
    runtime.pendingPresetDraft = { status: 'editing' };
    await runtime.restoreFullBackup(data);
    assert.equal(runtime.reloads, 0);
    assert.match(runtime.alerts[0], /^restore_done\n/);
    assert.match(runtime.alerts[0], /restore_reload_deferred$/);
    runtime.pendingPresetDraft = null;
    await runtime.restoreFullBackup(data);
    assert.equal(runtime.reloads, 1, 'with nothing pending the restored settings are applied through a reload');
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

// ------------------------------------------------------------------ full backup files are read entity by entity
function backupFile(text, name = 'opentavern_all.json') {
    const file = new Blob([text]);
    file.name = name;
    return file;
}
function watchImportButton(runtime) {
    const button = runtime.dom.importConvBtn;
    const seen = [];
    const set = button.setAttribute.bind(button);
    Object.defineProperty(button, 'textContent', {
        get() { return this._text ?? 'Import'; },
        set(value) { this._text = value; seen.push([value, this.disabled]); },
        configurable: true
    });
    button.setAttribute = set;
    return seen;
}
{
    // Read in 64-byte windows (set above), restored, and the button shows progress meanwhile.
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [false] });
    const seen = watchImportButton(runtime);
    runtime.FileReader = function() { throw new Error('a full backup is not read as one text'); };
    const data = backup();
    data.conversations.push({ id: 'big', title: '大对话 😀', messages: Array.from({ length: 20 }, (_, i) => ({ role: 'user', content: '消息 ' + i })) });
    await runtime.importConversations(backupFile(JSON.stringify(data)));
    assert.match(runtime.alerts[0], /^restore_done/);
    assert.equal(runtime.persistCalls, 1);
    assert.equal(state.conversations.big.messages.length, 20);
    assert.equal(state.conversations.big.title, '大对话 😀');
    assert.ok(seen.length > 3, 'progress shown while reading');
    assert.ok(seen.slice(0, -1).every(([, disabled]) => disabled), 'the button is disabled while reading');
    assert.deepEqual(seen.at(-1), ['Import', false], 'and gets its label back');
    assert.equal(runtime.dom.importConvBtn.disabled, false);
}
{
    // An invalid full backup changes nothing and says the file is invalid.
    const state = localState();
    const before = JSON.parse(JSON.stringify(state));
    const runtime = makeRuntime({ state });
    const text = JSON.stringify(backup());
    await runtime.importConversations(backupFile(text.slice(0, text.length - 5)));
    assert.deepEqual(runtime.alerts, ['import_conv_error']);
    assert.equal(runtime.persistCalls, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), before);
    assert.equal(runtime.dom.importConvBtn.disabled, false);
}
{
    // One scalar over the budget is named; nothing changes.
    const state = localState();
    const runtime = makeRuntime({ state });
    vm.runInContext('FULL_BACKUP_FRAGMENT_MAX_BYTES = 1000;', runtime);
    runtime.t = (key) => key === 'import_backup_entry_too_large' ? 'too_large {entry}' : templateT(key);
    const data = backup();
    data.conversations.push({ id: 'huge', messages: [{ role: 'user', content: 'x'.repeat(3000) }] });
    await runtime.importConversations(backupFile(JSON.stringify(data)));
    assert.deepEqual(runtime.alerts, ['too_large conversations[' + (data.conversations.length - 1) + '].messages[0].content']);
    assert.equal(runtime.persistCalls, 0);
    assert.equal(state.conversations.huge, undefined);
}
{
    // Unsafe keys from the file are removed by the usual snapshot cleanup and never reach a prototype.
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [false] });
    let cleaned = null;
    runtime.sanitizeLoadedSnapshot = (data) => { cleaned = data; delete data.__proto__; };
    const text = JSON.stringify(backup()).replace('{', '{"__proto__":{"polluted":true},');
    await runtime.importConversations(backupFile(text));
    assert.ok(cleaned, 'the read data goes through sanitizeLoadedSnapshot');
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.getPrototypeOf(cleaned), vm.runInContext('Object.getPrototypeOf({})', runtime), 'a plain object of the page');
    assert.match(runtime.alerts[0], /^restore_done/);
}
{
    // A file that is not a full backup keeps the text path.
    const state = localState();
    const runtime = makeRuntime({ state });
    let readAsText = 0;
    runtime.FileReader = class { readAsText(file) { readAsText++; file.text().then((text) => this.onload({ target: { result: text } })); } };
    runtime.shouldRejectOversizedConversationImport = () => Promise.resolve(false);
    runtime.looksLikeSillyTavernJsonl = () => false;
    runtime.sanitizeLoadedSnapshot = () => {};
    await runtime.importConversations(backupFile(JSON.stringify({ type: 'opentavern-export', conversations: [{ id: 'c7', messages: [] }] })));
    assert.equal(readAsText, 1);
    assert.ok(state.conversations.c7);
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
    // Drain promise continuations without depending on a fixed wrapper depth.
    await new Promise(resolve => setImmediate(resolve));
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

// ------------------------------------------------------------------ a queued ordinary save never carries an unconfirmed restore (audit P1)
{
    // Save A is in flight and an ordinary save B is queued when the restore starts. B runs after A
    // and reads the state then; the restore's own save C fails. Storage must never hold the restore.
    const state = localState();
    const saves = deferredSaves();
    const runtime = makeRuntime({ state, confirms: [false], saved: saves.next });
    const a = runtime.persistState(true);
    const b = runtime.persistState(true);
    await settle();
    assert.equal(saves.pending.length, 1, 'A is waiting on storage');
    const restoring = startImport(runtime, JSON.stringify(backup()));
    await settle();
    assert.equal(state.conversations.c2, undefined, 'the restore has not touched the state while earlier saves are queued');
    saves.pending[0](true);
    await settle();
    assert.equal(saves.pending.length, 2, 'B is waiting on storage');
    assert.deepEqual(runtime.savedSnapshot.conversations, ['c1'], 'B was built without the restore');
    saves.pending[1](true);
    await settle();
    assert.deepEqual(runtime.savedSnapshot.conversations, ['c1', 'c2', 'c3'], 'C carries the restore');
    saves.pending[2](false);
    await Promise.all([a, b, restoring]);
    assert.deepEqual(runtime.alerts, ['restore_failed_not_saved']);
    assert.equal(state.conversations.c2, undefined);
    assert.ok(runtime.storedSnapshots.length === 2 &&
        runtime.storedSnapshots.every((stored) => !stored.conversations.includes('c2')),
    'nothing that reached storage contains the failed restore');
    // A save queued while the restore is being saved runs after the undo.
    const state2 = localState();
    const saves2 = deferredSaves();
    const runtime2 = makeRuntime({ state: state2, confirms: [false], saved: saves2.next });
    const restoring2 = startImport(runtime2, JSON.stringify(backup()));
    await settle();
    const later = runtime2.persistState(true);
    saves2.pending[0](false);
    await settle();
    assert.equal(state2.conversations.c2, undefined);
    assert.deepEqual(runtime2.savedSnapshot.conversations, ['c1'], 'the later save was built after the undo');
    saves2.pending[1](true);
    await Promise.all([restoring2, later]);
}
{
    // Audit follow-up P1: the plan is made before the restore waits in the save queue. A card, world book or
    // conversation the user creates meanwhile must survive both the restore and its undo.
    for (const restoreSaves of [true, false]) {
        const state = localState();
        const saves = deferredSaves();
        const runtime = makeRuntime({ state, confirms: [false], saved: saves.next });
        const a = runtime.persistState(true);
        await settle();
        const restoring = startImport(runtime, JSON.stringify(backup()));
        await settle();
        assert.equal(state.characters.bob, undefined, 'the plan counted Bob as new');
        const mineBob = { name: 'Bob', description: 'created meanwhile' };
        const mineBook = { name: 'created meanwhile' };
        const mineConv = { id: 'c2', title: 'created meanwhile', messages: [] };
        state.characters.bob = mineBob;
        state.worldBooks.wb2 = mineBook;
        state.conversations.c2 = mineConv;
        const d = runtime.persistState(true);
        saves.pending[0](true);
        await settle();
        assert.equal(state.characters.bob, mineBob, 'the restore does not overwrite it');
        assert.equal(state.worldBooks.wb2, mineBook);
        assert.equal(state.conversations.c2, mineConv);
        saves.pending[1](restoreSaves);
        await settle();
        saves.pending[2](true);
        await Promise.all([a, d, restoring]);
        assert.equal(state.characters.bob, mineBob, 'and neither does the undo delete it');
        assert.equal(state.worldBooks.wb2, mineBook);
        assert.equal(state.conversations.c2, mineConv);
        assert.deepEqual(runtime.savedSnapshot.characters.includes('bob'), true, 'the save after it still has the card');
        if (restoreSaves) {
            assert.equal(state.conversations.c3.title, 'backup c3');
            assert.match(runtime.alerts[0], /conversations \+1 =2 !2\ncharacters \+1 =2\nworldBooks \+0 =2/,
                'the summary counts what was really added');
        } else {
            assert.deepEqual(runtime.alerts, ['restore_failed_not_saved']);
            assert.equal(state.conversations.c3, undefined);
        }
    }
}
{
    // Audit round 3 P1: an edit made while the restore is saving is on disk before the settings reload.
    for (const editSaves of [true, false]) {
        const state = localState();
        const saves = deferredSaves();
        const data = backup();
        delete data.settings.sillyTavernPresetLibrary;
        const runtime = makeRuntime({ state, confirms: [true, false], saved: saves.next });
        const restoring = runtime.restoreFullBackup(data);
        await settle();
        state.conversations.newlocal = { id: 'newlocal', messages: [] };
        state.conversationOrder.unshift('newlocal');
        runtime.persistState();
        assert.ok(runtime._persistTimeout, 'the ordinary autosave is still debounced');
        saves.pending[0](true);
        await settle();
        assert.equal(runtime.reloads, 0, 'no reload while the edit is not on disk');
        assert.equal(saves.pending.length, 2, 'the waiting autosave is saved at once');
        assert.ok(runtime.savedSnapshot.conversations.includes('newlocal'));
        saves.pending[1](editSaves);
        await restoring;
        if (editSaves) {
            assert.equal(runtime.reloads, 1);
            assert.ok(runtime.storedSnapshots.at(-1).conversations.includes('newlocal'));
            assert.deepEqual(runtime.alerts, []);
            assert.doesNotMatch(runtime.reloadQuestions[0], /restore_reload_deferred/, 'a reload is offered');
        } else {
            assert.equal(runtime.reloads, 0, 'a failed save keeps the page');
            assert.match(runtime.alerts[0], /^restore_done\n[\s\S]*restore_reload_deferred$/);
            assert.deepEqual(runtime.reloadQuestions, [], 'no reload is offered');
            assert.ok(state.conversations.newlocal, 'the edit is still in memory');
        }
    }
}
{
    // Audit round 4 P1: a preset draft started while the ordinary saves are awaited is not thrown
    // away by the reload.
    const state = localState();
    const saves = deferredSaves();
    const data = backup();
    delete data.settings.sillyTavernPresetLibrary;
    const runtime = makeRuntime({ state, confirms: [true, false], saved: saves.next });
    const restoring = runtime.restoreFullBackup(data);
    await settle();
    state.conversations.newlocal = { id: 'newlocal', messages: [] };
    runtime.persistState();
    saves.pending[0](true);
    await settle();
    assert.equal(saves.pending.length, 2, 'the ordinary save is being awaited');
    runtime.pendingPresetDraft = { status: 'editing' };
    saves.pending[1](true);
    await restoring;
    assert.equal(runtime.reloads, 0, 'the draft started meanwhile keeps the page');
    assert.match(runtime.alerts[0], /restore_reload_deferred$/);
}
{
    // The last check runs right before the reload, after the user agreed to it: work started
    // while the question was shown still keeps the page.
    const state = localState();
    const data = backup();
    delete data.settings.sillyTavernPresetLibrary;
    const runtime = makeRuntime({ state, confirms: [true, false] });
    runtime.showGlassConfirm = (message) => {
        if (message === 'restore_settings_confirm' || message === 'restore_api_keys_confirm') return Promise.resolve(runtime.confirm(message));
        runtime.reloadQuestions.push(String(message));
        runtime.pendingPresetDraft = { status: 'editing' };
        return Promise.resolve(true);
    };
    await runtime.restoreFullBackup(data);
    assert.equal(runtime.reloads, 0);
    assert.deepEqual(runtime.alerts, ['restore_reload_deferred']);
}
{
    // Audit round 5: work that is not in the saved state yet keeps the page. Each case is set up
    // while the ordinary save is awaited.
    const cases = {
        'a reply is being generated': (runtime, state) => { state.isGenerating = true; },
        'a streamed reply is not committed': (runtime, state) => { state.conversations.c1.streamingDraft = { content: 'partial reply' }; },
        'the preset prompt editor is open': (runtime) => { runtime.dom = { stPromptEditor: { classList: { contains: () => false } } }; },
        'the character editor is open': (runtime) => { runtime.dom = { charEditorModal: { classList: { contains: () => false } } }; },
        'a message is being edited': (runtime) => { runtime.document.querySelector = (sel) => (sel === '.msg-edit-form' ? {} : null); },
        'a summary is being edited': (runtime) => { runtime.document.querySelector = (sel) => (sel === '.summary-edit-textarea' ? {} : null); },
        'a chat message is typed but not sent': (runtime) => { runtime.dom = { messageInput: { value: 'unsent draft' } }; },
        'an image is attached but not sent': (runtime) => { runtime.pendingComposerImages = [{ id: 'img1' }]; }
    };
    for (const [name, open] of Object.entries(cases)) {
        const state = localState();
        const saves = deferredSaves();
        const data = backup();
        delete data.settings.sillyTavernPresetLibrary;
        const runtime = makeRuntime({ state, confirms: [true, false], saved: saves.next });
        const restoring = runtime.restoreFullBackup(data);
        await settle();
        runtime.persistState();
        saves.pending[0](true);
        await settle();
        open(runtime, state);
        saves.pending[1](true);
        await restoring;
        assert.equal(runtime.reloads, 0, name + ': no reload');
        assert.match(runtime.alerts[0], /restore_reload_deferred$/, name);
    }
    // Closed editors (hidden) do not count.
    const state = localState();
    const data = backup();
    delete data.settings.sillyTavernPresetLibrary;
    const runtime = makeRuntime({ state, confirms: [true, false] });
    runtime.dom = { stPromptEditor: { classList: { contains: (c) => c === 'hidden' } }, charEditorModal: null,
        messageInput: { value: '  \n' } };
    runtime.pendingComposerImages = [];
    runtime.document.querySelector = () => null;
    await runtime.restoreFullBackup(data);
    assert.equal(runtime.reloads, 1, 'closed editors, a blank chat input and no attachments do not keep the page');
}
{
    // The page's dialogs return at once: the reload waits for the user's answer, and checks again then.
    for (const startsWork of [false, true]) {
        const state = localState();
        const data = backup();
        delete data.settings.sillyTavernPresetLibrary;
        const runtime = makeRuntime({ state, confirms: [true, false] });
        let answer;
        runtime.showGlassConfirm = (message) => {
            if (message === 'restore_settings_confirm' || message === 'restore_api_keys_confirm') return Promise.resolve(runtime.confirm(message));
            runtime.reloadQuestions.push(String(message));
            return new Promise((resolve) => { answer = resolve; });
        };
        const restoring = runtime.restoreFullBackup(data);
        await settle();
        assert.match(runtime.reloadQuestions[0], /^restore_done/);
        assert.equal(runtime.reloads, 0, 'no reload while the question is shown');
        if (startsWork) state.isGenerating = true;
        answer(true);
        await restoring;
        assert.equal(runtime.reloads, startsWork ? 0 : 1);
        if (startsWork) assert.deepEqual(runtime.alerts, ['restore_reload_deferred']);
    }
}
{
    // Audit round 6 P1: a settings form filled before a restore must not be copied back over it.
    // Only a saved restore of the settings marks such forms as out of date.
    const stamp = (runtime) => vm.runInContext('_settingsReplacedStamp', runtime);
    const data = () => { const d = backup(); delete d.settings.sillyTavernPresetLibrary; return d; };
    const declined = makeRuntime({ state: localState(), confirms: [false] });
    await declined.restoreFullBackup(data());
    assert.equal(stamp(declined), 0, 'settings not restored');
    const failed = makeRuntime({ state: localState(), confirms: [true, false], saved: false });
    await failed.restoreFullBackup(data());
    assert.equal(stamp(failed), 2, 'applied, then put back: a form filled in between is out of date too');
    const restored = makeRuntime({ state: localState(), confirms: [true, false] });
    restored.dom = { stPromptEditor: { classList: { contains: () => false } } };
    await restored.restoreFullBackup(data());
    assert.equal(restored.reloads, 0, 'kept for the open editor');
    assert.equal(stamp(restored), 1, 'settings restored and saved');

    // Audit round 7 P1: the form is out of date as soon as the restored settings are in memory,
    // not only once their save returns. A settings panel closed while that save is running must
    // not copy its older form back (closeSettings compares the stamp it was filled with).
    for (const restoreSaves of [true, false]) {
        const saves = deferredSaves();
        const pending = makeRuntime({ state: localState(), confirms: [true, false], saved: saves.next });
        const formStamp = stamp(pending);
        const restoring = pending.restoreFullBackup(data());
        await settle();
        assert.equal(saves.pending.length, 1, 'the restore save is running');
        assert.equal(pending.state.settings.uiTheme, 'classic', 'the restored settings are already in memory');
        assert.notEqual(stamp(pending), formStamp, 'a form filled before is already out of date');
        // A settings panel closed now applies the restored theme to the page (see closeSettings).
        const applied = [];
        pending.applyUiTheme = (theme) => applied.push(['theme', theme]);
        pending.applyPerformanceMode = (on) => applied.push(['lowPower', on]);
        pending.updateInputState = () => applied.push(['input']);
        pending.renderTokenBar = () => applied.push(['tokenBar', pending.state.settings.lang]);
        pending.appStore = { notify: (key) => applied.push(['notify', key, pending.state.settings.lang]) };
        pending.applySettingsToPage();
        assert.deepEqual(applied.splice(0), [['theme', 'classic'], ['lowPower', undefined], ['input'],
            ['tokenBar', 'en'], ['notify', 'settings', 'en']]);
        saves.pending[0](restoreSaves);
        await restoring;
        assert.notEqual(stamp(pending), formStamp);
        // Audit round 8 P2: when the save fails, the page follows the settings that were put back.
        // Audit round 9 P2: including the token bar and what follows 'settings' (top bar, preset menu).
        assert.deepEqual(applied, restoreSaves ? [] : [['theme', 'new-dark'], ['lowPower', undefined], ['input'],
            ['tokenBar', 'zh-CN'], ['notify', 'settings', 'zh-CN']]);
    }

    const openSource = source.slice(source.indexOf('    function openSettings() {'), source.indexOf('    function closeSettings() {'));
    assert.match(openSource, /^    function openSettings\(\) \{\s*if \(backupMutationBlocked\(\)\) return false;\s*settingsFormStamp = _settingsReplacedStamp;/);
    const closeStart = source.indexOf('    function closeSettings() {');
    const closeEnd = source.indexOf("    if (dom.sidebarSettingsBtn) dom.sidebarSettingsBtn.addEventListener('click', openSettings);", closeStart);
    assert.ok(closeStart !== -1 && closeEnd > closeStart);
    const closeSource = source.slice(closeStart, closeEnd);
    const guard = closeSource.indexOf('if (settingsFormStamp !== _settingsReplacedStamp)');
    assert.ok(guard !== -1 && guard < closeSource.indexOf('state.settings.apiEndpoint ='),
        'a stale form is checked before any field is copied back');
    const staleBranch = closeSource.slice(guard, closeSource.indexOf('return;', guard));
    assert.doesNotMatch(staleBranch, /state\.settings\.[A-Za-z]+ =|persistState/, 'the stale branch writes nothing back');
    assert.match(staleBranch, /applySettingsToPage\(\)/, 'and applies the settings now in memory to the page');
    assert.doesNotMatch(staleBranch, /renderTokenBar|appStore\.notify/, 'through the same helper the undo uses');
}
{
    // Nothing is added when saving is not armed yet.
    const state = localState();
    const runtime = makeRuntime({ state, confirms: [false] });
    runtime.StorageService._savesArmed = false;
    assert.equal(await runtime.restoreFullBackup(backup()), false);
    assert.equal(state.conversations.c2, undefined);
    assert.equal(runtime.persistCalls, 0);
}

// ------------------------------------------------------------------ SillyTavern chat import reports success only once saved (audit P2)
function jsonlRuntime(options) {
    const runtime = makeRuntime(options);
    runtime.FileReader = FakeFileReader;
    runtime.shouldRejectOversizedConversationImport = () => Promise.resolve(false);
    runtime.looksLikeSillyTavernJsonl = () => true;
    runtime.parseSillyTavernJsonl = () => ({ records: [{}], header: { character_name: 'Jo' } });
    runtime.convertSillyTavernJsonlToConversation = () => ({ id: 'c1', title: 'ST chat', messages: [],
        character: { name: 'Jo' }, group: null });
    runtime.switchView = (view) => { runtime.viewed = view; };
    return runtime;
}
{
    const state = localState();
    const before = JSON.parse(JSON.stringify(state));
    const saves = deferredSaves();
    const runtime = jsonlRuntime({ state, saved: saves.next });
    const importing = runtime.importConversations({ name: 'chat.jsonl', text: 'x' });
    await settle();
    assert.equal(runtime.persistCalls, 1);
    assert.deepEqual(runtime.alerts, [], 'no success while the save is pending');
    assert.equal(runtime.viewed, undefined);
    saves.pending[0](false);
    await importing;
    assert.deepEqual(runtime.alerts, ['restore_failed_not_saved']);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), before, 'the chat, its card and the active chat are all undone');
    assert.equal(runtime.viewed, undefined);
}
{
    const state = localState();
    const runtime = jsonlRuntime({ state });
    await runtime.importConversations({ name: 'chat.jsonl', text: 'x' });
    assert.equal(runtime.alerts.length, 1);
    assert.match(runtime.alerts[0], /ST chat/);
    assert.equal(state.conversations['new-1'].title, 'ST chat', 'a colliding id is replaced');
    assert.equal(state.activeConvId, 'new-1');
    assert.equal(state.characters.jo.name, 'Jo');
    assert.equal(runtime.viewed, 'chat');
}
{
    // The next import waits for the chat's save, then plans against what was kept or undone.
    const state = localState();
    const saves = deferredSaves();
    const runtime = jsonlRuntime({ state, confirms: [false], saved: saves.next });
    const chat = runtime.importConversations({ name: 'chat.jsonl', text: 'x' });
    await settle();
    runtime.looksLikeSillyTavernJsonl = () => false;
    runtime.sanitizeLoadedSnapshot = () => {};
    const restore = runtime.importConversations({ name: 'x.json', text: JSON.stringify(backup()) });
    await settle();
    assert.equal(runtime.persistCalls, 1, 'the restore waits for the chat import');
    saves.pending[0](true);
    await settle();
    assert.equal(runtime.persistCalls, 2);
    saves.pending[1](true);
    await Promise.all([chat, restore]);
}

// ------------------------------------------------------------------ global regex: merged, and its switch follows the answer
{
    const regexBackup = () => backup({ settings: Object.assign(backup().settings, {
        regexScripts: [{ id: 'shared', scriptName: 'backup copy', findRegex: 'a' }, { id: 'new', scriptName: 'new', findRegex: 'b' }],
        regexScriptsEnabled: true, regexScriptsPrompted: true
    }) });
    const localRegex = (state) => {
        state.settings.regexScripts = [{ id: 'shared', scriptName: 'local copy', findRegex: 'a' }];
        state.settings.regexScriptsEnabled = false;
        state.settings.regexScriptsPrompted = false;
        return state;
    };

    // Cancelled: the backup's own switch is not used.
    let state = localRegex(localState());
    let runtime = makeRuntime({ state, confirms: [true, false, false] });
    await runtime.restoreFullBackup(regexBackup());
    assert.deepEqual(runtime.confirmAsked, ['restore_settings_confirm', 'restore_api_keys_confirm', 'restore_global_regex_confirm']);
    assert.deepEqual(state.settings.regexScripts.map((item) => item.scriptName), ['local copy', 'new'], 'local scripts win; new ones are added');
    assert.equal(state.settings.regexScriptsEnabled, false, 'cancelling leaves global regex off even though the backup had it on');
    assert.equal(state.settings.regexScriptsPrompted, true);
    assert.ok(runtime.reloadQuestions.some((text) => text.includes('restore_line_global_regex_off')), 'the summary reports the added scripts');

    // Accepted: turned on.
    state = localRegex(localState());
    runtime = makeRuntime({ state, confirms: [true, false, true] });
    await runtime.restoreFullBackup(regexBackup());
    assert.equal(state.settings.regexScriptsEnabled, true);

    // Nothing new: no question, local list and switch unchanged.
    state = localRegex(localState());
    state.settings.regexScripts.push({ id: 'new', scriptName: 'local new', findRegex: 'b' });
    runtime = makeRuntime({ state, confirms: [true, false] });
    await runtime.restoreFullBackup(regexBackup());
    assert.deepEqual(runtime.confirmAsked, ['restore_settings_confirm', 'restore_api_keys_confirm']);
    assert.equal(state.settings.regexScripts.length, 2);
    assert.equal(state.settings.regexScriptsEnabled, false);
    assert.equal(state.settings.regexScriptsPrompted, false);

    // Already on here: no question, new scripts are added and everything stays on.
    state = localRegex(localState());
    state.settings.regexScriptsEnabled = true;
    state.settings.regexScriptsPrompted = true;
    runtime = makeRuntime({ state, confirms: [true, false] });
    await runtime.restoreFullBackup(regexBackup());
    assert.deepEqual(runtime.confirmAsked, ['restore_settings_confirm', 'restore_api_keys_confirm'], 'nothing to ask when global regex is already on');
    assert.equal(state.settings.regexScripts.length, 2);
    assert.equal(state.settings.regexScriptsEnabled, true, 'restoring never turns off scripts that were running here');
    assert.ok(runtime.reloadQuestions.some((text) => text.includes('restore_line_global_regex_on')));

    // Scripts without an id: the same backup restored twice adds them once and asks once.
    const noIdBackup = () => backup({ settings: Object.assign(backup().settings, { regexScripts: [{ scriptName: 'hand written', findRegex: 'c' }] }) });
    state = localRegex(localState());
    runtime = makeRuntime({ state, confirms: [true, false, false] });
    await runtime.restoreFullBackup(noIdBackup());
    assert.equal(state.settings.regexScripts.length, 2);
    runtime = makeRuntime({ state, confirms: [true, false] });
    await runtime.restoreFullBackup(noIdBackup());
    assert.equal(state.settings.regexScripts.length, 2, 'an id-less script is not added again');
    assert.deepEqual(runtime.confirmAsked, ['restore_settings_confirm', 'restore_api_keys_confirm'], 'and is not asked about again');

    // Settings not restored: global regex untouched.
    state = localRegex(localState());
    runtime = makeRuntime({ state, confirms: [false] });
    await runtime.restoreFullBackup(regexBackup());
    assert.equal(state.settings.regexScripts.length, 1);
}

// ------------------------------------------------------------------ the preset library entry accepts large full backups
const presetFileSource = extractFunction('importPresetLibraryFile');
assert.match(presetFileSource, /shouldRejectOversizedConversationImport\(file\)/, 'full backups over the plain JSON limit reach the preset import');
assert.match(presetFileSource, /isFullBackupImportFile\(file\)[\s\S]*readFullBackupForImport\(file\)[\s\S]*shouldRejectOversizedConversationImport/,
    'and are read entity by entity, before the plain JSON limit applies');
assert.doesNotMatch(presetFileSource, /!file \|\| rejectOversizedImportFile\(file\)/);
assert.match(extractFunction('importPresetLibraryData'), /commitPresetDraft\(\)/);

// Global world book selection is merged only with settings, after books are merged; this
// device's own global books stay enabled, as with global regex.
for (const [restoreSettings, success, includeField] of [[true, true, true], [false, true, true], [true, false, true], [true, true, false]]) {
    const state = localState();
    state.settings.globalWorldBookIds = ['wb1'];
    const data = backup();
    if (includeField) data.settings.globalWorldBookIds = ['wb2', 'wb2', 'missing', '__proto__'];
    const runtime = makeRuntime({ state, confirms: [restoreSettings, false], saved: success });
    await runtime.restoreFullBackup(data);
    assert.deepEqual(Array.from(state.settings.globalWorldBookIds), restoreSettings && success && includeField ? ['wb1', 'wb2'] : ['wb1']);
    if (!success) assert.equal(state.worldBooks.wb2, undefined, 'failed restore also removes the added book');
}
console.log('full-backup-restore: all assertions passed');

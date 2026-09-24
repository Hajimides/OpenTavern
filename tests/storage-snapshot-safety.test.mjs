/**
 * P0 storage safety: placeholder New Chat must not beat real user data,
 * and a healthy IndexedDB snapshot must win over older fallbacks.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const context = { Object, Array, Number, String, WeakSet, JSON, console };
vm.createContext(context);
[
    'isDerivedPersistenceKey',
    'isUnsafePersistenceKey',
    'cloneForPersistence',
    'preparePersistableSnapshot',
    'isPlaceholderConversationTitle',
    'isPlaceholderConversation',
    'countSubstantialSnapshotParts',
    'snapshotHasSubstantialUserData',
    'isDangerouslyEmptySnapshot',
    'isHeavyPersistedDataUrl',
    'stripHeavyPersistedDataUrls',
    'prepareLiteRecoverySnapshot',
    'summarizeStorageInspection',
    'shouldArmStorageSaves',
    'shouldPromoteFallbackToCanonical',
    'shouldRefuseEmptySnapshotWrite',
    'pickBestStorageSnapshot',
    'scrubDisabledSnapshotSecrets'
].forEach(name => vm.runInContext(extractFunction(name), context));

const emptyNewChat = {
    lastSaved: 2000,
    settings: { lang: 'zh-CN', model: 'gpt-4o' },
    conversations: {
        fresh: { id: 'fresh', title: 'New Chat', character: null, messages: [] }
    },
    characters: {},
    worldBooks: {}
};

const olderRealData = {
    lastSaved: 1000,
    settings: { lang: 'zh-CN' },
    conversations: {
        real: {
            id: 'real',
            title: '与 阿罗娜',
            character: { id: 'arona', name: '阿罗娜' },
            messages: [
                { role: 'assistant', content: '你好' },
                { role: 'user', content: '继续' }
            ]
        }
    },
    characters: { arona: { id: 'arona', name: '阿罗娜' } },
    worldBooks: {}
};

const newerRealData = {
    lastSaved: 3000,
    settings: { lang: 'zh-CN' },
    conversations: {
        keep: {
            id: 'keep',
            title: '当前对话',
            character: { id: 'char-1', name: 'Current' },
            messages: [{ role: 'user', content: 'still here' }]
        }
    },
    characters: { 'char-1': { id: 'char-1', name: 'Current' } },
    worldBooks: {}
};

assert.equal(context.isPlaceholderConversation(emptyNewChat.conversations.fresh), true);
assert.equal(context.isPlaceholderConversation({ title: '新对话', messages: [] }), true);
assert.equal(context.isPlaceholderConversation({ title: '新對話', messages: [] }), true);
assert.equal(context.isDangerouslyEmptySnapshot(emptyNewChat), true);
assert.equal(context.snapshotHasSubstantialUserData(emptyNewChat), false);
assert.equal(context.snapshotHasSubstantialUserData(olderRealData), true);
assert.equal(context.isDangerouslyEmptySnapshot(olderRealData), false);

const recovered = context.pickBestStorageSnapshot([
    { backend: 'idb', data: emptyNewChat },
    { backend: 'localStorage-backup', data: olderRealData }
]);
assert.equal(recovered.backend, 'localStorage-backup', 'placeholder New Chat must not hide a richer older snapshot');
assert.equal(recovered.data.conversations.real.messages.length, 2);

const healthyUpdate = context.pickBestStorageSnapshot([
    { backend: 'idb', data: newerRealData },
    { backend: 'localStorage-backup', data: olderRealData }
]);
assert.equal(healthyUpdate.backend, 'idb', 'pushing an update must keep the newest substantial IndexedDB snapshot');
assert.equal(healthyUpdate.data.conversations.keep.messages[0].content, 'still here');

const settingsOnlyVsReal = context.pickBestStorageSnapshot([
    { backend: 'idb', data: { lastSaved: 9999, settings: { lang: 'zh-CN' }, conversations: {}, characters: {}, worldBooks: {} } },
    { backend: 'opfs', data: olderRealData }
]);
assert.equal(settingsOnlyVsReal.backend, 'opfs');

const onlyEmpty = context.pickBestStorageSnapshot([
    { backend: 'idb', data: emptyNewChat }
]);
assert.equal(onlyEmpty.backend, 'idb');

const charOnly = {
    lastSaved: 500,
    conversations: { n: { title: 'New Chat', messages: [] } },
    characters: { c1: { id: 'c1', name: 'Kept' } },
    worldBooks: {}
};
assert.equal(context.snapshotHasSubstantialUserData(charOnly), true, 'character library alone is real user data');

const staleIdbVsNewerOpfs = context.pickBestStorageSnapshot([
    { backend: 'idb', data: olderRealData },
    { backend: 'opfs', data: newerRealData }
]);
assert.equal(staleIdbVsNewerOpfs.backend, 'opfs', 'a newer OPFS fallback must beat an older substantial IndexedDB snapshot');

assert.equal(context.shouldRefuseEmptySnapshotWrite(emptyNewChat, { substantial: false, status: 'empty' }, { loadedHadUserData: true }), true);
assert.equal(context.shouldRefuseEmptySnapshotWrite(emptyNewChat, { substantial: true, status: 'hydrated' }, { loadedHadUserData: false }), true, 'inspect finding substantial data must block empty writes even if load missed them');
assert.equal(context.shouldRefuseEmptySnapshotWrite(emptyNewChat, { substantial: false, status: 'uncertain' }, { loadedHadUserData: false }), true, 'failed backend reads must not be treated as empty');
assert.equal(context.shouldRefuseEmptySnapshotWrite(emptyNewChat, { substantial: false, status: 'empty' }, { loadedHadUserData: false }), false, 'confirmed-empty first run may persist');
assert.equal(context.shouldRefuseEmptySnapshotWrite(olderRealData, { substantial: true, status: 'hydrated' }, { loadedHadUserData: true }), false);
assert.equal(context.shouldRefuseEmptySnapshotWrite(emptyNewChat, null, { loadedHadUserData: false }), true, 'missing inspection must refuse empty writes');
assert.equal(context.shouldRefuseEmptySnapshotWrite(emptyNewChat, { substantial: false, status: 'empty' }, { allowEmpty: true }), false);

const inspectionHydrated = context.summarizeStorageInspection([
    { backend: 'idb', error: true },
    { backend: 'localStorage', data: olderRealData }
]);
assert.equal(inspectionHydrated.status, 'uncertain', 'an IndexedDB read error must stay uncertain even if a fallback has real data');
assert.equal(inspectionHydrated.substantial, true);
assert.equal(inspectionHydrated.canonicalError, true);
assert.equal(context.shouldArmStorageSaves(inspectionHydrated), false);
assert.equal(context.shouldPromoteFallbackToCanonical('localStorage', inspectionHydrated), false);

const idbEmptyLsReal = context.summarizeStorageInspection([
    { backend: 'idb', data: null },
    { backend: 'localStorage', data: olderRealData }
]);
assert.equal(idbEmptyLsReal.status, 'hydrated');
assert.equal(idbEmptyLsReal.canonicalEmpty, true);
assert.equal(context.shouldArmStorageSaves(idbEmptyLsReal), true);
assert.equal(context.shouldPromoteFallbackToCanonical('localStorage', idbEmptyLsReal), true);
assert.equal(context.shouldPromoteFallbackToCanonical('idb', idbEmptyLsReal), false);

const inspectionUncertain = context.summarizeStorageInspection([
    { backend: 'idb', error: true },
    { backend: 'localStorage', data: null }
]);
assert.equal(inspectionUncertain.status, 'uncertain');

const inspectionEmpty = context.summarizeStorageInspection([
    { backend: 'idb', data: null },
    { backend: 'localStorage', data: emptyNewChat }
]);
assert.equal(inspectionEmpty.status, 'empty');
assert.equal(inspectionEmpty.substantial, false);

const liteSource = {
    lastSaved: 1,
    conversations: {
        real: {
            id: 'real',
            title: '与 阿罗娜',
            messages: [{ role: 'user', content: 'keep-me', avatar: 'data:image/png;base64,' + 'A'.repeat(80) }]
        }
    },
    characters: {
        arona: { id: 'arona', name: '阿罗娜', avatar: 'data:image/jpeg;base64,' + 'B'.repeat(120) }
    },
    worldBooks: {}
};
const lite = context.prepareLiteRecoverySnapshot(liteSource);
assert.equal(lite.data.conversations.real.messages[0].content, 'keep-me');
assert.equal(lite.data.conversations.real.messages[0].avatar, '');
assert.equal(lite.data.characters.arona.name, '阿罗娜');
assert.equal(lite.data.characters.arona.avatar, '');
assert.ok(lite.bytes < JSON.stringify(liteSource).length * 2);

const loadStart = source.indexOf('async loadAll(options = {})');
const loadEnd = source.indexOf('_isDangerouslyEmptySnapshot(data)', loadStart);
const loadSource = source.slice(loadStart, loadEnd);
assert.doesNotMatch(loadSource, /Using canonical IndexedDB snapshot \(substantial user data present\)/);
assert.match(loadSource, /_readLocalHistorySnapshots/);
assert.match(loadSource, /_readLiteSnapshot/);
assert.match(loadSource, /pickBestStorageSnapshot/);
assert.match(loadSource, /sanitizeLoadedSnapshot/);
assert.match(loadSource, /_needsRecoveryPersist/);
assert.match(loadSource, /_loadStatus/);
assert.match(loadSource, /shouldPromoteFallbackToCanonical/);
assert.match(loadSource, /shouldArmStorageSaves/);
assert.doesNotMatch(loadSource, /_needsRecoveryPersist = picked\.backend !== 'idb' && this\._loadedHadUserData/);
assert.match(loadSource, /this\._idbAvailable \|\| \(typeof indexedDB !== 'undefined'\)/);

const saveStart = source.indexOf('async _saveAllNow(data');
const saveEnd = source.indexOf('_handleQuotaExceeded(err, dataSnapshot)', saveStart);
const saveSource = source.slice(saveStart, saveEnd);
assert.match(saveSource, /inspectExistingSnapshots/);
assert.match(saveSource, /shouldRefuseEmptySnapshotWrite/);
assert.match(saveSource, /_tryWriteLiteSnapshot/);
const saveAllStart = source.indexOf('async saveAll(data');
assert.match(source.slice(saveAllStart, saveStart), /_savesArmed === false && !options\.force/);
assert.match(source, /saveAll\(dataToSave, \{ force: true \}\)/);
assert.match(source, /showUncertainStorageBanner/);

const lsWriteStart = source.indexOf('_tryWriteLocalSnapshot(data, estimatedBytes)');
const lsWriteEnd = source.indexOf('_tryWriteLiteSnapshot(data)', lsWriteStart);
assert.match(source.slice(lsWriteStart, lsWriteEnd), /_localSnapshotHasSubstantialCopy/);
assert.doesNotMatch(source.slice(lsWriteStart, lsWriteEnd), /removeItem\(STORAGE_KEY\)/);

const persistSource = extractFunction('persistState');
assert.match(persistSource, /preparePersistableSnapshot/);
assert.match(persistSource, /_savesArmed === false/);
assert.doesNotMatch(persistSource, /isDangerouslyEmptySnapshot\(dataToSave\)/, 'disarmed persist must skip every snapshot, not only empty ones');

const initStateStart = source.indexOf('async function initState()');
const initStateEnd = source.indexOf('function persistState(', initStateStart);
const initStateSource = source.slice(initStateStart, initStateEnd);
assert.match(initStateSource, /snapshotHasSubstantialUserData\(state\)/);
assert.match(initStateSource, /_savesArmed = true/);
assert.match(initStateSource, /_loadStatus === 'uncertain'/);
assert.match(initStateSource, /shouldArmStorageSaves/);
assert.doesNotMatch(initStateSource, /if \(!hadUserPersonas && typeof persistState === 'function'\) persistState\(true\);/);

const pageHideStart = source.indexOf('_installPageHideHandler()');
const pageHideEnd = source.indexOf('_installPersistenceRequest()', pageHideStart);
assert.match(source.slice(pageHideStart, pageHideEnd), /this\._savesArmed/);

const secretSnap = {
    lastSaved: 10,
    settings: {
        apiKey: 'sk-live',
        summarizeApiKey: 'sum-live',
        saveApiKey: true,
        ttsApiKey: 'tts-live',
        saveTtsApiKey: true,
        model: 'keep-model'
    },
    conversations: { a: { messages: [{ content: 'hello-secret' }] } }
};
assert.equal(context.scrubDisabledSnapshotSecrets(secretSnap, { saveApiKey: false, saveTtsApiKey: true }), true);
assert.equal(secretSnap.settings.apiKey, '');
assert.equal(secretSnap.settings.summarizeApiKey, '');
assert.equal(secretSnap.settings.saveApiKey, false);
assert.equal(secretSnap.settings.ttsApiKey, 'tts-live');
assert.equal(secretSnap.settings.saveTtsApiKey, true);
assert.equal(secretSnap.settings.model, 'keep-model');
assert.equal(secretSnap.lastSaved, 10);
assert.equal(secretSnap.conversations.a.messages[0].content, 'hello-secret');
assert.equal(context.scrubDisabledSnapshotSecrets(secretSnap, { saveApiKey: true, saveTtsApiKey: true }), false);
assert.equal(context.scrubDisabledSnapshotSecrets(secretSnap, { saveApiKey: false, saveTtsApiKey: false }), true);
assert.equal(secretSnap.settings.ttsApiKey, '');
assert.equal(secretSnap.settings.saveTtsApiKey, false);

const olderFallback = {
    lastSaved: 1000,
    settings: { apiKey: '', saveApiKey: false },
    conversations: {
        real: {
            id: 'real',
            title: '与 阿罗娜',
            character: { id: 'arona', name: '阿罗娜' },
            messages: [{ role: 'user', content: 'old-body' }]
        }
    },
    characters: {},
    worldBooks: {}
};
const newerCanonical = {
    lastSaved: 3000,
    settings: { apiKey: '', saveApiKey: false },
    conversations: {
        real: {
            id: 'real',
            title: '当前对话',
            character: { id: 'arona', name: '阿罗娜' },
            messages: [{ role: 'user', content: 'new-body' }]
        }
    },
    characters: {},
    worldBooks: {}
};
context.scrubDisabledSnapshotSecrets(olderFallback, { saveApiKey: false, saveTtsApiKey: false });
assert.equal(olderFallback.lastSaved, 1000);
const pickedAfterScrub = context.pickBestStorageSnapshot([
    { backend: 'localStorage', data: olderFallback },
    { backend: 'idb', data: newerCanonical }
]);
assert.equal(pickedAfterScrub.backend, 'idb');
assert.equal(pickedAfterScrub.data.conversations.real.messages[0].content, 'new-body');

const saveBody = source.slice(saveStart, saveEnd);
const firstAwait = saveBody.indexOf('await ');
assert.ok(firstAwait > 0, 'save path should await');
assert.match(saveBody.slice(0, firstAwait), /_opfsMirrorEpoch\s*\+=\s*1/);
assert.match(saveBody, /scrubFallbackSecrets/);
assert.match(saveBody, /mirrorEpoch/);
const mirrorSaveStart = source.indexOf('async saveAll(data, options)');
const mirrorSaveEnd = source.indexOf('async _doSaveAll(data)', mirrorSaveStart);
const mirrorSave = source.slice(mirrorSaveStart, mirrorSaveEnd);
assert.match(mirrorSave, /_writeLock/);
assert.match(mirrorSave, /opfsMirrorWriteAllowed/);
assert.match(mirrorSave, /scrubDisabledSnapshotSecrets/);
const fallbackScrubStart = source.indexOf('async scrubFallbackSecrets(safeSettings)');
const fallbackScrubEnd = source.indexOf('_isQuotaError(e)', fallbackScrubStart);
const fallbackScrub = source.slice(fallbackScrubStart, fallbackScrubEnd);
assert.doesNotMatch(fallbackScrub, /OPFSStorage\.saveAll/);
assert.doesNotMatch(fallbackScrub, /_doSaveAll/);
const opfsScrubStart = source.indexOf('async _scrubSnapshotFiles(safeSettings)');
const opfsScrubEnd = source.indexOf('async clear()', opfsScrubStart);
const opfsScrub = source.slice(opfsScrubStart, opfsScrubEnd);
assert.match(opfsScrub, /opfsSecretScrubJobs\(\)/);
assert.match(opfsScrub, /job\.scratch/);
assert.doesNotMatch(opfsScrub, /_doSaveAll/);
assert.doesNotMatch(opfsScrub, /\.saveAll\(/);
const scrubJobs = extractFunction('opfsSecretScrubJobs');
assert.match(scrubJobs, /opentavern-data\.json\.scrub/);
assert.match(scrubJobs, /opentavern-data\.json\.tmp\.scrub/);

console.log('storage-snapshot-safety: all assertions passed');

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

const context = { Object, Array, WeakSet };
vm.createContext(context);
[
    'isDerivedPersistenceKey',
    'isUnsafePersistenceKey',
    'cloneForPersistence',
    'preparePersistableSnapshot',
    'stripDerivedMvuData'
].forEach(name => vm.runInContext(extractFunction(name), context));

const largeState = {
    settings: { lang: 'zh-CN' },
    conversations: {
        big: {
            id: 'big',
            streamingDraft: { generationId: 'active-stream', content: 'partial reply' },
            mvu: { initial: { stat_data: { score: 0 } }, current: { stat_data: { score: 999 } } },
            messages: Array.from({ length: 1000 }, (_, index) => ({
                id: 'm-' + index,
                role: index % 2 ? 'user' : 'assistant',
                content: 'message-' + index,
                mvuSnapshot: { stat_data: { payload: 'x'.repeat(10000), score: index } },
                mvuSwipeSnapshots: [{ stat_data: { payload: 'y'.repeat(10000) } }],
                responseVersions: [{ message: { content: 'v', mvuSnapshot: { stat_data: { payload: 'z'.repeat(10000) } } } }]
            }))
        }
    },
    conversationOrder: ['big'],
    activeConvId: 'big'
};

const prepared = context.preparePersistableSnapshot(largeState);
assert.ok(prepared.bytes < 1_000_000, 'Derived MVU data must not contribute to persisted size');
assert.equal(prepared.data.conversations.big.messages[0].mvuSnapshot, undefined);
assert.equal(prepared.data.conversations.big.messages[0].mvuSwipeSnapshots, undefined);
assert.equal(prepared.data.conversations.big.messages[0].responseVersions[0].message.mvuSnapshot, undefined);
assert.equal(prepared.data.conversations.big.streamingDraft, undefined, 'Streaming drafts belong only in the dedicated draft database');
assert.ok(largeState.conversations.big.messages[0].mvuSnapshot, 'Preparing persistence must not mutate live state');

assert.equal(context.stripDerivedMvuData(largeState), true);
assert.equal(largeState.conversations.big.messages[999].mvuSnapshot, undefined);
assert.equal(context.stripDerivedMvuData(largeState), false, 'Compaction should be idempotent');

const initStart = source.indexOf('async function init()');
const initEnd = source.indexOf('window.debugStorage', initStart);
assert.ok(initStart >= 0 && initEnd > initStart, 'Missing init function');
const initSource = source.slice(initStart, initEnd);
assert.doesNotMatch(initSource, /Object\.values\(state\.conversations[^]*initializeMvuConversation/);
const serviceStart = source.indexOf('var StorageService');
const infoStart = source.indexOf('async getStorageInfo()', serviceStart);
const infoEnd = source.indexOf('async clearAllData()', infoStart);
assert.ok(infoStart >= 0 && infoEnd > infoStart, 'Missing StorageService.getStorageInfo');
assert.doesNotMatch(source.slice(infoStart, infoEnd), /JSON\.stringify/);
assert.doesNotMatch(source.slice(source.indexOf('async _saveAllNow'), source.indexOf('\n    _handleQuotaExceeded(err, dataSnapshot)')), /_readNewestStoredSnapshotNoSync/);
assert.doesNotMatch(source.slice(source.indexOf('async _saveAllNow'), source.indexOf('\n    _handleQuotaExceeded(err, dataSnapshot)')), /OPFSStorage\.clear/);
assert.match(source.slice(source.indexOf('async _saveAllNow'), source.indexOf('\n    _handleQuotaExceeded(err, dataSnapshot)')), /inspectExistingSnapshots/);
assert.match(source.slice(source.indexOf('async _saveAllNow'), source.indexOf('\n    _handleQuotaExceeded(err, dataSnapshot)')), /_tryWriteLiteSnapshot/);
assert.match(source, /if \(picked\.backend !== 'idb'\) \{[\s\S]*?this\._savesArmed = false/);
assert.doesNotMatch(source.slice(source.indexOf('_tryWriteLocalSnapshot(data, estimatedBytes)'), source.indexOf('_tryWriteLiteSnapshot(data)')), /removeItem\(STORAGE_KEY\)/);
assert.match(source, /STORAGE_LITE_KEY/);
assert.match(source, /prepareLiteRecoverySnapshot/);
const reminderSource = extractFunction('showBackupReminderIfNeeded');
assert.doesNotMatch(reminderSource, /backend === 'idb'/, 'IndexedDB users must still see the export reminder');
assert.match(reminderSource, /exportAllConversations/, 'Backup reminder must export the full archive, not open settings');
assert.doesNotMatch(reminderSource, /settingsBtn|sidebarSettingsBtn|topSettingsBtn/, 'Backup reminder must not redirect to settings');

const streamDraftSource = extractFunction('updateStreamingDraftInMemory');
assert.match(streamDraftSource, /conv\.streamingDraft\s*=/, 'Streaming tokens should still update the in-memory recovery draft');
assert.doesNotMatch(streamDraftSource, /persistState|StorageService|setTimeout/, 'Streaming token updates must not persist the full application snapshot');

const defaultSettingsSource = extractFunction('defaultSettings');
assert.match(defaultSettingsSource, /streamIdleTimeoutSec:\s*0/, 'Stream idle timeout must be disabled by default');

const timeoutContext = {
    Number,
    Math,
    state: { settings: { streamIdleTimeoutSec: 45 } },
    defaultSettings: () => ({ streamIdleTimeoutSec: 0 }),
    clampNumber: (value, min, max, fallback) => Math.min(max, Math.max(min, Number.isFinite(Number(value)) ? Number(value) : fallback))
};
vm.createContext(timeoutContext);
vm.runInContext(extractFunction('ensureStreamIdleTimeoutSettings'), timeoutContext);
timeoutContext.ensureStreamIdleTimeoutSettings();
assert.equal(timeoutContext.state.settings.streamIdleTimeoutSec, 0, 'Previously persisted 45s default must migrate to disabled');
assert.equal(timeoutContext.state.settings.streamIdleTimeoutSafeDefaultApplied, true);

timeoutContext.state.settings = { streamIdleTimeoutSec: 120 };
timeoutContext.ensureStreamIdleTimeoutSettings();
assert.equal(timeoutContext.state.settings.streamIdleTimeoutSec, 120, 'Explicit non-default timeout values must be preserved');

const lifecycleSource = extractFunction('createStreamLifecycle');
assert.match(lifecycleSource, /settle\('error', createStreamIdleTimeoutError\(\)\)/, 'Idle timeout must use the error salvage path');
assert.doesNotMatch(lifecycleSource, /settle\('complete', fullContent \|\| '', fullCot \|\| '', null\)/, 'Idle timeout must not masquerade as a normal completion');

console.log('large-storage-snapshot: all assertions passed');

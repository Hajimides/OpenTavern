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
    'cloneForPersistence',
    'preparePersistableSnapshot',
    'stripDerivedMvuData'
].forEach(name => vm.runInContext(extractFunction(name), context));

const largeState = {
    settings: { lang: 'zh-CN' },
    conversations: {
        big: {
            id: 'big',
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
assert.doesNotMatch(source.slice(source.indexOf('async _saveAllNow'), source.indexOf('_handleQuotaExceeded')), /_readNewestStoredSnapshotNoSync/);

console.log('large-storage-snapshot: all assertions passed');

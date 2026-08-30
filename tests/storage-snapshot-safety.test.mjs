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

const context = { Object, Array, Number, String };
vm.createContext(context);
[
    'isPlaceholderConversationTitle',
    'isPlaceholderConversation',
    'countSubstantialSnapshotParts',
    'snapshotHasSubstantialUserData',
    'isDangerouslyEmptySnapshot',
    'pickBestStorageSnapshot'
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

const loadStart = source.indexOf('async loadAll(options = {})');
const loadEnd = source.indexOf('_isDangerouslyEmptySnapshot(data)', loadStart);
const loadSource = source.slice(loadStart, loadEnd);
assert.doesNotMatch(loadSource, /Using canonical IndexedDB snapshot \(substantial user data present\)/);
assert.match(loadSource, /_readLocalHistorySnapshots/);
assert.match(loadSource, /pickBestStorageSnapshot/);
assert.match(loadSource, /sanitizeLoadedSnapshot/);
assert.match(loadSource, /_needsRecoveryPersist/);

console.log('storage-snapshot-safety: all assertions passed');

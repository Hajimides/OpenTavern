import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function functionSource(name) {
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0, `Missing ${name}`);
    const next = source.indexOf('\nfunction ', start + 10);
    return source.slice(start, next < 0 ? undefined : next);
}

const storageMetaContext = vm.createContext({});
vm.runInContext(functionSource('storageMetaMatches'), storageMetaContext);
assert.equal(storageMetaContext.storageMetaMatches(null, null), true);
assert.equal(storageMetaContext.storageMetaMatches(null, { generationId: 'a', revision: 1 }), false);
assert.equal(storageMetaContext.storageMetaMatches({ generationId: 'a', revision: 1 }, { generationId: 'a', revision: 1 }), true);
assert.equal(storageMetaContext.storageMetaMatches({ generationId: 'a', revision: 1 }, { generationId: 'a', revision: 2 }), false);
assert.equal(storageMetaContext.storageMetaMatches({ generationId: 'a', revision: 1 }, { generationId: 'b', revision: 1 }), false);

const localStorage = { getItem: () => { throw new Error('Safari storage read failed'); } };
const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    window: {},
    navigator: { userAgent: 'Safari', storage: {} },
    indexedDB: {},
    localStorage,
    STORAGE_KEY: 'main',
    STORAGE_LITE_KEY: 'lite',
    STORAGE_CLEAR_KEY: 'clear',
    STORAGE_BACKUP_PREFIX: 'backup-',
    IDBStorage: { loadAll: async () => null, _lastReadMeta: null },
    newStorageCommitId: () => 'test-writer',
    snapshotHasSubstantialUserData: () => false,
    pickBestStorageSnapshot: () => null
});
for (const name of ['summarizeStorageInspection', 'shouldArmStorageSaves']) {
    vm.runInContext(functionSource(name), context);
}
const start = source.indexOf('var StorageService = {');
const end = source.indexOf('// ==================== Phase 4: 备份提醒系统', start);
assert.ok(start >= 0 && end > start);
vm.runInContext(source.slice(start, end), context);
const service = context.StorageService;
assert.throws(() => service._readLocalSnapshot(), /Safari storage read failed/);
await service.loadAll({ includeLegacy: false });
assert.equal(service._loadStatus, 'uncertain', 'an unreadable fallback is not a confirmed empty first run');
assert.equal(service._savesArmed, false);

const opfsContext = vm.createContext({ console: { log() {}, warn() {}, error() {} }, navigator: {}, window: {} });
const opfsStart = source.indexOf('const OPFSStorage = {');
const opfsEnd = source.indexOf('// ==================== IndexedDB Snapshot Storage', opfsStart);
assert.ok(opfsStart >= 0 && opfsEnd > opfsStart);
vm.runInContext(source.slice(opfsStart, opfsEnd) + '\nglobalThis.opfs = OPFSStorage;', opfsContext);
const opfs = opfsContext.opfs;
opfs._getRoot = async () => ({});
const primary = { lastSaved: 9000, storageCommit: { generationId: 'same', revision: 1 } };
const newerTemp = { lastSaved: 1000, storageCommit: { generationId: 'same', revision: 2 } };
opfs._readSnapshotFile = async (_root, name) => name.endsWith('.tmp') ? newerTemp : primary;
assert.equal(await opfs.loadAll({ throwOnError: true }), newerTemp,
    'a verified newer temp revision must survive a crash before primary replacement');
opfs._readSnapshotFile = async (_root, name) => {
    const error = new Error(name.endsWith('.tmp') ? 'corrupt temp' : 'missing primary');
    error.name = name.endsWith('.tmp') ? 'SyntaxError' : 'NotFoundError';
    throw error;
};
await assert.rejects(opfs.loadAll({ throwOnError: true }), /corrupt temp/);
console.log('storage-safari-safety: all assertions passed');

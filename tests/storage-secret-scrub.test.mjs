/**
 * Secret scrub timing: a queued OPFS mirror must not restore keys, the
 * primary and temp files are updated separately, and legacy IndexedDB
 * settings can be scrubbed without rewriting chat metadata.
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

const context = { Object, Array, JSON, Promise, console };
vm.createContext(context);
vm.runInContext(`
var STORAGE_KEY = 'opentavern-data-v1';
var STORAGE_LITE_KEY = 'opentavern-data-v1-lite';
var STORAGE_BACKUP_PREFIX = 'opentavern-data-v1-backup-';
`, context);
[
    'scrubDisabledSnapshotSecrets',
    'opfsMirrorWriteAllowed',
    'opfsSecretScrubJobs',
    'applyOpfsSecretScrub',
    'scrubLocalStorageSecrets',
    'scrubLegacySettingsRecord'
].forEach(name => vm.runInContext(extractFunction(name), context));

const safeOff = { saveApiKey: false, saveTtsApiKey: false };
const files = {
    'opentavern-data.json': JSON.stringify({
        settings: { apiKey: 'sk-new', summarizeApiKey: 'sum-new', saveApiKey: true, ttsApiKey: 'tts-new', saveTtsApiKey: true },
        conversations: { a: { messages: [{ content: 'new-chat' }] } },
        lastSaved: 50
    })
};
const queuedEpoch = 1;
const currentEpoch = 2;
const scrubbed = context.applyOpfsSecretScrub(files, safeOff);
assert.equal(scrubbed.ok, true);
assert.equal(scrubbed.commits, 1);
if (context.opfsMirrorWriteAllowed(queuedEpoch, currentEpoch)) {
    files['opentavern-data.json'] = JSON.stringify({
        settings: { apiKey: 'sk-old', saveApiKey: true },
        conversations: { a: { messages: [{ content: 'old-chat' }] } },
        lastSaved: 10
    });
}
const afterMirror = JSON.parse(files['opentavern-data.json']);
assert.equal(context.opfsMirrorWriteAllowed(queuedEpoch, currentEpoch), false);
assert.equal(afterMirror.settings.apiKey, '');
assert.equal(afterMirror.settings.summarizeApiKey, '');
assert.equal(afterMirror.settings.saveApiKey, false);
assert.equal(afterMirror.settings.ttsApiKey, '');
assert.equal(afterMirror.conversations.a.messages[0].content, 'new-chat');
assert.equal(afterMirror.lastSaved, 50);

const primary = {
    settings: { apiKey: 'k1', saveApiKey: true, ttsApiKey: 'tts-1', saveTtsApiKey: true },
    conversations: { a: { messages: [{ content: 'primary-body' }] } },
    lastSaved: 3
};
const temp = {
    settings: { apiKey: 'k2', saveApiKey: true, ttsApiKey: 'tts-2', saveTtsApiKey: true },
    conversations: { a: { messages: [{ content: 'tmp-body' }] } },
    lastSaved: 4
};
const pair = {
    'opentavern-data.json': JSON.stringify(primary),
    'opentavern-data.json.tmp': JSON.stringify(temp)
};
const jobs = context.opfsSecretScrubJobs();
assert.equal(jobs[0].scratch === jobs[1].name, false);
assert.equal(jobs[1].scratch === jobs[0].name, false);
assert.notEqual(jobs[0].scratch, jobs[1].scratch);

const separated = Object.assign({}, pair);
const separatedResult = context.applyOpfsSecretScrub(separated, safeOff);
assert.equal(separatedResult.ok, true);
assert.equal(separatedResult.commits, 2);
const separatedPrimary = JSON.parse(separated['opentavern-data.json']);
const separatedTemp = JSON.parse(separated['opentavern-data.json.tmp']);
assert.equal(separatedPrimary.conversations.a.messages[0].content, 'primary-body');
assert.equal(separatedTemp.conversations.a.messages[0].content, 'tmp-body');
assert.equal(separatedPrimary.settings.apiKey, '');
assert.equal(separatedTemp.settings.apiKey, '');
assert.equal(separatedPrimary.settings.ttsApiKey, '');
assert.equal(separatedTemp.settings.saveTtsApiKey, false);
assert.equal(separatedPrimary.lastSaved, 3);
assert.equal(separatedTemp.lastSaved, 4);
assert.equal(Object.prototype.hasOwnProperty.call(separated, 'opentavern-data.json.scrub'), false);
assert.equal(Object.prototype.hasOwnProperty.call(separated, 'opentavern-data.json.tmp.scrub'), false);

const interrupted = Object.assign({}, pair);
const originalTemp = interrupted['opentavern-data.json.tmp'];
const interruptedResult = context.applyOpfsSecretScrub(interrupted, safeOff, { failAfterCommits: 1 });
assert.equal(interruptedResult.ok, false);
assert.equal(interruptedResult.commits, 1);
const interruptedPrimary = JSON.parse(interrupted['opentavern-data.json']);
assert.equal(interruptedPrimary.conversations.a.messages[0].content, 'primary-body');
assert.equal(interruptedPrimary.settings.apiKey, '');
assert.equal(interrupted['opentavern-data.json.tmp'], originalTemp);
const interruptedTemp = JSON.parse(originalTemp);
assert.equal(interruptedTemp.settings.apiKey, 'k2');
assert.equal(interruptedTemp.conversations.a.messages[0].content, 'tmp-body');

function memoryStorage(initial) {
    const data = Object.assign({}, initial);
    return {
        get length() { return Object.keys(data).length; },
        key(index) { return Object.keys(data)[index] || null; },
        getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
        setItem(key, value) { data[key] = String(value); },
        dump: () => data
    };
}

const backupRaw = JSON.stringify({
    settings: { apiKey: 'sk-backup', saveApiKey: true, summarizeApiKey: 'sum-backup' },
    conversations: { a: { messages: [{ content: 'backup-body' }] } },
    lastSaved: 8
});
const storage = memoryStorage({
    'opentavern-data-v1': JSON.stringify({
        settings: { apiKey: 'sk-main', saveApiKey: true },
        conversations: { a: { messages: [{ content: 'main-body' }] } },
        lastSaved: 9
    }),
    'opentavern-data-v1-backup-latest': backupRaw,
    'opentavern-data-v1-lite': JSON.stringify({
        settings: { apiKey: 'sk-lite', saveApiKey: true, ttsApiKey: 'tts-lite', saveTtsApiKey: true },
        lastSaved: 7
    }),
    'opentavern-ui-theme': 'momotalk'
});
assert.equal(context.scrubLocalStorageSecrets({ saveApiKey: false, saveTtsApiKey: true }, storage), true);
const mainStored = JSON.parse(storage.getItem('opentavern-data-v1'));
const backupStored = JSON.parse(storage.getItem('opentavern-data-v1-backup-latest'));
const liteStored = JSON.parse(storage.getItem('opentavern-data-v1-lite'));
assert.equal(mainStored.settings.apiKey, '');
assert.equal(mainStored.settings.saveApiKey, false);
assert.equal(mainStored.conversations.a.messages[0].content, 'main-body');
assert.equal(mainStored.lastSaved, 9);
assert.equal(backupStored.settings.summarizeApiKey, '');
assert.equal(backupStored.conversations.a.messages[0].content, 'backup-body');
assert.equal(backupStored.lastSaved, 8);
assert.equal(liteStored.settings.apiKey, '');
assert.equal(liteStored.settings.ttsApiKey, 'tts-lite');
assert.equal(liteStored.settings.saveTtsApiKey, true);
assert.equal(storage.getItem('opentavern-ui-theme'), 'momotalk');

function createIndexedDbApi(existing) {
    const databases = {};
    const writes = [];
    if (existing) databases.OpenTavernDB = existing;
    function later(fn) { queueMicrotask(fn); }
    function request(fire) {
        const req = { result: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null };
        later(() => fire(req));
        return req;
    }
    return {
        databases,
        writes,
        open(name) {
            const created = !databases[name];
            if (created) {
                databases[name] = {
                    stores: {},
                    close() {},
                    objectStoreNames: { contains: () => false },
                    transaction() { throw new Error('empty database has no stores'); }
                };
            }
            const db = databases[name];
            return request((req) => {
                req.result = db;
                if (created) {
                    if (req.onupgradeneeded) req.onupgradeneeded({ target: { result: db } });
                    return;
                }
                if (req.onsuccess) req.onsuccess({ target: { result: db } });
            });
        },
        deleteDatabase(name) {
            delete databases[name];
            return request((req) => { if (req.onsuccess) req.onsuccess(); });
        },
        makeExisting(stores) {
            const db = {
                stores,
                close() {},
                objectStoreNames: {
                    contains(storeName) { return Object.prototype.hasOwnProperty.call(stores, storeName); }
                },
                transaction(names, mode) {
                    writes.push({ names: names.slice(), mode: mode });
                    const tx = { oncomplete: null, onerror: null, onabort: null };
                    tx.objectStore = (storeName) => ({
                        get(key) {
                            const getReq = { result: undefined, onsuccess: null, onerror: null };
                            later(() => {
                                getReq.result = stores[storeName][key];
                                if (getReq.onsuccess) getReq.onsuccess();
                            });
                            return getReq;
                        },
                        put(value, key) {
                            stores[storeName][key] = value;
                            later(() => { if (tx.oncomplete) tx.oncomplete(); });
                            return {};
                        }
                    });
                    return tx;
                }
            };
            databases.OpenTavernDB = db;
            return db;
        }
    };
}

const missingApi = createIndexedDbApi(null);
const missingResult = await context.scrubLegacySettingsRecord(safeOff, missingApi);
assert.equal(missingResult.ok, true);
assert.equal(missingResult.skipped, true);
assert.equal(missingApi.databases.OpenTavernDB, undefined);

const legacyStores = {
    settings: { main: { apiKey: 'sk-legacy', summarizeApiKey: 'sum-legacy', saveApiKey: true, ttsApiKey: 'tts-legacy', saveTtsApiKey: true, model: 'legacy-model' } },
    conversations: { c1: { id: 'c1', title: 'legacy chat', messages: [{ content: 'legacy-body' }] } },
    metadata: { main: { lastSaved: 42, conversationOrder: ['c1'] } }
};
const legacyApi = createIndexedDbApi(null);
legacyApi.makeExisting(legacyStores);
const legacyResult = await context.scrubLegacySettingsRecord(safeOff, legacyApi);
assert.equal(legacyResult.ok, true);
assert.equal(legacyResult.changed, true);
assert.equal(legacyStores.settings.main.apiKey, '');
assert.equal(legacyStores.settings.main.summarizeApiKey, '');
assert.equal(legacyStores.settings.main.saveApiKey, false);
assert.equal(legacyStores.settings.main.ttsApiKey, '');
assert.equal(legacyStores.settings.main.saveTtsApiKey, false);
assert.equal(legacyStores.settings.main.model, 'legacy-model');
assert.equal(legacyStores.conversations.c1.messages[0].content, 'legacy-body');
assert.equal(legacyStores.metadata.main.lastSaved, 42);
assert.equal(legacyApi.writes.some(item => item.mode === 'readwrite' && item.names.indexOf('conversations') !== -1), false);
assert.equal(legacyApi.writes.some(item => item.mode === 'readwrite' && item.names.indexOf('metadata') !== -1), false);

const restored = { apiKey: '', summarizeApiKey: '', ttsApiKey: '', saveApiKey: false, saveTtsApiKey: false };
Object.keys(legacyStores.settings.main).forEach((key) => {
    restored[key] = legacyStores.settings.main[key];
});
if (!restored.saveApiKey) {
    restored.apiKey = '';
    restored.summarizeApiKey = '';
}
if (!restored.saveTtsApiKey) restored.ttsApiKey = '';
assert.equal(restored.apiKey, '');
assert.equal(restored.summarizeApiKey, '');
assert.equal(restored.ttsApiKey, '');
assert.equal(restored.model, 'legacy-model');

console.log('storage-secret-scrub: all assertions passed');

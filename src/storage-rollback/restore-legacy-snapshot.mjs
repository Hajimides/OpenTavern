import { connectRecordGenerationStore, RECORD_CHUNK_BYTES } from './record-generation-store.mjs';
import { createJsonRecordTreeReader } from './json-record-tree.mjs';

const MARKER = 'legacy-snapshot-rollback-v1';
const RECORD_TABLES = ['control', 'generations', 'entries', 'payloads', 'chunks', 'readers'];
const STAGING_TABLES = ['generations', 'entries', 'payloads', 'chunks', 'readers'];
const ROLLBACK_READ_CACHE = { lookupEntries: 65536, chunkBytes: 16 * 1024 * 1024 };
const ROLLBACK_PREFETCH = 512;
const OPEN_OBJ = new Uint8Array([0x7b]);
const CLOSE_OBJ = new Uint8Array([0x7d]);
const OPEN_ARR = new Uint8Array([0x5b]);
const CLOSE_ARR = new Uint8Array([0x5d]);
const COMMA = new Uint8Array([0x2c]);
const COLON = new Uint8Array([0x3a]);
const EXPORT_TYPE_FIELD = new TextEncoder().encode('"type":"opentavern-full-export"');

const fail = (code, message) => Object.assign(new Error(message), { code });
const sameHead = (a, b) => !!a && !!b && a.generationId === b.generationId && a.commitId === b.commitId && a.revision === b.revision;
const dictionary = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const check = signal => { if (signal?.aborted) throw new DOMException('Storage rollback cancelled', 'AbortError'); };
const hasIndexedDB = () => typeof indexedDB !== 'undefined' && !!indexedDB && typeof indexedDB.open === 'function';

function randomUuid() {
    const c = globalThis.crypto;
    if (typeof c?.randomUUID === 'function') return c.randomUUID();
    const bytes = new Uint8Array(16);
    if (typeof c?.getRandomValues === 'function') c.getRandomValues(bytes);
    else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function wrapOpenError(error) {
    if (error && typeof error.code === 'string') return error;
    return Object.assign(new Error(error?.message || '无法打开 IndexedDB 数据库。', { cause: error }), {
        code: 'ROLLBACK_IDB_OPEN_FAILED',
        originalName: error?.name || 'Error'
    });
}

function isQuotaExceededError(error) {
    return !!error && (
        error.name === 'QuotaExceededError' ||
        error.code === 'ROLLBACK_QUOTA_EXCEEDED' ||
        error.code === 22 ||
        error.isQuotaError === true
    );
}

function markQuotaError(error) {
    if (!error || typeof error !== 'object') {
        return Object.assign(fail('ROLLBACK_QUOTA_EXCEEDED', '设备存储空间不足，无法写入回迁存档。'), { isQuotaError: true });
    }
    try { error.isQuotaError = true; } catch (_) {}
    if (!error.code) {
        try { error.code = 'ROLLBACK_QUOTA_EXCEEDED'; } catch (_) {}
    }
    return error;
}

// Opens an existing database without changing its schema version and without
// creating a new database if it does not yet exist.
function openExistingDatabase(name) {
    return new Promise((resolve, reject) => {
        let abandoned = false, missing = false, req;
        try {
            req = indexedDB.open(name);
        } catch (error) {
            reject(wrapOpenError(error));
            return;
        }
        req.onupgradeneeded = event => {
            if (abandoned || event.oldVersion === 0) {
                if (event.oldVersion === 0) missing = true;
                try { req.transaction.abort(); } catch (_) {}
                return;
            }
            // Versionless open never upgrades an existing database, but abort
            // defensively if a host unexpectedly fires upgradeneeded.
            abandoned = true;
            try { req.transaction.abort(); } catch (_) {}
        };
        req.onerror = event => {
            if (missing) {
                try { event?.preventDefault?.(); } catch (_) {}
                resolve(null);
                return;
            }
            if (abandoned) return;
            reject(wrapOpenError(req.error));
        };
        req.onblocked = () => {
            abandoned = true;
            reject(fail('ROLLBACK_BLOCKED', '请关闭其他 OpenTavern 页面后重试。'));
        };
        req.onsuccess = () => {
            if (abandoned || missing) {
                try { req.result.close(); } catch (_) {}
                if (missing) resolve(null);
            } else {
                resolve(req.result);
            }
        };
    });
}

function inspect(db) {
    return new Promise((resolve, reject) => {
        const result = {};
        const tx = db.transaction(['control', 'snapshots'], 'readonly');
        tx.oncomplete = () => resolve(result);
        tx.onabort = tx.onerror = () => reject(tx.error || fail('ROLLBACK_READ', '无法读取存档迁移状态。'));
        const control = tx.objectStore('control');
        const head = control.get('active'), marker = control.get(MARKER);
        head.onsuccess = () => { result.head = head.result; };
        marker.onsuccess = () => { result.marker = marker.result; };
        const main = tx.objectStore('snapshots').count('main');
        main.onsuccess = () => { result.hasMain = main.result > 0; };
    });
}

function completed(source) {
    if (!source.marker) return false;
    if (!sameHead(source.head, source.marker.sourceHead) || !source.hasMain) {
        throw fail('ROLLBACK_CONFLICT', '回迁后又检测到新版存档变化，或回迁副本缺失。已停止启动以保护两份数据，请保留应用数据并联系维护者。');
    }
    return true;
}

function countStores(db, names) {
    const existing = names.filter(name => db.objectStoreNames.contains(name));
    if (!existing.length) return Promise.resolve({});
    return new Promise((resolve, reject) => {
        const counts = {};
        const tx = db.transaction(existing, 'readonly');
        tx.oncomplete = () => resolve(counts);
        tx.onabort = tx.onerror = () => reject(tx.error || fail('ROLLBACK_READ', '无法读取存储统计。'));
        for (const name of existing) {
            const req = tx.objectStore(name).count();
            req.onsuccess = () => { counts[name] = req.result; };
        }
    });
}

// Best-effort cleanup of abandoned staging data left behind by an interrupted
// 1.2.8-1.2.10 forward migration (db.version === 3 with no active head and no
// rollback marker). Strictly verifies !active && !marker inside the same
// readwrite transaction and NEVER touches snapshots/main.
async function cleanupAbandonedStaging(db) {
    if (db.version !== 3 || !db.objectStoreNames.contains('control')) return false;
    const staging = STAGING_TABLES.filter(name => db.objectStoreNames.contains(name));
    if (!staging.length) return false;
    const counts = await countStores(db, staging);
    if (!staging.some(name => counts[name] > 0)) return false;
    return new Promise((resolve, reject) => {
        let cleared = false;
        const tx = db.transaction(['control', ...staging], 'readwrite');
        tx.oncomplete = () => resolve(cleared);
        tx.onabort = tx.onerror = () => reject(tx.error || fail('ROLLBACK_WRITE', '清理未完成迁移数据失败。'));
        const control = tx.objectStore('control');
        const activeReq = control.get('active');
        activeReq.onsuccess = () => {
            if (activeReq.result) return;
            const markerReq = control.get(MARKER);
            markerReq.onsuccess = () => {
                if (markerReq.result) return;
                for (const name of staging) tx.objectStore(name).clear();
                control.delete('orphanScan');
                cleared = true;
            };
        };
    });
}

// Cleans stale unowned readers (ownerId == null) and unowned non-published
// stages while verifying control['active'] still equals activeHead.
function clearStaleUnownedState(db, activeHead) {
    return new Promise((resolve, reject) => {
        let cause;
        const tx = db.transaction(['control', 'generations', 'readers'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(cause || tx.error || fail('ROLLBACK_WRITE', '清理残留读取标记失败。'));
        const abort = error => { cause = error; try { tx.abort(); } catch (_) {} };
        const control = tx.objectStore('control');
        const generations = tx.objectStore('generations');
        const readers = tx.objectStore('readers');
        const activeReq = control.get('active');
        activeReq.onsuccess = () => {
            if (!sameHead(activeReq.result, activeHead)) {
                abort(fail('ROLLBACK_CONFLICT', '清理期间存档状态发生变化。'));
                return;
            }
            const readerCursor = readers.openCursor();
            readerCursor.onsuccess = () => {
                const cursor = readerCursor.result;
                if (!cursor) {
                    const genCursor = generations.openCursor();
                    genCursor.onsuccess = () => {
                        const gc = genCursor.result;
                        if (!gc) return;
                        const gen = gc.value;
                        if (gc.key !== activeHead.generationId && !gen?.ownerId &&
                            ['staging', 'ready', 'failed'].includes(gen?.status) && !gen?.dependents) {
                            gc.update({ ...gen, status: 'deleting' });
                        }
                        gc.continue();
                    };
                    return;
                }
                if (!cursor.value?.ownerId) cursor.delete();
                cursor.continue();
            };
        };
    });
}

async function reclaimObsoleteOnDb(db, expectedHead, signal, onProgress) {
    check(signal);
    if (db.version < 3 || !RECORD_TABLES.every(name => db.objectStoreNames.contains(name))) {
        return { reclaimedGenerations: 0, sweptPayloads: 0 };
    }
    const store = connectRecordGenerationStore(db, { readCache: { lookupEntries: 0, chunkBytes: 0 } });
    const currentHead = await store.readHead();
    check(signal);
    if (!currentHead) return { reclaimedGenerations: 0, sweptPayloads: 0 };
    if (expectedHead && !sameHead(currentHead, expectedHead)) {
        throw fail('ROLLBACK_CONFLICT', '清理期间存档状态发生变化。');
    }
    const before = await countStores(db, ['generations', 'payloads']);
    check(signal);
    if (onProgress) await onProgress({ phase: 'reclaim', reclaimedGenerations: 0, sweptPayloads: 0 });
    check(signal);
    try {
        await store.recoverAbandonedOwners({ signal, reclaim: false });
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
    }
    check(signal);
    await clearStaleUnownedState(db, currentHead);
    check(signal);
    const collected = await store.collectObsoleteGenerations({ expectedHead: currentHead, signal });
    check(signal);
    const after = await countStores(db, ['generations', 'payloads']);
    const reclaimedGenerations = Math.max(collected?.collected || 0, Math.max(0, (before.generations || 0) - (after.generations || 0)));
    const sweptPayloads = Math.max(0, (before.payloads || 0) - (after.payloads || 0));
    if (onProgress) await onProgress({ phase: 'reclaim', reclaimedGenerations, sweptPayloads, done: true });
    return { reclaimedGenerations, sweptPayloads };
}

function publish(db, sourceHead, data, bytesRead, signal) {
    return new Promise((resolve, reject) => {
        let cause, status = 'migrated';
        const tx = db.transaction(['control', 'snapshots'], 'readwrite');
        tx.oncomplete = () => resolve({ status, canonical: true });
        tx.onabort = tx.onerror = () => reject(cause || tx.error || fail('ROLLBACK_WRITE', '回迁存档写入失败，原始数据仍保留。'));
        const abort = error => { cause = error; tx.abort(); };
        const control = tx.objectStore('control'), snapshots = tx.objectStore('snapshots');
        const head = control.get('active');
        head.onsuccess = () => {
            if (!sameHead(head.result, sourceHead)) { abort(fail('ROLLBACK_CONFLICT', '转换期间存档发生变化，请关闭其他页面后重试。')); return; }
            const marker = control.get(MARKER);
            marker.onsuccess = () => {
                try {
                    check(signal);
                    // Another rollback tab may have finished and started writing.
                    // Never replace its newer legacy snapshot with our old copy.
                    if (marker.result) {
                        if (!sameHead(marker.result.sourceHead, sourceHead)) throw fail('ROLLBACK_CONFLICT', '回迁状态发生变化。');
                        status = 'current'; return;
                    }
                    const storageMeta = { storageMetaVersion: 1, generationId: randomUuid(),
                        revision: 1, writerId: 'legacy-rollback', commitId: randomUuid() };
                    data.storageCommit = storageMeta;
                    data.lastSaved = Date.now();
                    snapshots.put({ data, storageMeta, lastSaved: data.lastSaved, byteSize: bytesRead }, 'main');
                    control.put({ version: 1, sourceHead, storageMeta, completedAt: data.lastSaved }, MARKER);
                    // Keep active, generations and all record payloads intact.
                    // Atomic publication means interruption cannot leave a marker
                    // without its complete snapshot, or a partial replacement.
                } catch (error) { abort(error); }
            };
        };
    });
}

// Primary startup entry point used by the 1.2.11 legacy application.
export async function restoreLegacySnapshot({ databaseName = 'OpenTavernSnapshotDB', signal, onProgress } = {}) {
    check(signal);
    if (!hasIndexedDB()) return { status: 'legacy', canonical: false, reason: 'indexeddb-unavailable' };
    const db = await openExistingDatabase(databaseName);
    if (!db) return { status: 'legacy', canonical: false };
    db.onversionchange = () => db.close();
    let reader;
    try {
        if (db.version > 3 || !db.objectStoreNames.contains('snapshots')) throw fail('ROLLBACK_SCHEMA', '无法识别此版本的存储格式，已停止启动。');
        if (!db.objectStoreNames.contains('control')) {
            if (db.version === 3) throw fail('ROLLBACK_SCHEMA', '新版存储表不完整，已停止启动。');
            return { status: 'legacy', canonical: false };
        }
        const source = await inspect(db); check(signal);
        if (completed(source)) return { status: 'current', canonical: true };
        // An interrupted forward migration with no published head still uses
        // its untouched legacy snapshot. Best-effort clear abandoned staging.
        if (!source.head) {
            if (db.version === 3 && !source.marker) {
                try { await cleanupAbandonedStaging(db); } catch (_) { /* best-effort */ }
            }
            return { status: 'legacy', canonical: false };
        }
        if (!RECORD_TABLES.every(name => db.objectStoreNames.contains(name))) {
            throw fail('ROLLBACK_SCHEMA', '新版存储表不完整，已停止启动。');
        }
        if (onProgress) await onProgress({ phase: 'read', bytesRead: 0 });
        check(signal);
        const store = connectRecordGenerationStore(db, { readCache: ROLLBACK_READ_CACHE });
        reader = await store.openReadonlyGeneration(source.head, { prefetch: ROLLBACK_PREFETCH });
        let bytesRead = 0, deadline = performance.now() + 12;
        const tree = createJsonRecordTreeReader({ ...reader,
            async *readRecord(key, options) {
                for await (const chunk of reader.readRecord(key, { ...options, signal })) {
                    check(signal); bytesRead += chunk.byteLength;
                    if (performance.now() >= deadline) {
                        if (onProgress) await onProgress({ phase: 'read', bytesRead });
                        await new Promise(resolve => setTimeout(resolve, 0)); deadline = performance.now() + 12;
                    }
                    yield chunk;
                }
            }
        });
        const root = await tree.root();
        if (root.kind !== 'object') throw fail('ROLLBACK_INVALID', '存档根节点无效。');
        // Restoring the 1.2.7 engine necessarily materializes its whole snapshot.
        // Do not impose the record reader's default 8 MiB projection limit.
        const data = await tree.materialize(root, { maxBytes: Number.MAX_SAFE_INTEGER });
        if (!dictionary(data) || !dictionary(data.conversations)) {
            throw fail('ROLLBACK_INVALID', '存档缺少有效的会话数据。');
        }
        for (const section of ['settings', 'characters', 'worldBooks']) {
            if (data[section] === undefined || data[section] === null) {
                data[section] = {};
            } else if (!dictionary(data[section])) {
                throw fail('ROLLBACK_INVALID', '存档缺少完整的会话、设置、角色卡或世界书数据。');
            }
        }
        for (const conversation of Object.values(data.conversations)) {
            if (dictionary(conversation) && conversation.messages !== undefined && conversation.messages !== null && !Array.isArray(conversation.messages)) {
                throw fail('ROLLBACK_INVALID', '存档会话格式无效。');
            }
        }
        check(signal);
        if (onProgress) await onProgress({ phase: 'publish', bytesRead });
        check(signal);
        let result;
        try {
            result = await publish(db, source.head, data, bytesRead, signal);
        } catch (error) {
            if (!isQuotaExceededError(error)) throw error;
            if (reader) { try { await reader.close(); } catch (_) {} reader = null; }
            try {
                await reclaimObsoleteOnDb(db, source.head, signal, onProgress);
            } catch (reclaimError) {
                if (reclaimError?.name === 'AbortError') throw reclaimError;
            }
            check(signal);
            try {
                result = await publish(db, source.head, data, bytesRead, signal);
            } catch (retryError) {
                if (isQuotaExceededError(retryError)) throw markQuotaError(retryError);
                throw retryError;
            }
        }
        return { ...result, conversations: Object.keys(data.conversations).length, bytesRead };
    } finally {
        try { if (reader) await reader.close(); } catch (_) { /* source data retained */ }
        db.close();
    }
}

export async function inspectRetainedRecordStorage({ databaseName = 'OpenTavernSnapshotDB' } = {}) {
    const empty = available => ({
        available,
        hasRetainedRecords: false,
        hasActiveHead: false,
        hasMarker: false,
        hasLegacyMain: false,
        generationCount: 0,
        chunkCount: 0
    });
    if (!hasIndexedDB()) return empty(false);
    let db;
    try {
        db = await openExistingDatabase(databaseName);
    } catch (_) {
        return empty(false);
    }
    if (!db) return empty(true);
    db.onversionchange = () => db.close();
    try {
        const queryStores = ['snapshots', ...RECORD_TABLES].filter(name => db.objectStoreNames.contains(name));
        if (!queryStores.length) return empty(true);
        const result = await new Promise((resolve, reject) => {
            const state = {
                hasActiveHead: false,
                hasMarker: false,
                hasLegacyMain: false,
                generationCount: 0,
                chunkCount: 0,
                entryCount: 0,
                payloadCount: 0,
                readerCount: 0
            };
            const tx = db.transaction(queryStores, 'readonly');
            tx.oncomplete = () => resolve(state);
            tx.onabort = tx.onerror = () => reject(tx.error || fail('ROLLBACK_READ', '无法检查旧版保留存档状态。'));
            if (db.objectStoreNames.contains('snapshots')) {
                const mainReq = tx.objectStore('snapshots').count('main');
                mainReq.onsuccess = () => { state.hasLegacyMain = mainReq.result > 0; };
            }
            if (db.version >= 3) {
                if (db.objectStoreNames.contains('control')) {
                    const control = tx.objectStore('control');
                    const activeReq = control.getKey('active');
                    activeReq.onsuccess = () => { state.hasActiveHead = activeReq.result !== undefined; };
                    const markerReq = control.getKey(MARKER);
                    markerReq.onsuccess = () => { state.hasMarker = markerReq.result !== undefined; };
                }
                if (db.objectStoreNames.contains('generations')) {
                    const req = tx.objectStore('generations').count();
                    req.onsuccess = () => { state.generationCount = req.result; };
                }
                if (db.objectStoreNames.contains('chunks')) {
                    const req = tx.objectStore('chunks').count();
                    req.onsuccess = () => { state.chunkCount = req.result; };
                }
                if (db.objectStoreNames.contains('entries')) {
                    const req = tx.objectStore('entries').count();
                    req.onsuccess = () => { state.entryCount = req.result; };
                }
                if (db.objectStoreNames.contains('payloads')) {
                    const req = tx.objectStore('payloads').count();
                    req.onsuccess = () => { state.payloadCount = req.result; };
                }
                if (db.objectStoreNames.contains('readers')) {
                    const req = tx.objectStore('readers').count();
                    req.onsuccess = () => { state.readerCount = req.result; };
                }
            }
        });
        const hasRetainedRecords = db.version >= 3 && (
            result.hasActiveHead ||
            result.generationCount > 0 ||
            result.chunkCount > 0 ||
            result.entryCount > 0 ||
            result.payloadCount > 0 ||
            result.readerCount > 0
        );
        return {
            available: true,
            hasRetainedRecords,
            hasActiveHead: result.hasActiveHead,
            hasMarker: result.hasMarker,
            hasLegacyMain: result.hasLegacyMain,
            generationCount: result.generationCount,
            chunkCount: result.chunkCount
        };
    } finally {
        db.close();
    }
}

export async function reclaimObsoleteRecordGenerations({ databaseName = 'OpenTavernSnapshotDB', signal, onProgress } = {}) {
    check(signal);
    if (!hasIndexedDB()) return { reclaimedGenerations: 0, sweptPayloads: 0 };
    const db = await openExistingDatabase(databaseName);
    if (!db) return { reclaimedGenerations: 0, sweptPayloads: 0 };
    db.onversionchange = () => db.close();
    try {
        return await reclaimObsoleteOnDb(db, null, signal, onProgress);
    } finally {
        db.close();
    }
}

export async function clearRetainedRecordStores({ databaseName = 'OpenTavernSnapshotDB', allowWithoutMain = false } = {}) {
    if (!hasIndexedDB()) return { cleared: false };
    const db = await openExistingDatabase(databaseName);
    if (!db) return { cleared: false };
    db.onversionchange = () => db.close();
    try {
        if (db.version < 3) return { cleared: false };
        const existingRecordTables = RECORD_TABLES.filter(name => db.objectStoreNames.contains(name));
        if (!existingRecordTables.length) return { cleared: false };
        const hasSnapshots = db.objectStoreNames.contains('snapshots');
        if (!allowWithoutMain && !hasSnapshots) {
            throw fail('ROLLBACK_NO_LEGACY_MAIN', '未找到旧版主存档，已取消清理以保护数据。');
        }
        const txStores = hasSnapshots ? ['snapshots', ...existingRecordTables] : existingRecordTables;
        const stagingToClear = STAGING_TABLES.filter(name => db.objectStoreNames.contains(name));
        const hasControl = db.objectStoreNames.contains('control');
        await new Promise((resolve, reject) => {
            let cause;
            const tx = db.transaction(txStores, 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => reject(cause || tx.error || fail('ROLLBACK_WRITE', '清理保留的新版存储表失败。'));
            const abort = error => { cause = error; try { tx.abort(); } catch (_) {} };
            const doClear = () => {
                for (const name of stagingToClear) tx.objectStore(name).clear();
                if (hasControl) {
                    const control = tx.objectStore('control');
                    control.delete('active');
                    control.delete('orphanScan');
                    control.delete(MARKER);
                }
            };
            if (allowWithoutMain) {
                doClear();
                return;
            }
            const mainReq = tx.objectStore('snapshots').count('main');
            mainReq.onsuccess = () => {
                if (mainReq.result < 1) {
                    abort(fail('ROLLBACK_NO_LEGACY_MAIN', '未找到旧版主存档，已取消清理以保护数据。'));
                    return;
                }
                doClear();
            };
        });
        return { cleared: true };
    } finally {
        db.close();
    }
}

export async function exportActiveRecordBackup({ databaseName = 'OpenTavernSnapshotDB', measureOnly = false, chunkBytes = RECORD_CHUNK_BYTES, writeChunk, signal, onProgress } = {}) {
    check(signal);
    if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) {
        throw new RangeError('Invalid export chunk size');
    }
    if (!measureOnly && typeof writeChunk !== 'function') {
        throw new TypeError('writeChunk callback required when measureOnly is false');
    }
    if (!hasIndexedDB()) throw fail('ROLLBACK_IDB_OPEN_FAILED', '当前环境不支持 IndexedDB。');
    const db = await openExistingDatabase(databaseName);
    if (!db) throw fail('ROLLBACK_NO_ACTIVE_HEAD', '未找到可导出的新版存档数据。');
    db.onversionchange = () => db.close();
    let reader;
    try {
        if (db.version < 3 || !RECORD_TABLES.every(name => db.objectStoreNames.contains(name))) {
            throw fail('ROLLBACK_NO_ACTIVE_HEAD', '未找到可导出的新版存档数据。');
        }
        const store = connectRecordGenerationStore(db, { readCache: ROLLBACK_READ_CACHE });
        const sourceHead = await store.readHead();
        check(signal);
        if (!sourceHead) throw fail('ROLLBACK_NO_ACTIVE_HEAD', '未找到可导出的新版存档数据。');
        reader = await store.openReadonlyGeneration(sourceHead, { prefetch: ROLLBACK_PREFETCH });
        const tree = createJsonRecordTreeReader(reader);
        const root = await tree.root();
        check(signal);
        const encoder = new TextEncoder();
        const keyCache = new Map();
        const encodeKey = key => {
            if (key.length > 64) return encoder.encode(JSON.stringify(key));
            let bytes = keyCache.get(key);
            if (!bytes) {
                bytes = encoder.encode(JSON.stringify(key));
                if (keyCache.size >= 256) keyCache.delete(keyCache.keys().next().value);
                keyCache.set(key, bytes);
            }
            return bytes;
        };
        const phase = measureOnly ? 'measure' : 'export';
        let totalBytes = 0, writtenOffset = 0, used = 0;
        let buffer = measureOnly ? null : new Uint8Array(chunkBytes);
        let deadline = performance.now() + 12;

        async function maybeYield() {
            check(signal);
            if (performance.now() >= deadline) {
                if (onProgress) await onProgress({ phase, bytes: totalBytes, bytesProcessed: totalBytes, measureOnly });
                await new Promise(resolve => setTimeout(resolve, 0));
                check(signal);
                deadline = performance.now() + 12;
            }
        }

        async function emitBytes(bytes) {
            if (!bytes.byteLength) return;
            totalBytes += bytes.byteLength;
            if (!Number.isSafeInteger(totalBytes)) throw fail('ROLLBACK_SIZE', '导出存档大小超出安全整数范围。');
            if (measureOnly) {
                await maybeYield();
                return;
            }
            for (let offset = 0; offset < bytes.byteLength;) {
                check(signal);
                const take = Math.min(chunkBytes - used, bytes.byteLength - offset);
                buffer.set(bytes.subarray(offset, offset + take), used);
                used += take;
                offset += take;
                if (used === chunkBytes) {
                    const out = buffer;
                    buffer = new Uint8Array(chunkBytes);
                    used = 0;
                    await writeChunk(out, writtenOffset);
                    writtenOffset += out.byteLength;
                    check(signal);
                }
                await maybeYield();
            }
        }

        async function walk(ref, depth) {
            check(signal);
            if (depth > 256) throw fail('RECORD_READ_DEPTH', '存档嵌套深度超出限制。');
            if (ref.kind === 'scalar') {
                let sawAny = false;
                for await (const chunk of tree.scalarChunks(ref, { signal })) {
                    check(signal);
                    sawAny = true;
                    await emitBytes(chunk);
                }
                if (!sawAny) throw fail('RECORD_CORRUPT', '标量记录为空。');
                return;
            }
            if (ref.kind === 'array') {
                await emitBytes(OPEN_ARR);
                let first = true;
                for await (const entry of tree.members(ref)) {
                    check(signal);
                    if (!first) await emitBytes(COMMA);
                    first = false;
                    await walk(entry.child, depth + 1);
                }
                await emitBytes(CLOSE_ARR);
                return;
            }
            if (ref.kind === 'object') {
                await emitBytes(OPEN_OBJ);
                let first = true;
                if (depth === 0) {
                    await emitBytes(EXPORT_TYPE_FIELD);
                    first = false;
                }
                for await (const entry of tree.properties(ref)) {
                    check(signal);
                    if (depth === 0 && entry.key === 'type') continue;
                    if (!first) await emitBytes(COMMA);
                    first = false;
                    await emitBytes(encodeKey(entry.key));
                    await emitBytes(COLON);
                    await walk(entry.child, depth + 1);
                }
                await emitBytes(CLOSE_OBJ);
                return;
            }
            throw fail('RECORD_CORRUPT', '未知存档节点类型。');
        }

        await walk(root, 0);
        if (!measureOnly && used > 0) {
            const out = buffer.slice(0, used);
            used = 0;
            await writeChunk(out, writtenOffset);
            writtenOffset += out.byteLength;
            check(signal);
        }
        if (onProgress) await onProgress({ phase, bytes: totalBytes, bytesProcessed: totalBytes, measureOnly, done: true });
        return { totalBytes, generationId: sourceHead.generationId };
    } finally {
        try { if (reader) await reader.close(); } catch (_) {}
        db.close();
    }
}

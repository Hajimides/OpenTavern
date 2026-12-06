import { connectRecordGenerationStore } from './record-generation-store.mjs';
import { createJsonRecordTreeReader } from './json-record-tree.mjs';

const MARKER = 'legacy-snapshot-rollback-v1';
const fail = (code, message) => Object.assign(new Error(message), { code });
const sameHead = (a, b) => !!a && !!b && a.generationId === b.generationId && a.commitId === b.commitId && a.revision === b.revision;
const dictionary = value => value && typeof value === 'object' && !Array.isArray(value);
const check = signal => { if (signal?.aborted) throw new DOMException('Storage rollback cancelled', 'AbortError'); };

function openDatabase(name) {
    return new Promise((resolve, reject) => {
        let abandoned = false;
        // Never downgrade the schema: a v3 database must remain readable.
        const req = indexedDB.open(name);
        req.onupgradeneeded = () => {
            if (abandoned) { req.transaction.abort(); return; }
            req.result.createObjectStore('snapshots');
        };
        req.onerror = () => reject(req.error);
        req.onblocked = () => { abandoned = true; reject(fail('ROLLBACK_BLOCKED', '请关闭其他 OpenTavern 页面后重试。')); };
        req.onsuccess = () => { if (abandoned) req.result.close(); else resolve(req.result); };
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
                    const storageMeta = { storageMetaVersion: 1, generationId: crypto.randomUUID(),
                        revision: 1, writerId: 'legacy-rollback', commitId: crypto.randomUUID() };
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

// This is the only entry point used by the 1.2.7 application. The copied reader
// dependencies are never used for ordinary rendering, saving, or MVU execution.
export async function restoreLegacySnapshot({ databaseName = 'OpenTavernSnapshotDB', signal, onProgress } = {}) {
    check(signal);
    const db = await openDatabase(databaseName);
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
        // its untouched legacy snapshot. Staged generations are not current.
        if (!source.head) return { status: 'legacy', canonical: false };
        const store = connectRecordGenerationStore(db);
        reader = await store.openReader(source.head);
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
        if (!dictionary(data.conversations) || !dictionary(data.settings) ||
            !dictionary(data.characters) || !dictionary(data.worldBooks)) throw fail('ROLLBACK_INVALID', '存档缺少完整的会话、设置、角色卡或世界书数据。');
        for (const conversation of Object.values(data.conversations)) {
            if (!dictionary(conversation) || !Array.isArray(conversation.messages)) throw fail('ROLLBACK_INVALID', '存档会话格式无效。');
        }
        check(signal);
        if (onProgress) await onProgress({ phase: 'publish', bytesRead });
        check(signal);
        const result = await publish(db, source.head, data, bytesRead, signal);
        return { ...result, conversations: Object.keys(data.conversations).length, bytesRead };
    } finally {
        // A cleanup failure after successful publication must not undo the
        // success indication; the durable marker makes a restart idempotent.
        try { if (reader) await reader.close(); } catch (_) { /* source data retained */ }
        db.close();
    }
}

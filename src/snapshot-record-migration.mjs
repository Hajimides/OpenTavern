import { createRecordGenerationTables, connectRecordGenerationStore } from './record-generation-store.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
import { stageJsonRecordTree, createJsonRecordTreeReader } from './json-record-tree.mjs';

export const SNAPSHOT_RECORD_SCHEMA_VERSION = 3;
// The same keys json-record-tree.mjs omits, so the staged tree is sanitized.
const omitted = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
const error = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Snapshot migration cancelled', 'AbortError'); };

// Explicit same-database migration entry point. Importing this module does not
// touch storage. The page must close its schema-2 connection before calling it.
export async function openSnapshotRecordStore({ databaseName, owner, readCache } = {}) {
    if (typeof databaseName !== 'string' || !databaseName) throw new TypeError('Explicit snapshot database name required');
    const db = await new Promise((resolve, reject) => {
        let abandoned = false;
        const req = indexedDB.open(databaseName, SNAPSHOT_RECORD_SCHEMA_VERSION);
        req.onupgradeneeded = () => {
            if (abandoned) { req.transaction.abort(); return; }
            const database = req.result;
            if (!database.objectStoreNames.contains('snapshots')) database.createObjectStore('snapshots');
            createRecordGenerationTables(database);
        };
        req.onblocked = () => { abandoned = true; reject(error('RECORD_BLOCKED', 'Close other snapshot connections before migration')); };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => { if (abandoned) req.result.close(); else resolve(req.result); };
    });
    db.onversionchange = () => db.close();
    let store;
    try { store = connectRecordGenerationStore(db, { owner, readCache }); }
    catch (failure) { db.close(); throw failure; }
    // One readonly transaction selects either a record head or the old snapshot.
    // Once head exists, main is not even requested, regardless of its contents.
    function migrationSource() {
        return new Promise((resolve, reject) => {
            let result;
            const tx = db.transaction(['control', 'snapshots'], 'readonly');
            tx.oncomplete = () => resolve(result);
            tx.onabort = tx.onerror = () => reject(tx.error || error('RECORD_TX', 'Legacy snapshot read failed'));
            const head = tx.objectStore('control').get('active');
            head.onsuccess = () => {
                if (head.result) {
                    result = { head: head.result };
                    const present = tx.objectStore('snapshots').count('main');
                    present.onsuccess = () => { result.legacyPresent = present.result > 0; }; return;
                }
                const main = tx.objectStore('snapshots').get('main');
                main.onsuccess = () => { result = { legacy: main.result }; };
            };
        });
    }
    let migrating = false;
    // `snapshot` replaces main as the source: a newer copy the host chose from
    // another legacy source is published as the first head, never after it.
    async function migrateLegacySnapshot({ signal, writerId = '', onProgress, snapshot: chosen } = {}) {
        if (migrating) throw error('RECORD_STATE', 'Snapshot migration is already running');
        check(signal); migrating = true;
        let prepared, reader;
        try {
            const source = await (owner ? owner.run(migrationSource) : migrationSource()); check(signal);
            if (source.head) return { status: 'current', head: source.head, legacyRetained: source.legacyPresent };
            const importing = chosen !== undefined;
            if (!importing && source.legacy === undefined) return { status: 'empty', head: null, legacyRetained: false };
            const legacy = importing ? chosen : source.legacy;
            const data = importing ? chosen : legacy?.data || legacy;
            if (!data || typeof data !== 'object' || Array.isArray(data) || !data.conversations ||
                typeof data.conversations !== 'object' || Array.isArray(data.conversations)) throw error('RECORD_LEGACY_INVALID', 'Legacy snapshot requires a conversation dictionary');
            // This is the unavoidable one-time structured clone of legacy main.
            // The shallow root copy shares its text; streaming never serializes
            // another whole snapshot string. All legacy business fields remain.
            const snapshot = { ...data };
            if (!importing && legacy.storageMeta) snapshot.storageCommit = legacy.storageMeta;
            if (onProgress) await onProgress({ phase: 'read-legacy' });
            check(signal);
            prepared = await stageJsonRecordTree(store, createFullBackupByteStream(snapshot, {
                signal, replacer: (key, value) => omitted.has(key) ? undefined : value
            }), { expectedHead: null, writerId, signal, sanitized: true,
                onProgress: onProgress && (written => onProgress({ phase: 'write', ...written })) });
            // Validate the sealed root through the same reader used after restart.
            // Parsing and seal already checked every record's bytes/counts; do not
            // reconstruct the snapshot for this structural check.
            reader = await prepared.stage.openReader();
            const tree = createJsonRecordTreeReader(reader), root = await tree.root();
            if (root.kind !== 'object' || (await tree.get(root, 'conversations'))?.kind !== 'object') {
                throw error('RECORD_LEGACY_INVALID', 'Migrated snapshot structure is invalid');
            }
            await reader.close(); reader = null;
            if (onProgress) await onProgress({ phase: 'ready', records: prepared.records, bytes: prepared.bytes });
            check(signal);
            const head = await prepared.stage.publish();
            // No fallible callback after publication: callers must never receive
            // a failure that implies the already committed snapshot was rolled back.
            return { status: importing ? 'imported' : 'migrated', head, legacyRetained: importing ? source.legacy !== undefined : true,
                records: prepared.records, bytes: prepared.bytes };
        } catch (failure) {
            if (reader) { try { await reader.close(); } catch (cleanupError) { failure.readerCleanupError = cleanupError; } }
            if (prepared) { try { await prepared.stage.discard(); } catch (cleanupError) { failure.cleanupError = cleanupError; } }
            throw failure;
        } finally { migrating = false; }
    }
    // Opt-in after migration/application verification. Check the selected stored
    // version again without loading old main or any whole scalar into memory.
    // This verifies readable record lengths and root shape, not a checksum of
    // every field's original meaning. It is not an automatic startup action.
    async function retireLegacySnapshot({ expectedHead, signal } = {}) {
        if (!expectedHead?.generationId || !expectedHead.commitId || !Number.isSafeInteger(expectedHead.revision)) {
            throw new TypeError('Explicit verified head required');
        }
        const expected = { ...expectedHead }; check(signal);
        const accessLegacy = remove => {
            const work = () => new Promise((resolve, reject) => {
                let present = false, cause;
                const tx = db.transaction(['control', 'generations', 'snapshots'], remove ? 'readwrite' : 'readonly');
                tx.oncomplete = () => resolve(present);
                tx.onabort = tx.onerror = () => reject(cause || tx.error || error('RECORD_TX', 'Legacy snapshot access failed'));
                const head = tx.objectStore('control').get('active');
                head.onsuccess = () => {
                    const current = head.result;
                    if (!current || current.generationId !== expected.generationId || current.commitId !== expected.commitId || current.revision !== expected.revision) {
                        cause = error('STORAGE_CONFLICT', 'Storage revision changed before legacy removal'); tx.abort(); return;
                    }
                    const gen = tx.objectStore('generations').get(expected.generationId);
                    gen.onsuccess = () => {
                        if (gen.result?.status !== 'published') { cause = error('RECORD_STATE', 'Current generation unavailable'); tx.abort(); return; }
                        const count = tx.objectStore('snapshots').count('main');
                        count.onsuccess = () => {
                            try {
                                check(signal); present = count.result > 0;
                                if (remove && present) tx.objectStore('snapshots').delete('main');
                            } catch (failure) { cause = failure; tx.abort(); }
                        };
                    };
                };
            });
            return owner ? owner.run(work) : work();
        };
        // An already retired main costs only metadata reads, even on a huge DB.
        if (!await accessLegacy(false)) return { removed: false, verifiedRecords: 0, verifiedBytes: 0 };
        const reader = await store.openReader(expected);
        let records = 0, bytes = 0, verificationError;
        try {
            const tree = createJsonRecordTreeReader(reader), root = await tree.root();
            if (root.kind !== 'object' || (await tree.get(root, 'conversations'))?.kind !== 'object') {
                throw error('RECORD_LEGACY_INVALID', 'Current snapshot structure is invalid');
            }
            for await (const key of reader.keys()) {
                check(signal); records++;
                for await (const chunk of reader.readRecord(key, { signal })) {
                    bytes += chunk.byteLength;
                    if (!Number.isSafeInteger(bytes)) throw error('RECORD_SIZE', 'Verified size exceeds safe integer range');
                }
            }
        } catch (failure) { verificationError = failure; throw failure; }
        finally {
            try { await reader.close(); }
            catch (cleanupError) { if (verificationError) verificationError.readerCleanupError = cleanupError; else throw cleanupError; }
        }
        check(signal);
        return { removed: await accessLegacy(true), verifiedRecords: records, verifiedBytes: bytes };
    }

    return Object.freeze({ ...store, migrateLegacySnapshot, retireLegacySnapshot, schemaVersion: db.version });
}

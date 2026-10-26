import { recordOwnerLockName } from './record-generation-store.mjs';
import { openSnapshotRecordStore } from './snapshot-record-migration.mjs';

// Own a unique, never-reused lifetime lock before recording any durable pins or
// staging. Unsupported browsers still work, but leave records unowned and never
// automatically reclaim them as abandoned.
export async function openOwnedRecordStore({ databaseName, openStore = openSnapshotRecordStore, readCache } = {}) {
    if (typeof databaseName !== 'string' || !databaseName) throw new TypeError('Explicit database name required');
    const locks = globalThis.navigator?.locks, supported = !!locks?.request;
    const ownerId = supported ? crypto.randomUUID() : null, inFlight = new Set();
    let live = true, closing, releaseLock, lockTask;
    const unavailable = () => Object.assign(new Error('Record store owner has closed'), { code: 'RECORD_CLOSED' });
    if (supported) {
        let granted, failed;
        const ready = new Promise((resolve, reject) => { granted = resolve; failed = reject; });
        const held = new Promise(resolve => { releaseLock = resolve; });
        lockTask = locks.request(recordOwnerLockName(databaseName, ownerId), { mode: 'exclusive' }, async () => {
            granted(); await held;
        });
        lockTask.catch(error => { live = false; failed(error); });
        await ready;
    }
    const owner = Object.freeze({ id: ownerId, run(work) {
        if (!live) return Promise.reject(unavailable());
        let operation;
        try { operation = Promise.resolve(work()); } catch (error) { return Promise.reject(error); }
        inFlight.add(operation);
        operation.then(() => inFlight.delete(operation), () => inFlight.delete(operation));
        return operation;
    } });
    let store;
    try { store = await openStore({ databaseName, owner, readCache }); }
    catch (error) { live = false; releaseLock?.(); if (lockTask) await lockTask; throw error; }
    return Object.freeze({ ...store, ownerId, ownerRecoverySupported: supported,
        close() {
            if (closing) return closing;
            live = false;
            closing = (async () => {
                // Transactions accepted before close finish before another page
                // can prove owner death. Later generator continuations fail.
                await Promise.allSettled(Array.from(inFlight));
                store.close(); releaseLock?.(); if (lockTask) await lockTask;
            })();
            return closing;
        }
    });
}

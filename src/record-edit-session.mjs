import { captureRecordSnapshotEdits, stageRecordSnapshotPatch } from './record-snapshot-patch.mjs';
import { openRecordSnapshot } from './record-snapshot-reader.mjs';
import { acquireRecordBackupSource } from './record-backup-source.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Session wait cancelled', 'AbortError'); };
const sameHead = (left, right) => !!left && !!right && left.generationId === right.generationId
    && left.revision === right.revision && left.commitId === right.commitId;
function waitFor(promise, signal) {
    check(signal);
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
        const abort = () => reject(new DOMException('Session wait cancelled', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
        Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
        if (signal.aborted) abort();
    });
}

// Only explicit operations enter this queue. Partial read projections are never
// persisted as complete entities. A UI keeps the returned revision token with
// its loaded/optimistic view; stale views cannot silently edit shifted indexes.
export async function openRecordEditSession(store, { head: expectedHead, writerId = '' } = {}) {
    if (typeof writerId !== 'string') throw new TypeError('Expected writer identity');
    let head = await store.readHead();
    if (!head) throw fail('RECORD_MISSING', 'Initialize a snapshot before opening an edit session');
    if (expectedHead !== undefined && !sameHead(head, expectedHead)) throw fail('STORAGE_CONFLICT', 'Storage revision changed');
    const probe = await openRecordSnapshot(store, { head }); await probe.close();
    head = Object.freeze({ ...head });
    const tokens = new WeakMap(), pending = [], retired = new Set();
    let revision = 0, committed = 0, pendingOperations = 0, pump = null, closed = false, reloading = false;
    let lastError = null, cleanupError = null;
    const token = number => { const result = Object.freeze({ revision: number }); tokens.set(result, number); return result; };
    const ensureOpen = () => { if (closed) throw fail('RECORD_CLOSED', 'Edit session is closed'); };
    const ensureWritable = () => { ensureOpen(); if (reloading) throw fail('RECORD_BUSY', 'Session reload is in progress'); };
    // Edits enqueued with preserveViews (the state sync of fields no planner
    // reads positions from) keep earlier tokens valid; any other edit makes
    // every older token stale.
    let viewFloor = 0;
    function validateToken(expectedRevision) {
        const number = expectedRevision ? tokens.get(expectedRevision) : undefined;
        if (number === undefined || number < viewFloor || number > revision) throw fail('RECORD_STALE_VIEW', 'Refresh the edited view before applying changes');
    }
    function status() {
        return Object.freeze({ head, revision: token(revision), committedRevision: committed, pendingBatches: pending.length,
            pendingOperations, saving: !!pump, closed, lastError, cleanupError, pendingReleases: retired.size });
    }
    function enqueue(operations, { expectedRevision, inherit = true, preserveViews = false } = {}) {
        ensureWritable(); validateToken(expectedRevision);
        if (typeof inherit !== 'boolean' || typeof preserveViews !== 'boolean') throw new TypeError('Expected inheritance policy');
        const captured = captureRecordSnapshotEdits(operations);
        if (captured.length) {
            if (!Number.isSafeInteger(revision + 1) || !Number.isSafeInteger(pendingOperations + captured.length)) throw fail('RECORD_SIZE', 'Too many pending edits');
            pending.push({ revision: ++revision, operations: captured, inherit, preserveViews }); pendingOperations += captured.length;
            if (!preserveViews) viewFloor = revision;
        }
        return token(revision);
    }
    async function saveBatch() {
        // This finite batch excludes edits arriving while disk IO is in flight.
        // Later flush callers wait for their own watermark, then start a new batch.
        const batch = pending.slice(), edits = batch.flatMap(item => item.operations);
        let snapshot, staged, published = false;
        try {
            snapshot = await openRecordSnapshot(store, { head });
            staged = await stageRecordSnapshotPatch(store, snapshot, edits, { writerId, inherit: batch.every(item => item.inherit) });
            const next = await staged.stage.publish(); published = true;
            // Acknowledge the commit before fallible cleanup. A released-reader
            // failure must never put already-applied splices back in the queue.
            head = Object.freeze({ ...next }); committed = batch.at(-1).revision;
            pending.splice(0, batch.length); pendingOperations -= edits.length; lastError = null;
        } catch (error) {
            lastError = error;
            if (staged && !published) try { await staged.stage.discard(); } catch (cleanup) { error.cleanupError = cleanup; }
            throw error;
        } finally {
            if (snapshot) try { await snapshot.close(); } catch (error) { cleanupError = error; retired.add(snapshot); }
        }
    }
    async function flush({ signal } = {}) {
        ensureWritable(); check(signal); const target = revision;
        while (committed < target) {
            ensureWritable(); check(signal);
            if (!pump) {
                pump = saveBatch().finally(() => { pump = null; });
                // Cancelling every waiter does not cancel an accepted save or
                // leave an unhandled rejection if that save subsequently fails.
                pump.catch(() => {});
            }
            await waitFor(pump, signal);
        }
        check(signal); return Object.freeze({ head, revision: token(committed) });
    }
    async function acquireRead({ signal } = {}) {
        const saved = await flush({ signal });
        const snapshot = await openRecordSnapshot(store, { head: saved.head, signal });
        try { check(signal); return Object.freeze({ snapshot, revision: saved.revision, release: () => snapshot.close() }); }
        catch (error) { await snapshot.close(); throw error; }
    }
    async function acquireBackup(options = {}) {
        const saved = await flush({ signal: options.signal });
        const source = await acquireRecordBackupSource(store, { ...options, head: saved.head });
        try { check(options.signal); return source; }
        catch (error) { await source.release(); throw error; }
    }
    function discardPending({ expectedRevision } = {}) {
        ensureWritable(); validateToken(expectedRevision);
        if (pump) throw fail('RECORD_BUSY', 'Finish the current save before discarding edits');
        pending.length = 0; pendingOperations = 0; committed = ++revision; viewFloor = revision; lastError = null;
        return token(revision);
    }
    // Takes back the newest batch, identified by the token its enqueue
    // returned, after its save failed and its caller restored its own state.
    // Earlier batches stay queued; a batch that is saved, or that later edits
    // follow, is not withdrawn (false).
    function withdraw(expectedRevision) {
        ensureWritable();
        const number = expectedRevision ? tokens.get(expectedRevision) : undefined;
        if (number === undefined) throw new TypeError('Expected enqueue token');
        if (pump) throw fail('RECORD_BUSY', 'Finish the current save before withdrawing edits');
        const last = pending.at(-1);
        if (!last || last.revision !== number || number !== revision) return false;
        pendingOperations -= last.operations.length; last.operations = [];
        // The emptied batch keeps its place so earlier batches still commit up to its revision.
        if (pending.every(item => !item.operations.length)) { pending.length = 0; committed = revision; }
        if (!last.preserveViews) viewFloor = revision;
        return true;
    }
    async function reload({ expectedRevision, discardPending: discard = false } = {}) {
        ensureWritable(); validateToken(expectedRevision);
        if (typeof discard !== 'boolean') throw new TypeError('Expected explicit discard policy');
        if (pump || pending.length && !discard) throw fail('RECORD_BUSY', 'Resolve pending edits before reloading');
        reloading = true;
        let snapshot;
        try {
            const next = await store.readHead();
            if (!next) throw fail('RECORD_MISSING', 'Published snapshot is unavailable');
            snapshot = await openRecordSnapshot(store, { head: next }); await snapshot.close(); snapshot = null;
            head = Object.freeze({ ...next }); pending.length = 0; pendingOperations = 0; committed = ++revision; viewFloor = revision; lastError = null;
            return token(revision);
        } catch (error) {
            if (snapshot) { retired.add(snapshot); cleanupError = error; }
            throw error;
        } finally { reloading = false; }
    }
    async function retryCleanup() {
        ensureOpen();
        for (const snapshot of Array.from(retired)) {
            try { await snapshot.close(); retired.delete(snapshot); }
            catch (error) { cleanupError = error; }
        }
        if (!retired.size) cleanupError = null;
        return retired.size === 0;
    }
    function close() {
        if (closed) return;
        if (pump || pending.length || reloading || retired.size) throw fail('RECORD_BUSY', 'Save or discard pending edits and release owned readers before closing');
        closed = true;
    }
    return Object.freeze({ status, enqueue, flush, acquireRead, acquireBackup, discardPending, withdraw, reload, retryCleanup, close });
}

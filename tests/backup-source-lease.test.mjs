import assert from 'node:assert/strict';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
import { acquireRevisionCheckedBackupSource } from '../src/backup-source-lease.mjs';
import { createNativeBackupTask } from '../src/native-backup-task.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function runtime() {
    const coordinator = createBackupReadCoordinator();
    const state = { content: 'original' };
    const meta = { generationId: 'generation-a', revision: 4, commitId: 'commit-a' };
    const run = { coordinator, state, current: meta, expected: meta, memory: 1, conflicts: 0, prepared: 0, reads: 0 };
    run.options = { coordinator, flushPending: async () => {},
        prepare: async () => { run.prepared++; }, readRevision: async () => { run.reads++; return run.current; },
        getExpectedRevision: () => run.expected,
        sameRevision: (a, b) => JSON.stringify(a) === JSON.stringify(b),
        getMemoryRevision: () => run.memory, buildView: () => state, onConflict: () => { run.conflicts++; } };
    return run;
}
{
    const run = runtime();
    const flush = deferred();
    run.options.flushPending = () => run.coordinator.write(() => flush.promise);
    const acquiring = acquireRevisionCheckedBackupSource(run.options);
    await tick(); assert.equal(run.prepared, 0);
    flush.resolve();
    const source = await acquiring;
    const pending = run.coordinator.write(() => { run.state.content = 'later'; });
    assert.equal(source.data.content, 'original');
    assert.equal(await source.validate(), true);
    assert.equal(run.reads, 2, 'publication re-reads storage, independent of notifications');
    source.release(); source.release(); await pending;
    assert.equal(await source.validate(), false);
    assert.equal(run.state.content, 'later');
}
for (const timing of ['before', 'during']) {
    const run = runtime();
    if (timing === 'before') run.current = { ...run.current, revision: 5 };
    const acquiring = acquireRevisionCheckedBackupSource(run.options);
    if (timing === 'before') await assert.rejects(acquiring, { exportCode: 'EXPORT_SOURCE_CHANGED' });
    else {
        const source = await acquiring;
        run.current = { ...run.current, generationId: 'cleared-generation', revision: 1 };
        await assert.rejects(source.validate(), { exportCode: 'EXPORT_SOURCE_CHANGED' });
        source.release();
    }
    assert.equal(run.conflicts, 1);
    assert.equal(run.coordinator.getState().phase, 'idle');
}
for (const where of ['revision', 'prepare', 'view']) {
    const run = runtime();
    run.options[{ revision: 'readRevision', prepare: 'prepare', view: 'buildView' }[where]] = () => { throw new Error(where); };
    await assert.rejects(acquireRevisionCheckedBackupSource(run.options), new RegExp(where));
    assert.equal(run.coordinator.getState().phase, 'idle', 'failed acquisition releases protection');
}
{
    const run = runtime(); const flush = deferred(); const abort = new AbortController();
    run.options.flushPending = () => flush.promise;
    const pending = acquireRevisionCheckedBackupSource({ ...run.options, signal: abort.signal });
    abort.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(run.prepared, 0);
    flush.resolve(); await tick();
    assert.equal(run.prepared, 0, 'cancelled flush must not start acquisition when it eventually completes');
}
// Exercise publication with the real native task: a cross-page commit without
// BroadcastChannel notification cancels the temp file and never calls finish.
{
    const run = runtime(); let finishes = 0; let cancels = 0;
    const native = {
        beginStreamExport: async () => ({ success: true, exportId: 'stream' }),
        appendExportChunk: async (_, base64, offset) => {
            run.current = { ...run.current, revision: 5 };
            return { success: true, writtenBytes: offset + Buffer.from(base64, 'base64').length };
        },
        cancelExport: async () => { cancels++; return { success: true }; },
        finishStreamExport: async () => { finishes++; return { success: true }; }
    };
    const task = createNativeBackupTask({ native,
        acquireSource: signal => acquireRevisionCheckedBackupSource({ ...run.options, signal }),
        rememberPending: async () => {}, forgetPending: async () => {}, waitForSave: async () => ({ success: true }) });
    await assert.rejects(task.run('backup.json', { chunkBytes: 1024 }), { exportCode: 'EXPORT_SOURCE_CHANGED' });
    assert.equal(finishes, 0); assert.equal(cancels, 1);
    assert.equal(run.coordinator.getState().phase, 'idle');
}
console.log('backup source lease: persistence, revision races, failures, cancellation and publish prevention passed');

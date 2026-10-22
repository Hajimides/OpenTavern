import assert from 'node:assert/strict';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

{
    const access = createBackupReadCoordinator();
    const acquiring = access.acquireRead();
    let mutated = false;
    const writing = access.write(() => { mutated = true; return 42; });
    assert.equal(mutated, false, 'reader must be protected before its promise resumes');
    const lease = await acquiring;
    assert.equal(lease.validate(), true);
    assert.equal(access.getState().deferredWrites, 1);
    await assert.rejects(access.acquireRead(), { exportCode: 'EXPORT_SAVE_BUSY' });
    lease.release(); lease.release();
    assert.equal(await writing, 42);
    assert.equal(mutated, true);
    assert.equal(lease.validate(), false);
    assert.deepEqual(access.getState(), { phase: 'idle', activeWrites: 0, deferredWrites: 0 });
}
{
    const access = createBackupReadCoordinator();
    const trigger = deferred();
    const log = [];
    const importing = access.write(async () => {
        log.push('import-start');
        await trigger.promise;
        // Existing work needs to admit its nested persistence even with a waiting reader.
        await access.write(async () => { log.push('persist'); await tick(); log.push('commit'); });
        log.push('import-finish');
    });
    let granted = false;
    const acquiring = access.acquireRead().then(lease => { granted = true; return lease; });
    await tick();
    assert.equal(granted, false);
    assert.equal(access.getState().phase, 'waiting');
    trigger.resolve();
    await importing;
    const lease = await acquiring;
    assert.deepEqual(log, ['import-start', 'persist', 'commit', 'import-finish']);
    lease.release();
}
{
    const access = createBackupReadCoordinator();
    const trigger = deferred();
    const controller = new AbortController();
    const writing = access.write(() => trigger.promise);
    const acquiring = access.acquireRead({ signal: controller.signal });
    await assert.rejects(access.acquireRead(), { exportCode: 'EXPORT_SAVE_BUSY' });
    controller.abort();
    await assert.rejects(acquiring, { name: 'AbortError' });
    assert.equal(access.getState().activeWrites, 1, 'cancelling export must not cancel user work');
    trigger.resolve('saved');
    assert.equal(await writing, 'saved');
    const next = await access.acquireRead(); next.release();
    await assert.rejects(access.acquireRead({ signal: controller.signal }), { name: 'AbortError' });
}
{
    const access = createBackupReadCoordinator();
    const controller = new AbortController();
    const lease = await access.acquireRead({ signal: controller.signal });
    let ran = false;
    const writing = access.write(() => { ran = true; });
    controller.abort();
    assert.equal(ran, false, 'abort does not release an active reader before its finally cleanup');
    assert.equal(lease.validate(), true);
    lease.release(); await writing;
}
{
    const access = createBackupReadCoordinator({ onStateChange() { throw Error('detached UI'); } });
    assert.throws(() => access.write(() => { throw Error('sync'); }), /sync/);
    assert.throws(() => access.write(() => ({ get then() { throw Error('getter'); } })), /getter/);
    await assert.rejects(access.write(async () => { throw Error('async'); }), /async/);
    const lease = await access.acquireRead();
    const failing = access.write(() => { throw Error('deferred'); });
    const succeeding = access.write(() => 'next');
    lease.release();
    await assert.rejects(failing, /deferred/);
    assert.equal(await succeeding, 'next');
    assert.equal(access.getState().activeWrites, 0);
}
{
    const access = createBackupReadCoordinator();
    const first = await access.acquireRead();
    let nextReader;
    const log = [];
    const one = access.write(() => { log.push(1); nextReader = access.acquireRead(); });
    const two = access.write(() => log.push(2));
    first.release();
    await Promise.all([one, two]);
    const second = await nextReader;
    assert.deepEqual(log, [1, 2], 'the next reader cannot interrupt draining deferred writes');
    first.release();
    assert.equal(second.validate(), true, 'stale release must not unlock a newer lease');
    second.release();
}
console.log('backup read coordinator: nesting, admission, cancellation, deferred writes and failure release passed');

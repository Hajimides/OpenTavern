function sourceFailure(code) {
    const error = new Error(code);
    error.exportCode = code;
    return error;
}
function checkSourceAbort(signal) {
    if (signal && signal.aborted) throw Object.assign(new Error('Backup cancelled'), { name: 'AbortError' });
}
function waitForSourceFlush(promise, signal) {
    if (!signal) return Promise.resolve(promise);
    return new Promise((resolve, reject) => {
        function abort() { reject(Object.assign(new Error('Backup cancelled'), { name: 'AbortError' })); }
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

/**
 * Acquires the live source only after pending persistence and existing writers.
 * Preparation is the coordinator's sole protected writer; it must not enqueue
 * persistence or await coordinator.write(). Revision readers must fail closed
 * when storage cannot be checked; null denotes a confirmed empty archive only.
 */
export async function acquireRevisionCheckedBackupSource({ coordinator, flushPending, prepare,
    readRevision, getExpectedRevision, sameRevision, getMemoryRevision, buildView,
    onConflict = () => {}, signal }) {
    for (const fn of [flushPending, prepare, readRevision, getExpectedRevision, sameRevision, getMemoryRevision, buildView]) {
        if (typeof fn !== 'function') throw new TypeError('Missing backup source dependency');
    }
    checkSourceAbort(signal);
    await waitForSourceFlush(flushPending(), signal);
    checkSourceAbort(signal);
    let baseline;
    let memoryRevision;
    function conflict() {
        try { onConflict(); } catch (_) {}
        throw sourceFailure('EXPORT_SOURCE_CHANGED');
    }
    const lease = await coordinator.acquireRead({ signal, prepare: async () => {
        const expectedValue = getExpectedRevision();
        const expected = expectedValue == null ? expectedValue : Object.assign({}, expectedValue);
        baseline = await readRevision();
        checkSourceAbort(signal);
        if (!sameRevision(expected, baseline) || !sameRevision(getExpectedRevision(), baseline)) conflict();
        // Metadata is tiny and must not stay aliased to a mutable cache.
        if (baseline != null) baseline = Object.assign({}, baseline);
        memoryRevision = getMemoryRevision();
        await prepare(signal);
        checkSourceAbort(signal);
    } });
    try {
        checkSourceAbort(signal);
        const data = buildView();
        return {
            data,
            async validate() {
                checkSourceAbort(signal);
                if (!lease.validate() || memoryRevision !== getMemoryRevision()) return false;
                const current = await readRevision();
                checkSourceAbort(signal);
                if (!lease.validate() || memoryRevision !== getMemoryRevision()) return false;
                if (!sameRevision(baseline, current) || !sameRevision(getExpectedRevision(), current)) conflict();
                return true;
            },
            release: () => lease.release()
        };
    } catch (error) {
        lease.release();
        throw error;
    }
}

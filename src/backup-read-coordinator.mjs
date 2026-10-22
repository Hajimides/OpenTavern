/**
 * Coordinates admitted writes with one exclusive backup reader. This is not a
 * state proxy: every mutation and async result application must use write().
 * Do not enable live-state export until the application writer audit is complete.
 */
export function createBackupReadCoordinator({ onStateChange = () => {} } = {}) {
    let activeWrites = 0;
    let reader = null;
    let waiting = null;
    let deferred = [];
    let draining = false;

    function getState() {
        return { phase: reader ? reader.phase : waiting ? 'waiting' : 'idle',
            activeWrites, deferredWrites: deferred.length };
    }
    function notify() {
        try { onStateChange(getState()); } catch (_) { /* UI cannot own the lock. */ }
    }
    function cancelled() {
        const error = new Error('Backup cancelled while waiting for writers');
        error.name = 'AbortError';
        return error;
    }
    function grantWhenIdle() {
        if (!waiting || activeWrites || reader || draining) return;
        const request = waiting;
        waiting = null;
        request.detach();
        const token = { phase: request.prepare ? 'preparing' : 'reading' };
        reader = token; // Protect the source before resolving the acquisition promise.
        const lease = {
            validate: () => reader === token,
            release() {
                if (reader !== token) return;
                reader = null;
                const tasks = deferred;
                deferred = [];
                // Admit the entire deferred batch before granting another reader.
                // Their existing application queues still determine commit order.
                draining = true;
                try {
                    for (const task of tasks) {
                        if (task.cancelled) continue;
                        task.detach();
                        try { task.resolve(startWrite(task.operation)); }
                        catch (error) { task.reject(error); }
                    }
                } finally {
                    draining = false;
                    grantWhenIdle();
                    notify();
                }
            }
        };
        if (!request.prepare) request.resolve(lease);
        else {
            // Preparation owns the protected source. It may yield, but must not
            // await write(): new writes queue until the eventual lease is released.
            Promise.resolve().then(() => {
                if (request.signal && request.signal.aborted) throw cancelled();
                return request.prepare(request.signal);
            }).then(() => {
                if (request.signal && request.signal.aborted) throw cancelled();
                token.phase = 'reading';
                request.resolve(lease);
                notify();
            }).catch(error => {
                lease.release();
                request.reject(error);
            });
        }
        notify();
    }
    function finishWrite() {
        activeWrites--;
        grantWhenIdle();
        notify();
    }
    function startWrite(operation) {
        activeWrites++;
        notify();
        let result;
        try {
            result = operation();
            if (result != null && typeof result.then === 'function') {
                return Promise.resolve(result).finally(finishWrite);
            }
        } catch (error) {
            finishWrite();
            throw error;
        }
        finishWrite();
        return result;
    }
    function write(operation, { signal } = {}) {
        if (typeof operation !== 'function') throw new TypeError('A write operation is required');
        const abortReason = () => signal.reason || Object.assign(new Error('Queued write cancelled'), { name: 'AbortError' });
        if (signal && signal.aborted) return Promise.reject(abortReason());
        if (reader) {
            const promise = new Promise((resolve, reject) => {
                const task = { operation, resolve, reject, cancelled: false,
                    detach: () => signal && signal.removeEventListener('abort', abort) };
                function abort() {
                    task.cancelled = true;
                    task.detach();
                    deferred = deferred.filter(item => item !== task);
                    reject(abortReason());
                    notify();
                }
                deferred.push(task);
                if (signal) signal.addEventListener('abort', abort, { once: true });
            });
            notify();
            return promise;
        }
        // While waiting, existing async operations must still be able to call
        // nested writes (e.g. import -> persistence). Blocking those deadlocks.
        // The read window begins atomically only when all admitted writes settle.
        return startWrite(operation);
    }
    function acquireRead({ signal, prepare } = {}) {
        if (prepare != null && typeof prepare !== 'function') return Promise.reject(new TypeError('Invalid backup preparation'));
        if (signal && signal.aborted) return Promise.reject(cancelled());
        if (reader || waiting) {
            const error = new Error('A backup reader is already pending or active');
            error.exportCode = 'EXPORT_SAVE_BUSY';
            return Promise.reject(error);
        }
        return new Promise((resolve, reject) => {
            const request = { resolve, reject, prepare, signal, detach: () => signal && signal.removeEventListener('abort', abort) };
            function abort() {
                if (waiting !== request) return;
                waiting = null;
                request.detach();
                reject(cancelled());
                notify();
            }
            waiting = request;
            if (signal) signal.addEventListener('abort', abort, { once: true });
            grantWhenIdle();
            notify();
        });
    }
    return Object.freeze({ write, acquireRead, getState });
}

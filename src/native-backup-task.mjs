import { writeFullBackupStream, writeBackupByteStream } from './full-backup-stream.mjs';

/** Capability absence/failure is a legacy path, never an unlimited stream. */
export async function readNativeBackupStreamCapabilities(native) {
    if (!native || ['getExportCapabilities', 'beginStreamExport', 'appendExportChunk',
        'finishStreamExport', 'cancelExport', 'getExportStatus'].some(key => typeof native[key] !== 'function')) return null;
    let caps;
    try { caps = await native.getExportCapabilities(); } catch (_) { return null; }
    if (!caps || caps.streamExportVersion !== 1 || !Number.isSafeInteger(caps.protocolVersion)
        || caps.protocolVersion < 4 || !Number.isSafeInteger(caps.streamChunkBytes)
        || caps.streamChunkBytes < 1 || caps.streamChunkBytes > 240 * 1024) return null;
    return { chunkBytes: caps.streamChunkBytes };
}

function failure(code, details = {}) {
    const error = new Error(code);
    error.exportCode = code;
    error.exportDetails = details;
    return error;
}

function checked(result, stage) {
    if (!result || result.success !== true) {
        throw failure(result && result.code || 'EXPORT_FAILED', { ...result, stage });
    }
    return result;
}

function base64(bytes) {
    // Avoid both a whole-backup string and apply(...largeArray) argument limits.
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
}

/**
 * Single-use lifecycle for an explicitly negotiated stream. Source acquisition is
 * an application responsibility: it must return a stable view, a revision check,
 * and an idempotent release. This module must never acquire live state itself.
 *
 * rememberPending must be durable before finish; waitForSave resolves only with a
 * confirmed terminal result, or rejects with EXPORT_SAVE_UNCONFIRMED if unknown.
 */
export function createNativeBackupTask({ native, acquireSource, rememberPending, forgetPending,
    waitForSave, onProgress = () => {} }) {
    for (const fn of [acquireSource, rememberPending, forgetPending, waitForSave]) {
        if (typeof fn !== 'function') throw new TypeError('Missing backup lifecycle callback');
    }
    const controller = new AbortController();
    let started = false;
    let closed = false;
    let id = '';
    let cancelRequest = null;
    function progress(phase, bytes) {
        // A detached/rebuilt UI must not interrupt native saving.
        try { onProgress(phase, bytes); } catch (_) {}
    }
    function checkCancelled() {
        if (controller.signal.aborted) throw failure('EXPORT_CANCELLED');
    }
    async function cancelNative() {
        if (!id) return;
        if (!cancelRequest) cancelRequest = Promise.resolve().then(() => native.cancelExport(id)).catch(() => {});
        await cancelRequest;
    }
    return {
        async cancel() {
            if (closed) return;
            controller.abort();
            await cancelNative();
        },
        async run(filename, caps, { fallbackText = null, replacer } = {}) {
            if (started) throw new Error('Backup task has already started');
            started = true;
            let source = null;
            let pending = false;
            let finishing = false;
            let uncertain = false;
            async function release() {
                const held = source;
                source = null;
                if (held && typeof held.release === 'function') await held.release();
            }
            try {
                if (!caps || !Number.isSafeInteger(caps.chunkBytes) || caps.chunkBytes < 1 || caps.chunkBytes > 240 * 1024) {
                    throw failure('EXPORT_INVALID_REQUEST');
                }
                checkCancelled();
                progress('preparing', 0);
                source = await acquireSource(controller.signal);
                if (!source || typeof source.release !== 'function' || typeof source.validate !== 'function') {
                    throw new TypeError('A stable backup source lease is required');
                }
                checkCancelled();
                const begun = checked(await native.beginStreamExport(filename, 'application/json'), 'begin');
                if (typeof begun.exportId !== 'string' || !begun.exportId) throw failure('EXPORT_INVALID_REQUEST');
                id = begun.exportId;
                checkCancelled();
                progress('transfer', 0);
                const streamOptions = { chunkBytes: caps.chunkBytes, signal: controller.signal, replacer,
                    onProgress: bytes => progress('transfer', bytes) };
                const append = async (bytes, offset) => {
                    checkCancelled();
                    return checked(await native.appendExportChunk(id, base64(bytes), offset), 'transfer');
                };
                const total = typeof source.createByteStream === 'function'
                    ? await writeBackupByteStream(source.createByteStream(streamOptions), append, streamOptions)
                    : await writeFullBackupStream(source.data, append, streamOptions);
                // Revision validation happens while the source is still protected.
                if (await source.validate() !== true) throw failure('EXPORT_SOURCE_CHANGED');
                checkCancelled();
                await release();
                checkCancelled();
                await rememberPending({ id, filename, recordsBackup: true, at: Date.now() });
                pending = true;
                checkCancelled();
                progress('saving', total);
                finishing = true;
                let finished;
                try { finished = await native.finishStreamExport(id, total, fallbackText); }
                catch (error) {
                    // Rejected dispatch did not start a save; a lost reply may have.
                    if (error && error.code === 'BRIDGE_REJECTED') finishing = false;
                    else {
                        uncertain = true;
                        throw failure('EXPORT_SAVE_UNCONFIRMED', { stage: 'save' });
                    }
                    throw error;
                }
                if (!finished || finished.success !== true) finishing = false;
                checked(finished, 'save');
                const result = checked(await waitForSave(native, id, progress), 'save');
                await forgetPending(id);
                pending = false;
                return result;
            } catch (error) {
                const terminalFailure = error && ['EXPORT_CANCELLED', 'EXPORT_INTERRUPTED',
                    'EXPORT_SAVE_FAILED', 'EXPORT_NO_SPACE', 'EXPORT_WRITE_FAILED',
                    'EXPORT_SIZE_MISMATCH'].includes(error.exportCode);
                uncertain = uncertain || (finishing && !terminalFailure);
                // A save already in progress is settled by native status, never by a JS timeout.
                if (!finishing) await cancelNative();
                if (pending && !uncertain) await forgetPending(id);
                if (!finishing && controller.signal.aborted) throw failure('EXPORT_CANCELLED');
                if (uncertain) throw failure('EXPORT_SAVE_UNCONFIRMED', { ...error && error.exportDetails, stage: 'save' });
                throw error;
            } finally {
                closed = true;
                await release();
            }
        }
    };
}

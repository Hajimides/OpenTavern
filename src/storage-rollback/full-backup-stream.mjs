// The caller must keep the input stable for the entire iteration. This module does
// not lock application state and must not be connected to live state without that lock.
const STRING_WINDOW = 4096;
const MAX_CHUNK_BYTES = 240 * 1024;
const SCALAR_END = Symbol('scalar-end');

function checkAbort(signal) {
    if (!signal || !signal.aborted) return;
    const error = new Error('Backup cancelled');
    error.name = 'AbortError';
    throw error;
}

// Let JSON.stringify handle escaping, but never give it the whole large string.
// Keep a surrogate pair together: stringify deliberately escapes lone surrogates.
function* stringTokens(value, path) {
    yield { scalarPath: path };
    yield '"';
    for (let start = 0; start < value.length;) {
        let end = Math.min(start + STRING_WINDOW, value.length);
        const last = value.charCodeAt(end - 1);
        const next = value.charCodeAt(end);
        if (end < value.length && last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
        yield JSON.stringify(value.slice(start, end)).slice(1, -1);
        start = end;
    }
    yield '"';
    yield SCALAR_END;
}

function prepare(holder, key, replacer) {
    let value = holder[key];
    if (value && typeof value === 'object' && typeof value.toJSON === 'function') value = value.toJSON(key);
    if (replacer) value = replacer.call(holder, key, value);
    // Persisted backup data contains JSON values. Match the boxed primitives that
    // JSON.stringify accepts too; BigInt still fails rather than losing precision.
    if (value instanceof Number || value instanceof String || value instanceof Boolean) value = value.valueOf();
    if (typeof value === 'bigint' || Object.prototype.toString.call(value) === '[object BigInt]') {
        throw new TypeError('BigInt is not supported in backups');
    }
    return value;
}

function omitted(value) {
    return value === undefined || typeof value === 'function' || typeof value === 'symbol';
}

function* valueTokens(value, replacer, ancestors, depth, maxDepth, path) {
    if (typeof value === 'string') { yield* stringTokens(value, path); return; }
    if (value === null || typeof value !== 'object') {
        yield { scalarPath: path };
        yield JSON.stringify(value);
        yield SCALAR_END;
        return;
    }
    if (ancestors.has(value)) throw new TypeError('Circular reference in backup');
    if (depth >= maxDepth) throw new RangeError('Backup nesting limit exceeded');
    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            yield '[';
            const length = value.length;
            for (let i = 0; i < length; i++) {
                if (i) yield ',';
                const item = prepare(value, String(i), replacer);
                yield* valueTokens(omitted(item) ? null : item, replacer, ancestors, depth + 1, maxDepth, path + '[' + i + ']');
            }
            yield ']';
        } else {
            yield '{';
            let first = true;
            for (const key of Object.keys(value)) {
                const item = prepare(value, key, replacer);
                // Empty tokens are scheduling checkpoints even for a large object
                // whose properties are all removed by the backup replacer.
                if (omitted(item)) { yield ''; continue; }
                if (!first) yield ',';
                first = false;
                yield* stringTokens(key, path + '.<key>');
                yield ':';
                yield* valueTokens(item, replacer, ancestors, depth + 1, maxDepth,
                    (path ? path + '.' : '') + key.slice(0, 80));
            }
            yield '}';
        }
    } finally {
        ancestors.delete(value);
    }
}

/**
 * Produce independently owned UTF-8 chunks with pull-based backpressure.
 * No whole-backup string, Blob, ArrayBuffer, or token list is constructed.
 * The caller supplies the application's backupJsonReplacer and immutable view.
 * Object key lists and the ancestor stack are additional, data-shaped overhead.
 */
export async function* createFullBackupByteStream(value, options = {}) {
    const { signal, replacer, chunkBytes = MAX_CHUNK_BYTES, maxDepth = 256, maxScalarBytes = 256 * 1024 * 1024,
        yieldAfterMs = 8, yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0)) } = options;
    if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) {
        throw new RangeError('Invalid backup chunk size');
    }
    if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 512) throw new RangeError('Invalid backup depth');
    if (!Number.isSafeInteger(maxScalarBytes) || maxScalarBytes < 1) throw new RangeError('Invalid backup scalar budget');
    if (!Number.isFinite(yieldAfterMs) || yieldAfterMs < 0) throw new RangeError('Invalid backup time budget');
    if (replacer != null && typeof replacer !== 'function') throw new TypeError('Invalid backup replacer');
    checkAbort(signal);
    const root = prepare({ '': value }, '', replacer);
    if (omitted(root)) throw new TypeError('Backup root must be serializable');
    const encoder = new TextEncoder();
    // Dense snapshots repeat punctuation, field names and short values. Reuse
    // their UTF-8 bytes within this stream instead of allocating for every
    // token. FIFO eviction bounds retained payload to at most 48 KiB; large
    // text still uses the existing windows and never enters the cache.
    const encodedTokens = new Map();
    function encodeToken(token) {
        if (token.length > 64) return encoder.encode(token);
        let bytes = encodedTokens.get(token);
        if (!bytes) {
            bytes = encoder.encode(token);
            if (encodedTokens.size === 256) encodedTokens.delete(encodedTokens.keys().next().value);
            encodedTokens.set(token, bytes);
        }
        return bytes;
    }
    let buffer = new Uint8Array(chunkBytes);
    let used = 0;
    let deadline = performance.now() + yieldAfterMs;
    let scalarPath = null, scalarBytes = 0;
    for (const token of valueTokens(root, replacer, new WeakSet(), 0, maxDepth, '')) {
        checkAbort(signal);
        if (token === SCALAR_END) { scalarPath = null; continue; }
        if (typeof token === 'object') { scalarPath = token.scalarPath; scalarBytes = 0; continue; }
        if (performance.now() >= deadline) {
            await yieldToHost();
            checkAbort(signal);
            deadline = performance.now() + yieldAfterMs;
        }
        const bytes = encodeToken(token);
        if (scalarPath !== null) {
            scalarBytes += bytes.length;
            if (scalarBytes > maxScalarBytes) {
                const error = new Error('Backup field exceeds the restore budget');
                error.exportCode = 'EXPORT_ENTRY_TOO_LARGE';
                error.exportDetails = { path: scalarPath, limitBytes: maxScalarBytes };
                throw error;
            }
        }
        for (let offset = 0; offset < bytes.length;) {
            checkAbort(signal);
            const count = Math.min(chunkBytes - used, bytes.length - offset);
            buffer.set(bytes.subarray(offset, offset + count), used);
            used += count;
            offset += count;
            if (used === chunkBytes) {
                yield buffer;
                checkAbort(signal);
                buffer = new Uint8Array(chunkBytes);
                used = 0;
            }
            if (performance.now() >= deadline) {
                await yieldToHost();
                checkAbort(signal);
                deadline = performance.now() + yieldAfterMs;
            }
        }
    }
    checkAbort(signal);
    if (used) yield buffer.slice(0, used);
}

/** Await each append before pulling more data. Lifecycle/finish belongs to caller. */
export async function writeFullBackupStream(value, append, options = {}) {
    return writeBackupByteStream(createFullBackupByteStream(value, options), append, options);
}

/** Consume an already serialized source with the same acknowledgement contract. */
export async function writeBackupByteStream(source, append, options = {}) {
    let written = 0;
    const chunkBytes = options.chunkBytes ?? MAX_CHUNK_BYTES;
    if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) throw new RangeError('Invalid backup chunk size');
    checkAbort(options.signal);
    for await (const bytes of source) {
        checkAbort(options.signal);
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > chunkBytes) throw new TypeError('Invalid serialized backup chunk');
        const next = written + bytes.byteLength;
        if (!Number.isSafeInteger(next)) throw new RangeError('Backup byte count exceeds safe integer range');
        const result = await append(bytes, written);
        checkAbort(options.signal);
        if (!result || result.success !== true || result.writtenBytes !== next) {
            const error = new Error('Backup append acknowledgement mismatch');
            error.exportCode = 'EXPORT_SIZE_MISMATCH';
            throw error;
        }
        written = next;
        if (options.onProgress) options.onProgress(written);
    }
    return written;
}

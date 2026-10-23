// Strict asynchronous JSON traversal for record sinks. Containers are sink handles,
// never assembled here. Scalar streams are bounded and must be consumed by the sink.
const DEFAULT_SCALAR_BYTES = 256 * 1024 * 1024;
const CHUNK_BYTES = 240 * 1024;
const WHITE = new Set([0x20, 0x09, 0x0a, 0x0d]);
const STOP = new Set([0x20, 0x09, 0x0a, 0x0d, 0x2c, 0x5d, 0x7d]);
const HEX = c => c >= 48 && c <= 57 || c >= 65 && c <= 70 || c >= 97 && c <= 102;
const DIGIT = c => c >= 48 && c <= 57;
function readError(code, offset, details = {}) {
    return Object.assign(new Error(code), { backupReadCode: code, backupReadDetails: { offset, ...details } });
}

/**
 * sink.beginContainer(kind) -> handle; append(handle, key, child) is ordered and
 * may see duplicate object keys. A sink must implement JSON's last-value-wins
 * semantics when reading that sequence. endContainer(handle, count) -> reference.
 * sink.scalar(asyncBytes) -> reference, after consuming all validated JSON bytes.
 * Keys are decoded strings; ancestor keys remain on the depth-bounded stack.
 * Scalar values are never assembled here; only key tokens are buffered.
 * Nothing may publish a staging generation until this function resolves.
 */
export async function readJsonRecords(source, sink, {
    maxScalarBytes = DEFAULT_SCALAR_BYTES, maxDepth = 256, maxInputBytes = 4 * 1024 * 1024,
    signal, yieldAfterMs = 8, yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0))
} = {}) {
    for (const value of [maxScalarBytes, maxDepth, maxInputBytes]) {
        if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid JSON reader budget');
    }
    if (!Number.isFinite(yieldAfterMs) || yieldAfterMs < 0) throw new RangeError('Invalid yield budget');
    const iterator = source[Symbol.asyncIterator]?.() || source[Symbol.iterator]?.();
    if (!iterator) throw new TypeError('JSON byte source must be iterable');
    let bytes = new Uint8Array(), at = 0, offset = 0, eof = false;
    let deadline = performance.now() + yieldAfterMs;
    const abort = () => { if (signal?.aborted) throw new DOMException('JSON read cancelled', 'AbortError'); };
    async function available() {
        abort();
        if (performance.now() >= deadline) {
            await yieldToHost(); abort(); deadline = performance.now() + yieldAfterMs;
        }
        while (at === bytes.length && !eof) {
            offset += bytes.length; at = 0;
            const next = await iterator.next(); abort();
            if (next.done) { eof = true; bytes = new Uint8Array(); break; }
            if (!(next.value instanceof Uint8Array) || next.value.length > maxInputBytes) throw readError('BACKUP_READ_FAILED', offset);
            // Keep the producer's buffer until asking for the next one. No view is
            // handed to the sink: yielded scalar bytes are independently owned.
            bytes = next.value;
            if (!bytes.length) throw readError('BACKUP_READ_FAILED', offset);
        }
        return !eof;
    }
    const syntax = () => readError('BACKUP_SYNTAX', offset + at);
    async function whitespace() {
        while (await available()) {
            while (at < bytes.length && WHITE.has(bytes[at])) at++;
            if (at < bytes.length) return true;
        }
        return false;
    }
    // Number validation is a finite state machine; even a huge numeric token
    // never becomes a JS string in the traversal layer.
    function numberStep(state, c) {
        switch (state) {
        case 'start': return c === 45 ? 'sign' : c === 48 ? 'zero' : c >= 49 && c <= 57 ? 'int' : null;
        case 'sign': return c === 48 ? 'zero' : c >= 49 && c <= 57 ? 'int' : null;
        case 'zero': return c === 46 ? 'dot' : c === 101 || c === 69 ? 'exp' : null;
        case 'int': return DIGIT(c) ? 'int' : c === 46 ? 'dot' : c === 101 || c === 69 ? 'exp' : null;
        case 'dot': return DIGIT(c) ? 'frac' : null;
        case 'frac': return DIGIT(c) ? 'frac' : c === 101 || c === 69 ? 'exp' : null;
        case 'exp': return c === 43 || c === 45 ? 'exp-sign' : DIGIT(c) ? 'exp-int' : null;
        case 'exp-sign': case 'exp-int': return DIGIT(c) ? 'exp-int' : null;
        }
        return null;
    }
    function scalarStream() {
        let consumed = false;
        async function* chunks() {
            const isString = bytes[at] === 34;
            const literal = bytes[at] === 116 ? 'true' : bytes[at] === 102 ? 'false' : bytes[at] === 110 ? 'null' : null;
            let first = true, escape = false, unicode = 0, ended = false, total = 0, encoded = 0, literalAt = 0, number = 'start';
            // Match the existing file reader's UTF-8 replacement behavior. This
            // also ensures stored raw fragments are valid UTF-8 for later export.
            const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
            const encoder = new TextEncoder();
            while (!ended && await available()) {
                const start = at, limit = Math.min(bytes.length, at + CHUNK_BYTES);
                while (at < limit) {
                    const c = bytes[at];
                    if (isString) {
                        if (first) { first = false; at++; continue; }
                        if (unicode) { if (!HEX(c)) throw syntax(); unicode--; }
                        else if (escape) {
                            escape = false;
                            if (c === 117) unicode = 4;
                            else if (![34, 92, 47, 98, 102, 110, 114, 116].includes(c)) throw syntax();
                        } else if (c === 92) escape = true;
                        else if (c === 34) { at++; ended = true; break; }
                        else if (c < 32) throw syntax();
                    } else {
                        if (STOP.has(c)) { ended = true; break; }
                        if (literal) { if (c !== literal.charCodeAt(literalAt++)) throw syntax(); }
                        else { number = numberStep(number, c); if (!number) throw syntax(); }
                    }
                    at++;
                }
                total += at - start;
                if (total > maxScalarBytes) throw readError('BACKUP_ENTRY_TOO_LARGE', offset + at, { limitBytes: maxScalarBytes });
                const normalized = encoder.encode(decoder.decode(bytes.subarray(start, at), { stream: true }));
                encoded += normalized.length;
                if (encoded > maxScalarBytes) throw readError('BACKUP_ENTRY_TOO_LARGE', offset + at, { limitBytes: maxScalarBytes });
                for (let i = 0; i < normalized.length; i += CHUNK_BYTES) yield normalized.slice(i, i + CHUNK_BYTES);
            }
            if (isString ? !ended : literal ? literalAt !== literal.length : !['zero', 'int', 'frac', 'exp-int'].includes(number)) throw syntax();
            const last = encoder.encode(decoder.decode());
            if (encoded + last.length > maxScalarBytes) throw readError('BACKUP_ENTRY_TOO_LARGE', offset + at, { limitBytes: maxScalarBytes });
            if (last.length) yield last;
            consumed = true;
        }
        return { chunks: chunks(), complete: () => consumed };
    }
    async function scalar(key) {
        const stream = scalarStream();
        try {
            let value;
            if (key) {
                const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
                const parts = [];
                for await (const chunk of stream.chunks) parts.push(decoder.decode(chunk, { stream: true }));
                parts.push(decoder.decode());
                value = JSON.parse(parts.join(''));
            } else value = await sink.scalar(stream.chunks);
            if (!stream.complete()) throw readError('BACKUP_SINK_INCOMPLETE', offset + at);
            return value;
        } finally { await stream.chunks.return(); }
    }
    async function value(depth) {
        if (!await whitespace()) throw syntax();
        const c = bytes[at];
        if (c !== 123 && c !== 91) return scalar(false);
        if (depth >= maxDepth) throw readError('BACKUP_DEPTH_TOO_LARGE', offset + at, { limit: maxDepth });
        at++;
        const array = c === 91, close = array ? 93 : 125;
        const handle = await sink.beginContainer(array ? 'array' : 'object');
        let count = 0;
        if (!await whitespace()) throw syntax();
        if (bytes[at] === close) { at++; return sink.endContainer(handle, count); }
        for (;;) {
            let key = count;
            if (!array) {
                if (bytes[at] !== 34) throw syntax();
                key = await scalar(true);
                if (!await whitespace() || bytes[at] !== 58) throw syntax();
                at++;
            }
            const child = await value(depth + 1);
            await sink.append(handle, key, child);
            count++;
            if (!Number.isSafeInteger(count)) throw readError('BACKUP_ENTRY_TOO_LARGE', offset + at, { limitBytes: maxScalarBytes });
            if (!await whitespace()) throw syntax();
            if (bytes[at] === close) { at++; return sink.endContainer(handle, count); }
            if (bytes[at] !== 44) throw syntax();
            at++;
            if (!await whitespace()) throw syntax();
            // A close here is deliberately sent to value/key and rejected.
        }
    }
    try {
        if (!await available()) throw syntax();
        // Accept exactly one leading UTF-8 BOM, including across source windows.
        if (bytes[at] === 0xef) {
            for (const expected of [0xef, 0xbb, 0xbf]) {
                if (!await available() || bytes[at] !== expected) throw syntax(); at++;
            }
        }
        const root = await value(0);
        if (await whitespace()) throw syntax();
        abort(); return root;
    } finally { if (iterator.return) await iterator.return(); }
}

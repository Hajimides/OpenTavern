import { createJsonRecordTreeReader } from './json-record-tree.mjs';
import { recordPlainMessageText, recordSummaryMessageRevision, recordHasText, recordSummaryHasImages } from './record-summary.mjs';
import { MAX_RECORD_BASE_DEPTH } from './record-generation-store.mjs';
import { RecordValue, recordString, recordStringWindows, recordStringsEqual } from './record-value.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Snapshot read cancelled', 'AbortError'); };
function pageBounds(offset, limit) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new RangeError('Invalid snapshot page');
}
function byteBudget(maxBytes) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid snapshot read budget');
}

// A pinned generation with explicit handles, never a partially hydrated state
// object. Missing/unloaded fields cannot be confused with empty message arrays.
// Handles stay immutable and remain valid after another writer publishes a head.
export async function openRecordSnapshot(store, { head, signal } = {}) {
    check(signal);
    const reader = await store.openReader(head);
    const tree = createJsonRecordTreeReader({ ...reader, readRecord: (key, options) => reader.readRecord(key, { signal, ...options }) });
    const references = new WeakMap(), collectionIndexes = new Map();
    let closed = false, closing, operations = 0;
    const ensureOpen = () => { check(signal); if (closed || closing) throw fail('RECORD_CLOSED', 'Snapshot is closed'); };
    function handle(ref) {
        if (!ref) return undefined;
        const result = Object.freeze({ kind: ref.kind });
        references.set(result, Object.freeze({ ...ref }));
        return result;
    }
    function reference(value) {
        const ref = references.get(value);
        if (!ref) throw fail('RECORD_FOREIGN_HANDLE', 'Handle does not belong to this snapshot');
        return ref;
    }
    async function operation(run) {
        ensureOpen(); operations++;
        try { const result = await run(); ensureOpen(); return result; }
        finally { operations--; }
    }
    let root, sanitized;
    try {
        root = await tree.root(); check(signal);
        if (root.kind !== 'object') throw fail('RECORD_SNAPSHOT_FORMAT', 'Snapshot root must be an object');
        sanitized = await tree.isSanitized();
    } catch (error) { await reader.close(); throw error; }
    const rootHandle = handle(root);
    async function field(value, key) {
        return operation(async () => {
            const ref = reference(value);
            if (ref.kind === 'scalar') throw new TypeError('Scalar has no fields');
            return handle(await tree.get(ref, key));
        });
    }
    async function fields(value) {
        return operation(async () => {
            const ref = reference(value);
            if (ref.kind !== 'object') throw new TypeError('Expected object handle');
            const result = [];
            for await (const { key } of tree.properties(ref)) { ensureOpen(); result.push(key); }
            return Object.freeze(result);
        });
    }
    async function read(value, { maxBytes = 8 * 1024 * 1024, ...options } = {}) {
        byteBudget(maxBytes);
        return operation(() => tree.materialize(reference(value), { ...options, maxBytes }));
    }
    const readWithStats = (value, { maxBytes = 8 * 1024 * 1024, ...options } = {}) => {
        byteBudget(maxBytes);
        return operation(() => tree.materializeWithStats(reference(value), { ...options, maxBytes }));
    };
    async function readFields(value, names, { maxBytes = 128 * 1024, maxDepth = 256 } = {}) {
        byteBudget(maxBytes);
        if (!Array.isArray(names) || names.some(name => typeof name !== 'string') || names.length > 200) throw new TypeError('Expected at most 200 field names');
        return operation(async () => {
            const ref = reference(value);
            if (ref.kind !== 'object') throw new TypeError('Expected object handle');
            let remaining = maxBytes;
            const data = {}, present = [];
            for (const name of new Set(names)) {
                ensureOpen();
                const child = await tree.get(ref, name);
                if (!child) continue;
                if (remaining < 1) throw fail('RECORD_READ_BUDGET', 'Field selection exceeds read budget');
                const item = await tree.materializeWithStats(child, { maxBytes: remaining, maxDepth });
                remaining -= item.bytesRead; present.push(name);
                Object.defineProperty(data, name, { value: item.value, enumerable: true, writable: true, configurable: true });
            }
            // This envelope explicitly describes the projection. It has no save
            // method and cannot accidentally be passed off as a full conversation.
            return { data, present: Object.freeze(present), bytesRead: maxBytes - remaining };
        });
    }
    async function objectEntries(value, { maxEntries = 10000, maxBytes = 1024 * 1024, signal: requestedSignal = signal } = {}) {
        byteBudget(maxBytes);
        if (!Number.isSafeInteger(maxEntries) || maxEntries < 0 || maxEntries > 1000000) throw new RangeError('Invalid object entry limit');
        return operation(async () => {
            check(requestedSignal);
            const ref = reference(value);
            if (ref.kind !== 'object') throw new TypeError('Expected object handle');
            if ((await tree.metadata(ref)).count > maxEntries) throw fail('RECORD_READ_BUDGET', 'Object entry limit exceeded');
            const values = new Map(), encoder = new TextEncoder(); let bytesRead = 0;
            for await (const entry of tree.members(ref, { maxKeyBytes: maxBytes })) {
                ensureOpen(); check(requestedSignal);
                bytesRead += encoder.encode(JSON.stringify(entry)).byteLength;
                if (bytesRead > maxBytes) throw fail('RECORD_READ_BUDGET', 'Object key budget exceeded');
                values.set(entry.key, entry.child);
            }
            const indexes = [], names = [];
            for (const key of values.keys()) {
                const n = Number(key);
                (Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === key ? indexes : names).push(key);
            }
            indexes.sort((a, b) => Number(a) - Number(b));
            ensureOpen(); check(requestedSignal);
            return Object.freeze({ bytesRead, items: Object.freeze(indexes.concat(names).map(key => Object.freeze({ key, handle: handle(values.get(key)) }))) });
        });
    }
    async function arrayPage(value, { offset = 0, limit = 50 } = {}) {
        pageBounds(offset, limit);
        return operation(async () => {
            const ref = reference(value);
            if (ref.kind !== 'array') throw new TypeError('Expected array handle');
            const { count } = await tree.metadata(ref), items = [];
            for (let i = offset; i < count && items.length < limit; i++) { ensureOpen(); items.push(handle(await tree.get(ref, i))); }
            return { offset, total: count, items: Object.freeze(items) };
        });
    }
    const arrayLength = value => operation(async () => {
        const ref = reference(value);
        if (ref.kind !== 'array') throw new TypeError('Expected array handle');
        return (await tree.metadata(ref)).count;
    });
    // Summary hashes use the exact legacy JSON/UTF-16 algorithm, but source
    // strings remain windows. Bound both streamed IO and retained node indexes.
    function inspectSummary(value, { maxBytes = 256 * 1024 * 1024, maxNodes = 10000, signal: requestedSignal = signal } = {}, inspect) {
        byteBudget(maxBytes);
        if (!Number.isSafeInteger(maxNodes) || maxNodes < 1 || maxNodes > 1000000) throw new RangeError('Invalid summary node budget');
        return operation(async () => {
            const nodes = new Set(); let bytesRead = 0, deadline = performance.now() + 8;
            const checkpoint = async () => {
                ensureOpen(); check(requestedSignal);
                if (performance.now() >= deadline) { await new Promise(resolve => setTimeout(resolve, 0)); deadline = performance.now() + 8; }
            };
            const chargeNode = key => {
                ensureOpen(); check(requestedSignal); nodes.add(key);
                if (nodes.size > maxNodes) throw fail('RECORD_READ_BUDGET', 'Summary source node budget exceeded');
            };
            const source = { ...reader,
                recordInfo: key => { chargeNode(key); return reader.recordInfo(key); },
                async *readRecord(key, options) {
                    chargeNode(key);
                    for await (const chunk of reader.readRecord(key, { ...options, signal: requestedSignal })) {
                        bytesRead += chunk.byteLength;
                        if (bytesRead > maxBytes) throw fail('RECORD_READ_BUDGET', 'Summary source scan budget exceeded');
                        await checkpoint(); yield chunk;
                    }
                }
            };
            const data = await inspect(RecordValue.from(source, reference(value)), checkpoint);
            await checkpoint(); return Object.freeze({ ...data, bytesRead, nodesRead: nodes.size });
        });
    }
    const summaryTextPresent = (value, options) => inspectSummary(value, options,
        async (record, checkpoint) => ({ hasText: await recordHasText(record, checkpoint) }));
    const summaryMessageInfo = (value, options = {}) => {
        const captured = { ...options };
        return inspectSummary(value, captured, async (record, checkpoint) => {
            const hasImages = captured.includeImages === false ? undefined : await recordSummaryHasImages(record, checkpoint);
            const hasText = captured.includeText === false ? undefined : !hasImages && await recordHasText(await recordPlainMessageText(await record.get('content')), checkpoint);
            const revision = captured.includeRevision === true ? await recordSummaryMessageRevision(record, { checkpoint }) : undefined;
            return { hasImages, hasText, revision };
        });
    };
    const valueInfo = (value, options) => inspectSummary(value, options,
        async record => ({ type: await record.type(), truthy: await record.truthy() }));
    const summaryText = (value, options = {}) => {
        const captured = { ...options }, maximum = captured.maxOutputBytes ?? 8 * 1024 * 1024;
        byteBudget(maximum); if (maximum > 64 * 1024 * 1024) throw new RangeError('Invalid summary text output budget');
        return inspectSummary(value, captured, async (record, checkpoint) => {
            const text = captured.message === true ? await recordPlainMessageText(await record.get('content')) : await recordString(record);
            const pieces = [], encoder = new TextEncoder(); let textBytes = 0, pendingHigh = false;
            for await (const part of recordStringWindows(text)) {
                await checkpoint(); textBytes += encoder.encode(part).byteLength;
                // Separately encoded surrogate halves cost 3 + 3 bytes, while
                // the joined string encodes the pair in 4 bytes.
                if (part.length) {
                    if (pendingHigh && /^[\uDC00-\uDFFF]/.test(part)) textBytes -= 2;
                    pendingHigh = /[\uD800-\uDBFF]$/.test(part);
                }
                if (textBytes > maximum) throw fail('RECORD_READ_BUDGET', 'Summary text output exceeds budget');
                pieces.push(part);
            }
            return { text: pieces.join(''), textBytes };
        });
    };
    const scalarBytes = value => operation(async () => {
        const ref = reference(value);
        if (ref.kind !== 'scalar') throw new TypeError('Expected scalar handle');
        return (await reader.recordInfo(ref.node)).bytes;
    });
    // Legacy front-end fingerprints use UTF-16 FNV-1a over String(value || '').
    // Strings are decoded in windows, never assembled into a whole body.
    const scalarTextFingerprint = (value, { prefix = '', edgeCodeUnits = 0, maxBytes = 64 * 1024 * 1024, signal: requestedSignal = signal } = {}) => {
        byteBudget(maxBytes);
        if (typeof prefix !== 'string') throw new TypeError('Fingerprint prefix must be text');
        if (!Number.isInteger(edgeCodeUnits) || edgeCodeUnits < 0 || edgeCodeUnits > 4096) throw new RangeError('Invalid fingerprint edge size');
        return operation(async () => {
            check(requestedSignal);
            const ref = reference(value);
            if (ref.kind !== 'scalar') throw new TypeError('Expected scalar handle');
            const bytesRead = (await reader.recordInfo(ref.node)).bytes;
            if (bytesRead > maxBytes) throw fail('RECORD_READ_BUDGET', 'Fingerprint scan budget exceeded');
            const source = { ...reader, readRecord: (key, options) => reader.readRecord(key, { signal: requestedSignal, ...options }) };
            const record = RecordValue.from(source, ref); let hash = 2166136261, deadline = performance.now() + 8;
            const add = text => { for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619); };
            let codeUnits = 0, head = '', tail = '';
            const content = text => {
                add(text);
                if (edgeCodeUnits) {
                    codeUnits += text.length;
                    if (head.length < edgeCodeUnits) head += text.slice(0, edgeCodeUnits - head.length);
                    tail = (tail + text.slice(-edgeCodeUnits)).slice(-edgeCodeUnits);
                }
            };
            add(prefix);
            if (await record.type() === 'string') {
                for await (const part of recordStringWindows(record)) {
                    ensureOpen(); check(requestedSignal); content(part);
                    if (performance.now() >= deadline) { await new Promise(resolve => setTimeout(resolve, 0)); deadline = performance.now() + 8; }
                }
            } else content(String(await record.native() || ''));
            ensureOpen(); check(requestedSignal);
            return Object.freeze({ hash: (hash >>> 0).toString(16).padStart(8, '0'), bytesRead,
                ...(edgeCodeUnits ? { codeUnits, head, tail } : {}) });
        });
    };
    // Containers are written once under a new record whenever any field
    // below them changes, so the payload id of a container's record names one
    // immutable value, also across heads that share it.
    async function recordIdentity(value) {
        return operation(async () => {
            const ref = reference(value);
            if (ref.kind !== 'object' && ref.kind !== 'array') throw new TypeError('Expected container handle');
            return (await reader.recordInfo(ref.node)).payloadId || null;
        });
    }
    async function textPreview(value, { maxCodeUnits = 256, signal: requestedSignal = signal } = {}) {
        if (!Number.isInteger(maxCodeUnits) || maxCodeUnits < 0 || maxCodeUnits > 65536) throw new RangeError('Invalid text preview size');
        return operation(async () => {
            const ref = reference(value);
            if (ref.kind !== 'scalar') throw new TypeError('Expected string handle');
            const source = { ...reader, readRecord: (key, options) => reader.readRecord(key, { signal: requestedSignal, ...options }) };
            const record = RecordValue.from(source, ref);
            let text = '', truncated = false;
            for await (const part of recordStringWindows(record, Math.min(4096, maxCodeUnits + 1))) {
                ensureOpen(); check(requestedSignal);
                text += part.slice(0, maxCodeUnits + 1 - text.length);
                if (text.length > maxCodeUnits) { truncated = true; break; }
            }
            ensureOpen(); check(requestedSignal);
            let end = Math.min(text.length, maxCodeUnits);
            // Never split a valid surrogate pair at the display boundary. Lone
            // surrogates already present in user text retain their JSON meaning.
            if (truncated && end && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
            return Object.freeze({ text: text.slice(0, end), truncated });
        });
    }
    async function textEquals(value, other, { signal: requestedSignal = signal } = {}) {
        return operation(async () => {
            check(requestedSignal);
            const source = { ...reader, readRecord: (key, options) => reader.readRecord(key, { signal: requestedSignal, ...options }) };
            const left = RecordValue.from(source, reference(value));
            const right = typeof other === 'string' ? RecordValue.value(other) : RecordValue.from(source, reference(other));
            const strings = await left.type() === 'string' && await right.type() === 'string';
            check(requestedSignal);
            if (!strings) return false;
            let deadline = performance.now() + 8;
            return recordStringsEqual(left, right, { signal: requestedSignal, checkpoint: async () => {
                ensureOpen(); check(requestedSignal);
                if (performance.now() >= deadline) { await new Promise(resolve => setTimeout(resolve, 0)); deadline = performance.now() + 8; }
            } });
        });
    }
    async function collection(name, { orderField, offset = 0, limit = 50 } = {}) {
        pageBounds(offset, limit);
        if (typeof name !== 'string' || orderField !== undefined && typeof orderField !== 'string') throw new TypeError('Expected collection/order field names');
        return operation(async () => {
            const cacheKey = JSON.stringify([name, orderField]);
            if (!collectionIndexes.has(cacheKey)) {
                const ref = await tree.get(root, name), entries = new Map();
                if (ref && ref.kind !== 'object') throw fail('RECORD_SNAPSHOT_FORMAT', 'Snapshot collection must be a dictionary');
                if (ref) for await (const { key, child } of tree.properties(ref)) { ensureOpen(); entries.set(key, child); }
                const ordered = [], listed = new Set(), order = orderField ? await tree.get(root, orderField) : null;
                if (order?.kind === 'array') for await (const { child } of tree.members(order)) {
                    ensureOpen();
                    if (child.kind !== 'scalar') continue;
                    // Storage IDs are metadata (maximum supported safe ID is 81
                    // characters). A pathological order token cannot load a body.
                    const key = await tree.materialize(child, { maxBytes: 1024 });
                    if (typeof key !== 'string' || listed.has(key) || !entries.has(key)) continue;
                    listed.add(key); ordered.push(key);
                }
                for (const key of entries.keys()) if (!listed.has(key)) ordered.push(key);
                collectionIndexes.set(cacheKey, { entries, ordered });
            }
            const { entries, ordered } = collectionIndexes.get(cacheKey);
            return { offset, total: ordered.length, items: Object.freeze(ordered.slice(offset, offset + limit)
                .map(key => Object.freeze({ key, handle: handle(entries.get(key)) }))) };
        });
    }
    // Decoded scalar text in bounded windows, using legacy String(value || '').
    // The generator owns the snapshot operation until exhausted or returned.
    async function* scalarTextWindows(value, { maxBytes = 64 * 1024 * 1024, signal: requestedSignal = signal } = {}) {
        byteBudget(maxBytes); ensureOpen(); check(requestedSignal);
        const ref = reference(value);
        if (ref.kind !== 'scalar') throw new TypeError('Expected scalar handle');
        operations++;
        try {
            if ((await reader.recordInfo(ref.node)).bytes > maxBytes) throw fail('RECORD_READ_BUDGET', 'Scalar text scan budget exceeded');
            const source = { ...reader, readRecord: (key, options) => reader.readRecord(key, { signal: requestedSignal, ...options }) };
            const record = RecordValue.from(source, ref); let deadline = performance.now() + 8;
            if (await record.type() === 'string') {
                for await (const part of recordStringWindows(record)) {
                    ensureOpen(); check(requestedSignal); yield part;
                    if (performance.now() >= deadline) { await new Promise(resolve => setTimeout(resolve, 0)); deadline = performance.now() + 8; }
                }
            } else { ensureOpen(); check(requestedSignal); yield String(await record.native() || ''); }
            ensureOpen(); check(requestedSignal);
        } finally { operations--; }
    }
    async function* scalarChunks(value, options = {}) {
        ensureOpen(); const ref = reference(value);
        if (ref.kind !== 'scalar') throw new TypeError('Expected scalar handle');
        operations++;
        try { for await (const chunk of tree.scalarChunks(ref, options)) { ensureOpen(); yield chunk; } }
        finally { operations--; }
    }
    const project = (writer, value, { inherit = false } = {}) => operation(() => inherit
        ? writer.inherit(reader, reference(value)) : writer.copy(reader, reference(value)));
    async function fork(destination, { inherit = true, writerId = '' } = {}) {
        ensureOpen(); operations++;
        let stage;
        try {
            stage = await destination.createStaging({ expectedHead: reader.head, writerId,
                baseReader: inherit && sanitized && reader.inheritanceDepth < MAX_RECORD_BASE_DEPTH ? reader : undefined });
            ensureOpen(); return stage;
        } catch (failure) {
            if (stage) try { await stage.discard(); } catch (cleanupError) { failure.cleanupError = cleanupError; }
            throw failure;
        } finally { operations--; }
    }
    async function close() {
        if (closed) return;
        if (closing) return closing;
        if (operations) throw fail('RECORD_BUSY', 'Finish snapshot reads before closing');
        closing = (async () => {
            try { await reader.close(); closed = true; collectionIndexes.clear(); }
            finally { closing = null; }
        })();
        return closing;
    }
    return Object.freeze({ head: reader.head, root: rootHandle, field, fields, read, readWithStats, readFields, objectEntries,
        arrayPage, arrayLength, summaryTextPresent, summaryMessageInfo, summaryText, valueInfo, scalarBytes, scalarTextFingerprint, scalarTextWindows, textPreview, textEquals, recordIdentity, collection, scalarChunks, project, fork, close });
}

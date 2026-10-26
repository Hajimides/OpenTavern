import { RecordValue } from './record-value.mjs';
import { recordPlainMessageText, recordSummaryMessageRevision, recordHasText, recordSummaryHasImages } from './record-summary.mjs';
import { createRecordSnapshotDraft } from './record-snapshot-patch.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const budget = max => { if (!Number.isSafeInteger(max) || max < 1) throw new RangeError('Invalid preview read budget'); };

// Read-only handles over the exact patch draft used by persistence. Unchanged
// scalars stay in the pinned source; copies retain their operation-time values.
// The caller owns the original snapshot lease for the preview's entire lifetime.
export async function createRecordSnapshotPreview(snapshot, operations, { signal, maxNodes = 100000, maxMetadataBytes = 2 * 1024 * 1024 } = {}) {
    budget(maxMetadataBytes);
    if (!Number.isSafeInteger(maxNodes) || maxNodes < 1 || maxNodes > 1000000) throw new RangeError('Invalid preview node budget');
    const draft = await createRecordSnapshotDraft(snapshot, operations, { signal, maxNodes, maxMetadataBytes });
    const references = new WeakMap();
    function handle(node) { if (!node) return undefined; const value = Object.freeze({ kind: node.kind }); references.set(value, node); return value; }
    function node(value) { draft.check(); const result = references.get(value); if (!result) throw fail('RECORD_FOREIGN_HANDLE', 'Handle does not belong to this preview'); return result; }
    async function field(value, key) {
        const target = node(value); await draft.expand(target);
        if (target.kind === 'array' && (!Number.isSafeInteger(key) || key < 0 || key >= target.children.length)) return undefined;
        return handle(await draft.child(target, key));
    }
    async function arrayLength(value) { const target = node(value); if (target.kind !== 'array') throw new TypeError('Array required'); await draft.expand(target); return target.children.length; }
    async function arrayPage(value, { offset = 0, limit = 50 } = {}) {
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new RangeError('Invalid preview page');
        const target = node(value), total = await arrayLength(value), items = [];
        for (let i = offset; i < Math.min(total, offset + limit); i++) items.push(handle(await draft.child(target, i)));
        draft.check(); return { items, total, offset };
    }
    async function literalSize(value, maximum) {
        let bytes = 0;
        for await (const chunk of createFullBackupByteStream(value, { signal, chunkBytes: 4096 })) {
            bytes += chunk.byteLength; if (bytes > maximum) throw fail('RECORD_READ_BUDGET', 'Preview value exceeds budget');
        }
        draft.check(); return bytes;
    }
    async function materialize(target, maximum, maxDepth) {
        budget(maximum); draft.check();
        if (!target.dirty && target.handle) return snapshot.readWithStats(target.handle, { maxBytes: maximum, maxDepth });
        if (target.kind === 'scalar') return { value: target.value, bytesRead: await literalSize(target.value, maximum) };
        if (maxDepth < 1) throw fail('RECORD_READ_DEPTH', 'Preview nesting exceeds budget');
        await draft.expand(target);
        let bytesRead = 2;
        if (bytesRead > maximum) throw fail('RECORD_READ_BUDGET', 'Preview container exceeds budget');
        const array = target.kind === 'array', value = array ? [] : {};
        const entries = array ? (async function* () { let index = 0; for await (const child of target.children.values(draft.loadItem)) yield [index++, child]; })() : target.children;
        for await (const [key, child] of entries) {
            bytesRead += array ? 1 : await literalSize(key, maximum - bytesRead) + 2;
            if (bytesRead >= maximum) throw fail('RECORD_READ_BUDGET', 'Preview container exceeds budget');
            const item = await materialize(child, maximum - bytesRead, maxDepth - 1); bytesRead += item.bytesRead;
            Object.defineProperty(value, key, { value: item.value, writable: true, configurable: true, enumerable: true });
        }
        return { value, bytesRead };
    }
    const readWithStats = (value, { maxBytes = 8 * 1024 * 1024, maxDepth = 256 } = {}) => {
        budget(maxBytes); if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 256) throw new RangeError('Invalid preview depth');
        return materialize(node(value), maxBytes, maxDepth);
    };
    const read = async (value, options) => (await readWithStats(value, options)).value;
    async function readFields(value, names, { maxBytes = 128 * 1024, maxDepth = 256 } = {}) {
        budget(maxBytes);
        if (node(value).kind !== 'object' || !Array.isArray(names) || names.length > 200 || names.some(name => typeof name !== 'string')) throw new TypeError('Object and field names required');
        const data = {}, present = []; let bytesRead = 0;
        for (const name of new Set(names)) {
            const selected = await field(value, name); if (!selected) continue;
            if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Preview fields exceed budget');
            const result = await readWithStats(selected, { maxBytes: maxBytes - bytesRead, maxDepth }); bytesRead += result.bytesRead;
            Object.defineProperty(data, name, { value: result.value, enumerable: true, writable: true, configurable: true }); present.push(name);
        }
        draft.check(); return { data, present: Object.freeze(present), bytesRead };
    }
    async function scalarBytes(value) {
        const target = node(value); if (target.kind !== 'scalar') throw new TypeError('Scalar required');
        return target.handle && !target.dirty ? snapshot.scalarBytes(target.handle) : literalSize(target.value, Number.MAX_SAFE_INTEGER);
    }
    async function inspectSummary(value, options = {}, textOnly = false) {
        const { maxBytes = 256 * 1024 * 1024, maxNodes: limit = 10000, signal: requestedSignal = signal } = { ...options };
        budget(maxBytes);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000000) throw new RangeError('Invalid summary node budget');
        const visited = new Set(); let bytesRead = 0, deadline = performance.now() + 8;
        const checkpoint = async () => {
            draft.check(); if (requestedSignal?.aborted) throw new DOMException('Summary preview cancelled', 'AbortError');
            if (performance.now() >= deadline) { await new Promise(resolve => setTimeout(resolve, 0)); deadline = performance.now() + 8; }
        };
        const charge = target => { visited.add(target); if (visited.size > limit) throw fail('RECORD_READ_BUDGET', 'Summary preview node budget exceeded'); };
        const chargeBytes = size => { bytesRead += size; if (bytesRead > maxBytes) throw fail('RECORD_READ_BUDGET', 'Summary preview source budget exceeded'); };
        // RecordValue's streaming text/hash helpers only need this immutable
        // adapter. Containers are expanded as references, never as native bodies.
        class PreviewValue extends RecordValue {
            constructor(target) {
                super({ ref: { node: target, kind: target.kind } }); this.target = target; charge(target);
                this.tree = {
                    scalarChunks: () => this.bytes(),
                    materialize: async () => {
                        await checkpoint();
                        const result = await materialize(target, Math.max(1, maxBytes - bytesRead), 256); chargeBytes(result.bytesRead); return result.value;
                    }
                };
                this.reader = { recordInfo: async () => ({ bytes: await scalarBytes(handle(target)) }) };
            }
            async fields() {
                await checkpoint(); if (this.children) return this.children;
                if (this.kind === 'scalar') return new Map();
                await draft.expand(this.target); const children = new Map();
                const entries = this.kind === 'array' ? (async function* (target) {
                    let index = 0; for await (const child of target.children.values(draft.loadItem)) yield [String(index++), child];
                })(this.target) : this.target.children;
                for await (const [key, child] of entries) { await checkpoint(); children.set(key, new PreviewValue(child)); }
                if (this.kind === 'object') {
                    const indexes = [], names = [];
                    for (const key of children.keys()) {
                        const n = Number(key);
                        (Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === key ? indexes : names).push(key);
                    }
                    indexes.sort((a, b) => Number(a) - Number(b));
                    this.children = new Map(indexes.concat(names).map(key => [key, children.get(key)]));
                } else this.children = children;
                return this.children;
            }
            clone() { return this; } // immutable; summary helpers only read clones
            set() { throw new TypeError('Read-only summary value'); }
            delete() { throw new TypeError('Read-only summary value'); }
            async *bytes() {
                await checkpoint();
                const source = this.target.handle && !this.target.dirty ? snapshot.scalarChunks(this.target.handle, { signal: requestedSignal })
                    : createFullBackupByteStream(this.target.value, { signal: requestedSignal, chunkBytes: 4096 });
                for await (const chunk of source) { chargeBytes(chunk.byteLength); await checkpoint(); yield chunk; }
            }
        }
        await checkpoint(); const record = new PreviewValue(node(value)); let data;
        if (textOnly) data = { hasText: await recordHasText(record, checkpoint) };
        else {
            const hasImages = options.includeImages === false ? undefined : await recordSummaryHasImages(record, checkpoint);
            const hasText = options.includeText === false ? undefined : !hasImages && await recordHasText(await recordPlainMessageText(await record.get('content')), checkpoint);
            const revision = options.includeRevision === true ? await recordSummaryMessageRevision(record, { checkpoint }) : undefined;
            data = { hasImages, hasText, revision };
        }
        await checkpoint(); return Object.freeze({ ...data, bytesRead, nodesRead: visited.size });
    }
    // Unchanged subtrees delegate to the pinned snapshot; planned literals use
    // the same text rules (non-string scalars as String(value || '')).
    const clean = target => !target.dirty && target.handle;
    const literalText = target => typeof target.value === 'string' ? target.value : String(target.value || '');
    async function* scalarTextWindows(value, options = {}) {
        const target = node(value); if (target.kind !== 'scalar') throw new TypeError('Expected scalar handle');
        if (clean(target)) { yield* snapshot.scalarTextWindows(target.handle, { signal, ...options }); return; }
        const maxBytes = options.maxBytes ?? 64 * 1024 * 1024; budget(maxBytes);
        await literalSize(target.value, maxBytes);
        const text = literalText(target);
        for (let i = 0; i < text.length || i === 0; i += 4096) { draft.check(); yield text.slice(i, i + 4096); if (!text.length) break; }
    }
    async function scalarTextFingerprint(value, { prefix = '', edgeCodeUnits = 0, maxBytes = 64 * 1024 * 1024, ...options } = {}) {
        const target = node(value); if (target.kind !== 'scalar') throw new TypeError('Expected scalar handle');
        if (clean(target)) return snapshot.scalarTextFingerprint(target.handle, { prefix, edgeCodeUnits, maxBytes, signal, ...options });
        budget(maxBytes);
        if (typeof prefix !== 'string') throw new TypeError('Fingerprint prefix must be text');
        if (!Number.isInteger(edgeCodeUnits) || edgeCodeUnits < 0 || edgeCodeUnits > 4096) throw new RangeError('Invalid fingerprint edge size');
        const bytesRead = await literalSize(target.value, maxBytes), text = literalText(target);
        let hash = 2166136261;
        for (const part of [prefix, text]) for (let i = 0; i < part.length; i++) hash = Math.imul(hash ^ part.charCodeAt(i), 16777619);
        draft.check();
        return Object.freeze({ hash: (hash >>> 0).toString(16).padStart(8, '0'), bytesRead,
            ...(edgeCodeUnits ? { codeUnits: text.length, head: text.slice(0, edgeCodeUnits), tail: text.slice(-edgeCodeUnits) } : {}) });
    }
    async function objectEntries(value, { maxEntries = 10000, maxBytes = 1024 * 1024 } = {}) {
        budget(maxBytes);
        if (!Number.isSafeInteger(maxEntries) || maxEntries < 0 || maxEntries > 1000000) throw new RangeError('Invalid object entry limit');
        const target = node(value); if (target.kind !== 'object') throw new TypeError('Expected object handle');
        await draft.expand(target);
        const keys = [...target.children.keys()];
        if (keys.length > maxEntries) throw fail('RECORD_READ_BUDGET', 'Object entry limit exceeded');
        let bytesRead = 0; const encoder = new TextEncoder();
        for (const key of keys) { bytesRead += encoder.encode(JSON.stringify(key)).byteLength; if (bytesRead > maxBytes) throw fail('RECORD_READ_BUDGET', 'Object key budget exceeded'); }
        const indexes = [], names = [];
        for (const key of keys) { const n = Number(key); (Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === key ? indexes : names).push(key); }
        indexes.sort((a, b) => Number(a) - Number(b));
        const items = [];
        for (const key of indexes.concat(names)) items.push(Object.freeze({ key, handle: handle(await draft.child(target, key)) }));
        draft.check(); return Object.freeze({ bytesRead, items: Object.freeze(items) });
    }
    const summaryTextPresent = (value, options) => inspectSummary(value, { ...options }, true);
    const summaryMessageInfo = (value, options) => inspectSummary(value, { ...options });
    return Object.freeze({ root: handle(draft.root), field, arrayLength, arrayPage, read, readWithStats, readFields, scalarBytes, summaryTextPresent, summaryMessageInfo,
        scalarTextWindows, scalarTextFingerprint, objectEntries });
}

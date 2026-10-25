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
    return Object.freeze({ root: handle(draft.root), field, arrayLength, arrayPage, read, readWithStats, readFields, scalarBytes });
}

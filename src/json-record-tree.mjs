import { readJsonRecords } from './json-record-reader.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const ROOT = 'json:root';
const indexKey = n => String(n).padStart(16, '0');
const nodeKey = n => `json:${indexKey(n)}`;
const edgeKey = (node, n) => `${node}/edge:${indexKey(n)}`;
const error = code => Object.assign(new Error(code), { code });
function reference(ref) {
    if (!ref || !/^json:\d{16}$/.test(ref.node) || !['object', 'array', 'scalar'].includes(ref.kind)) throw error('RECORD_CORRUPT');
    return ref;
}

// An intermediate JSON record tree: messages and their nested versions/large
// scalar fields are independent nodes. It preserves duplicate-key event order;
// the application migration layer will project these nodes into typed records.
// Completion seals staging but deliberately does not publish unvalidated data.
export async function stageJsonRecordTree(store, source, { expectedHead, writerId, ...options } = {}) {
    const stage = await store.createStaging({ expectedHead, writerId });
    let sequence = 0, records = 0, bytes = 0;
    const nextNode = () => {
        if (!Number.isSafeInteger(++sequence)) throw error('RECORD_SIZE');
        return nodeKey(sequence);
    };
    async function write(key, chunks) {
        const info = await stage.putRecord(key, chunks, { signal: options.signal });
        records++; bytes += info.bytes;
        if (!Number.isSafeInteger(records) || !Number.isSafeInteger(bytes)) throw error('RECORD_SIZE');
    }
    const json = value => createFullBackupByteStream(value, { signal: options.signal });
    try {
        const root = await readJsonRecords(source, {
            beginContainer(kind) { return { kind, node: nextNode(), entries: 0 }; },
            async append(handle, key, child) {
                await write(edgeKey(handle.node, handle.entries), json({ key, child }));
                handle.entries++;
            },
            async endContainer(handle, count) {
                if (count !== handle.entries) throw error('RECORD_CORRUPT');
                await write(handle.node, json({ kind: handle.kind, count }));
                return { node: handle.node, kind: handle.kind };
            },
            async scalar(chunks) {
                const node = nextNode(); await write(node, chunks);
                return { node, kind: 'scalar' };
            }
        }, options);
        await write(ROOT, json({ format: 1, root }));
        await stage.seal({ records, bytes });
        return Object.freeze({ stage, root: Object.freeze(root), records, bytes });
    } catch (failure) {
        try { await stage.discard(); } catch (cleanupError) { failure.cleanupError = cleanupError; }
        throw failure;
    }
}

// A caller chooses which node to load. All reconstruction has an explicit byte
// budget (8 MiB by default), preventing accidental whole-archive materialization.
export function createJsonRecordTreeReader(reader) {
    async function decode(key, budget) {
        const info = await reader.recordInfo(key);
        if (info.bytes > budget.remaining) throw error('RECORD_READ_BUDGET');
        budget.remaining -= info.bytes;
        const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
        const parts = [];
        for await (const chunk of reader.readRecord(key)) parts.push(decoder.decode(chunk, { stream: true }));
        parts.push(decoder.decode());
        try { return JSON.parse(parts.join('')); } catch (_) { throw error('RECORD_CORRUPT'); }
    }
    function budget(maxBytes) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid record read budget');
        return { remaining: maxBytes };
    }
    async function root() {
        const value = await decode(ROOT, budget(4096));
        if (value.format !== 1) throw error('RECORD_CORRUPT');
        return reference(value.root);
    }
    async function metadata(ref) {
        reference(ref);
        if (ref.kind === 'scalar') return { kind: ref.kind };
        const value = await decode(ref.node, budget(4096));
        if (value.kind !== ref.kind || !Number.isSafeInteger(value.count) || value.count < 0) throw error('RECORD_CORRUPT');
        return value;
    }
    async function edge(ref, n, remaining) {
        const value = await decode(edgeKey(ref.node, n), remaining);
        if (ref.kind === 'array' ? value.key !== n : typeof value.key !== 'string') throw error('RECORD_CORRUPT');
        reference(value.child); return value;
    }
    async function* members(ref, { maxKeyBytes = 256 * 1024 * 1024 } = {}) {
        const meta = await metadata(ref);
        if (meta.kind === 'scalar') throw new TypeError('Scalar has no members');
        for (let n = 0; n < meta.count; n++) yield await edge(ref, n, budget(maxKeyBytes));
    }
    async function get(ref, key, options) {
        const meta = await metadata(ref);
        if (meta.kind === 'scalar') throw new TypeError('Scalar has no members');
        if (meta.kind === 'array') {
            if (!Number.isSafeInteger(key) || key < 0 || key >= meta.count) return undefined;
            return (await edge(ref, key, budget(4096))).child;
        }
        // Objects use last-value-wins even for nested duplicate collections. Only
        // edge metadata is read; overwritten messages/body text are never loaded.
        for (let n = meta.count - 1; n >= 0; n--) {
            const entry = await edge(ref, n, budget(options?.maxKeyBytes ?? 256 * 1024 * 1024));
            if (entry.key === key) return entry.child;
        }
        return undefined;
    }
    async function materialize(ref, { maxBytes = 8 * 1024 * 1024, maxDepth = 256 } = {}) {
        const remaining = budget(maxBytes);
        if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) throw new RangeError('Invalid tree read depth');
        async function visit(current, depth) {
            reference(current);
            if (current.kind === 'scalar') return decode(current.node, remaining);
            if (depth >= maxDepth) throw error('RECORD_READ_DEPTH');
            const meta = await metadata(current);
            const result = meta.kind === 'array' ? [] : {};
            for (let n = 0; n < meta.count; n++) {
                const entry = await edge(current, n, remaining);
                const value = await visit(entry.child, depth + 1);
                Object.defineProperty(result, entry.key, { value, enumerable: true, writable: true, configurable: true });
            }
            return result;
        }
        return visit(ref, 0);
    }
    function scalarChunks(ref, options) {
        reference(ref);
        if (ref.kind !== 'scalar') throw new TypeError('Container is not a scalar');
        return reader.readRecord(ref.node, options);
    }
    return Object.freeze({ root, metadata, members, get, materialize, scalarChunks });
}

import { readJsonRecords } from './json-record-reader.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const ROOT = 'json:root';
const OMITTED_KEYS = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot',
    'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
const indexKey = n => String(n).padStart(16, '0');
const nodeKey = n => `json:${indexKey(n)}`;
const edgeKey = (node, n) => `${node}/edge:${indexKey(n)}`;
const error = code => Object.assign(new Error(code), { code });
function reference(ref) {
    if (!ref || !/^json:(?:[a-f0-9-]{36}:)?\d{16}$/.test(ref.node) || !['object', 'array', 'scalar'].includes(ref.kind)) throw error('RECORD_CORRUPT');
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
    const metadataCache = new Map(), rangeCache = new Map();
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
    // Immutable readers can reuse small routing records across a page/full walk.
    // Bound both caches; never cache scalar payloads or an entire array index.
    async function smallRecord(key, cache, limit, remaining = budget(4096)) {
        let cached = cache.get(key);
        if (!cached) {
            if (remaining.remaining < 1) throw error('RECORD_READ_BUDGET');
            const allowance = Math.min(4096, remaining.remaining), local = budget(allowance);
            const value = await decode(key, local);
            cached = { value, bytes: allowance - local.remaining };
            if (cache.size >= limit) cache.delete(cache.keys().next().value);
            cache.set(key, cached);
        }
        if (cached.bytes > remaining.remaining) throw error('RECORD_READ_BUDGET');
        remaining.remaining -= cached.bytes;
        return cached.value;
    }
    function keyBudget(maxKeyBytes) {
        // The scalar/key limit excludes the fixed edge envelope and reference.
        budget(maxKeyBytes);
        if (!Number.isSafeInteger(maxKeyBytes + 4096)) throw new RangeError('Invalid record key budget');
        return budget(maxKeyBytes + 4096);
    }
    async function rootDescriptor() {
        const value = await decode(ROOT, budget(4096));
        if (value.format !== 1) throw error('RECORD_CORRUPT');
        reference(value.root); return value;
    }
    async function root() { return (await rootDescriptor()).root; }
    const isSanitized = async () => (await rootDescriptor()).sanitized === true;
    async function metadata(ref) {
        reference(ref);
        if (ref.kind === 'scalar') return { kind: ref.kind };
        const value = await smallRecord(ref.node, metadataCache, 128);
        if (value.kind !== ref.kind || !Number.isSafeInteger(value.count) || value.count < 0) throw error('RECORD_CORRUPT');
        if (value.layout !== undefined && (value.kind !== 'array' || value.layout !== 'ranges' || !Number.isSafeInteger(value.ranges)
            || value.ranges < 0 || value.ranges > value.count || (value.count === 0) !== (value.ranges === 0))) throw error('RECORD_CORRUPT');
        return Object.freeze(value);
    }
    async function edge(ref, n, remaining) {
        const value = await decode(edgeKey(ref.node, n), remaining);
        if (ref.kind === 'array' ? value.key !== n : typeof value.key !== 'string') throw error('RECORD_CORRUPT');
        reference(value.child); return value;
    }
    async function arrayEdge(ref, key, remaining, depth = 0, meta) {
        if (depth > 256) throw error('RECORD_READ_DEPTH');
        meta ||= await metadata(ref);
        if (!meta.layout) return edge(ref, key, remaining || budget(4096));
        let low = 0, high = meta.ranges - 1;
        while (low <= high) {
            const mid = Math.floor((low + high) / 2), part = await smallRecord(edgeKey(ref.node, mid), rangeCache, 256, remaining);
            reference(part.source);
            if (part.source.kind !== 'array' || !Number.isSafeInteger(part.start) || part.start < 0
                || !Number.isSafeInteger(part.count) || part.count < 1 || !Number.isSafeInteger(part.start + part.count)
                || part.start + part.count > meta.count || !Number.isSafeInteger(part.offset) || part.offset < 0
                || !Number.isSafeInteger(part.offset + part.count)) throw error('RECORD_CORRUPT');
            if (key < part.start) high = mid - 1;
            else if (key >= part.start + part.count) low = mid + 1;
            else {
                const sourceMeta = await metadata(part.source);
                if (part.offset + part.count > sourceMeta.count) throw error('RECORD_CORRUPT');
                const entry = await arrayEdge(part.source, part.offset + key - part.start, remaining, depth + 1, sourceMeta);
                return { key, child: entry.child };
            }
        }
        throw error('RECORD_CORRUPT');
    }
    async function* members(ref, { maxKeyBytes = 256 * 1024 * 1024 } = {}) {
        const meta = await metadata(ref);
        if (meta.kind === 'scalar') throw new TypeError('Scalar has no members');
        for (let n = 0; n < meta.count; n++) yield meta.kind === 'array' ? await arrayEdge(ref, n, undefined, 0, meta)
            : await edge(ref, n, keyBudget(maxKeyBytes));
    }
    async function* properties(ref, options) {
        if (reference(ref).kind !== 'object') throw new TypeError('Expected object');
        // Match Object.keys: last duplicate value, first insertion position;
        // canonical integer-index properties precede other string properties.
        const values = new Map();
        for await (const entry of members(ref, options)) values.set(entry.key, entry.child);
        const indexes = [], names = [];
        for (const key of values.keys()) {
            const n = Number(key);
            if (Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === key) indexes.push(key);
            else names.push(key);
        }
        indexes.sort((a, b) => Number(a) - Number(b));
        for (const key of indexes.concat(names)) yield { key, child: values.get(key) };
    }
    async function get(ref, key, options) {
        const meta = await metadata(ref);
        if (meta.kind === 'scalar') throw new TypeError('Scalar has no members');
        if (meta.kind === 'array') {
            if (!Number.isSafeInteger(key) || key < 0 || key >= meta.count) return undefined;
            return (await arrayEdge(ref, key, undefined, 0, meta)).child;
        }
        // Objects use last-value-wins even for nested duplicate collections. Only
        // edge metadata is read; overwritten messages/body text are never loaded.
        for (let n = meta.count - 1; n >= 0; n--) {
            const entry = await edge(ref, n, keyBudget(options?.maxKeyBytes ?? 256 * 1024 * 1024));
            if (entry.key === key) return entry.child;
        }
        return undefined;
    }
    async function materializeWithStats(ref, { maxBytes = 8 * 1024 * 1024, maxDepth = 256 } = {}) {
        const remaining = budget(maxBytes);
        if (!Number.isSafeInteger(maxDepth) || maxDepth < 1) throw new RangeError('Invalid tree read depth');
        async function visit(current, depth) {
            reference(current);
            if (current.kind === 'scalar') return decode(current.node, remaining);
            if (depth >= maxDepth) throw error('RECORD_READ_DEPTH');
            const meta = await metadata(current);
            const result = meta.kind === 'array' ? [] : {};
            for (let n = 0; n < meta.count; n++) {
                const entry = meta.kind === 'array' ? await arrayEdge(current, n, remaining, 0, meta) : await edge(current, n, remaining);
                const value = await visit(entry.child, depth + 1);
                Object.defineProperty(result, entry.key, { value, enumerable: true, writable: true, configurable: true });
            }
            return result;
        }
        const value = await visit(ref, 0);
        return { value, bytesRead: maxBytes - remaining.remaining };
    }
    async function materialize(ref, options) { return (await materializeWithStats(ref, options)).value; }
    function scalarChunks(ref, options) {
        reference(ref);
        if (ref.kind !== 'scalar') throw new TypeError('Container is not a scalar');
        return reader.readRecord(ref.node, options);
    }
    return Object.freeze({ root, isSanitized, metadata, members, properties, get, materialize, materializeWithStats, scalarChunks });
}


// Creates a projected/merged tree from selected references. Scalar payloads are
// shared, never decoded. All destination nodes receive a generation namespace,
// so two imports whose local node counters coincide cannot alias each other.
export function createJsonRecordTreeWriter(stage, { signal } = {}) {
    let sequence = 0, records = 0, bytes = 0, finished = false, poisoned = false;
    const copies = new Map(), owned = new Map(), sanitizedSources = new Set(), arrayCounts = new Map();
    let operations = 0;
    const own = ref => { owned.set(ref.node, ref.kind); return Object.freeze(ref); };
    const requireOwned = ref => { reference(ref); if (owned.get(ref.node) !== ref.kind) throw error('RECORD_FOREIGN_REFERENCE'); };
    const check = () => {
        if (signal?.aborted) throw new DOMException('Tree write cancelled', 'AbortError');
        if (finished || poisoned) throw error('RECORD_STATE');
    };
    const nextNode = () => {
        check(); if (!Number.isSafeInteger(++sequence)) throw error('RECORD_SIZE');
        return `json:${stage.generationId}:${indexKey(sequence)}`;
    };
    async function account(operation) {
        check();
        try {
            const result = await operation(); records++; bytes += result.bytes;
            if (!Number.isSafeInteger(records) || !Number.isSafeInteger(bytes)) throw error('RECORD_SIZE');
        } catch (e) { poisoned = true; throw e; }
    }
    const write = (key, value) => account(() => stage.putRecord(key,
        createFullBackupByteStream(value, { signal }), { signal }));
    function beginContainer(kind) { return { kind, node: nextNode(), entries: 0 }; }
    async function append(handle, key, child) {
        requireOwned(child);
        await write(edgeKey(handle.node, handle.entries), { key, child }); handle.entries++;
    }
    async function endContainer(handle) {
        await write(handle.node, { kind: handle.kind, count: handle.entries });
        if (handle.kind === 'array') arrayCounts.set(handle.node, handle.entries);
        return own({ node: handle.node, kind: handle.kind });
    }
    async function value(input) {
        check();
        try {
            return await readJsonRecords(createFullBackupByteStream(input, { signal,
                replacer: (key, value) => OMITTED_KEYS.has(key) ? undefined : value }), {
                beginContainer,
                append,
                endContainer,
                async scalar(chunks) {
                    const node = nextNode(); await account(() => stage.putRecord(node, chunks, { signal }));
                    return own({ node, kind: 'scalar' });
                }
            }, { signal });
        } catch (e) { poisoned = true; throw e; }
    }
    async function scalar(chunks) {
        check();
        try {
            return await readJsonRecords(chunks, {
                beginContainer() { throw new TypeError('Expected scalar JSON'); },
                async scalar(bytes) {
                    const node = nextNode(); await account(() => stage.putRecord(node, bytes, { signal }));
                    return own({ node, kind: 'scalar' });
                }
            }, { signal });
        } catch (e) { poisoned = true; throw e; }
    }
    async function object(entries) {
        check();
        try {
            const handle = beginContainer('object');
            for await (const { key, child } of entries) {
                if (typeof key !== 'string') throw new TypeError('Object key must be a string');
                if (OMITTED_KEYS.has(key)) continue;
                await append(handle, key, child);
            }
            return await endContainer(handle);
        } catch (e) { poisoned = true; throw e; }
    }
    async function array(children) {
        check();
        try {
            const handle = beginContainer('array');
            for await (const child of children) await append(handle, handle.entries, child);
            return await endContainer(handle);
        } catch (e) { poisoned = true; throw e; }
    }
    async function arrayRanges(parts) {
        check();
        try {
            const node = nextNode(); let count = 0, ranges = 0;
            for await (const part of parts) {
                requireOwned(part.source);
                if (part.source.kind !== 'array' || !Number.isSafeInteger(part.offset) || part.offset < 0
                    || !Number.isSafeInteger(part.count) || part.count < 1 || !Number.isSafeInteger(part.offset + part.count)
                    || part.offset + part.count > arrayCounts.get(part.source.node)) throw error('RECORD_ARRAY_RANGE');
                if (!Number.isSafeInteger(count + part.count)) throw error('RECORD_SIZE');
                await write(edgeKey(node, ranges++), { start: count, count: part.count, source: part.source, offset: part.offset });
                count += part.count;
            }
            await write(node, { kind: 'array', count, layout: 'ranges', ranges });
            arrayCounts.set(node, count); return own({ node, kind: 'array' });
        } catch (e) { poisoned = true; throw e; }
    }
    async function copy(reader, ref) {
        check(); reference(ref);
        const key = `${reader.generationId}/${ref.node}/${ref.kind}`;
        if (copies.has(key)) return copies.get(key);
        const tree = createJsonRecordTreeReader(reader);
        // Publish memo entries only on completion. Recursion is depth guarded by
        // source metadata; cycles/corruption cannot silently produce dangling refs.
        async function visit(current, depth) {
            check(); reference(current);
            if (depth > 256) throw error('RECORD_READ_DEPTH');
            const memoKey = `${reader.generationId}/${current.node}/${current.kind}`;
            if (copies.has(memoKey)) return copies.get(memoKey);
            let result;
            if (current.kind === 'scalar') {
                const node = nextNode();
                await account(() => stage.copyRecord(reader, current.node, node));
                result = own({ node, kind: 'scalar' });
            } else {
                const handle = beginContainer(current.kind);
                const entries = current.kind === 'object' ? tree.properties(current) : tree.members(current);
                for await (const entry of entries) {
                    if (current.kind === 'object' && OMITTED_KEYS.has(entry.key)) continue;
                    await append(handle, entry.key, await visit(entry.child, depth + 1));
                }
                result = await endContainer(handle);
            }
            copies.set(memoKey, result); return result;
        }
        try { return await visit(ref, 0); }
        catch (e) { poisoned = true; throw e; }
    }
    // Explicitly inherit a subtree from a sanitized, pinned snapshot. Unlike
    // copy(), this does not visit its descendants or duplicate their indexes.
    async function inherit(reader, ref) {
        check(); reference(ref);
        try {
            if (!stage.baseGenerationId || stage.baseGenerationId !== reader.generationId) throw error('RECORD_FOREIGN_REFERENCE');
            const tree = createJsonRecordTreeReader(reader);
            if (!sanitizedSources.has(reader.generationId)) {
                if (!await tree.isSanitized()) throw error('RECORD_UNSANITIZED');
                sanitizedSources.add(reader.generationId);
            }
            await stage.inheritRecord(reader, ref.node);
            const meta = await tree.metadata(ref);
            if (ref.kind === 'array') arrayCounts.set(ref.node, meta.count);
            return own({ ...ref });
        } catch (e) { poisoned = true; throw e; }
    }
    async function finish(root) {
        check(); requireOwned(root);
        if (operations) throw error('RECORD_BUSY');
        try {
            await write(ROOT, { format: 1, root, sanitized: true });
            await stage.seal({ records, bytes }); finished = true;
            return Object.freeze({ root, records, bytes });
        } catch (e) { poisoned = true; throw e; }
    }
    const tracked = fn => async (...args) => { operations++; try { return await fn(...args); } finally { operations--; } };
    return Object.freeze({ value: tracked(value), scalar: tracked(scalar), object: tracked(object), array: tracked(array), arrayRanges: tracked(arrayRanges), copy: tracked(copy), inherit: tracked(inherit), finish });
}

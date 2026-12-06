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
    if (!ref || !/^json:(?:[a-f0-9-]{36}:)?\d{16}(?:~\d+)?$/.test(ref.node) || !['object', 'array', 'scalar'].includes(ref.kind)) throw error('RECORD_CORRUPT');
    return ref;
}

// Small subtrees are stored as one pack record rather than one record per
// value and edge: a snapshot of many short fields (character cards, world
// books) otherwise needs hundreds of thousands of records. Pack `${P}~`
// holds the subtree's scalars and an index of its containers; the generation
// store serves its node `${P}~${n}` and edge `${P}~${n}/edge:…` records from
// it (format in record-generation-store.mjs). Edges inside a pack name
// siblings relatively ('~n') and a pack never refers to records outside it,
// so it is copied as a whole.
// Upper bounds of each value's index bytes beyond its key and scalar bytes,
// for packs under 1 MB.
const PACK_BUDGET = 160 * 1024, PACK_MAX_BYTES = 240 * 1024;
const PACK_NODE_COST = 24, PACK_SCALAR_COST = 20, PACK_EDGE_COST = 12;
// What a caller assembling a pack item may spend (see writer.pack).
export const RECORD_PACK_BUDGET = PACK_BUDGET;
const packOf = node => node.slice(0, node.indexOf('~') + 1);
const textEncoder = new TextEncoder();
function encodePack(root) {
    const nodes = [], edges = [], data = [];
    let offset = 0;
    function add(item) {
        const index = nodes.length;
        if (item.kind === 'scalar') {
            nodes.push([offset, item.bytes.byteLength]); data.push(item.bytes); offset += item.bytes.byteLength;
            return index;
        }
        const start = edges.length;
        nodes.push([item.kind === 'object' ? 1 : 2, start, item.entries.length]);
        for (let n = 0; n < item.entries.length; n++) edges.push(null);
        item.entries.forEach(({ key, child }, n) => { edges[start + n] = [key, add(child)]; });
        return index;
    }
    add(root);
    const header = textEncoder.encode(JSON.stringify({ v: 1, n: nodes, e: edges }));
    const pack = new Uint8Array(4 + header.byteLength + offset);
    new DataView(pack.buffer).setUint32(0, header.byteLength, true);
    pack.set(header, 4); offset = 4 + header.byteLength;
    for (const bytes of data) { pack.set(bytes, offset); offset += bytes.byteLength; }
    return pack;
}
// A readJsonRecords sink that holds each subtree in memory while it fits a
// pack. A container that outgrows the budget, or holds a child that is
// already a record, is written as ordinary records; its small children then
// become packs (or, alone, plain scalar records). put(key, chunks) writes a
// record; done(root) turns the returned value into a reference.
function packingSink({ nextNode, put, owned = ref => ref }) {
    async function materialize(item) {
        if (!item.pending) return item;
        const node = nextNode();
        if (item.kind === 'scalar') { await put(node, [item.bytes]); return owned({ node, kind: 'scalar' }); }
        await put(node + '~', [encodePack(item)]);
        return owned({ node: node + '~0', kind: item.kind }, item.entries.length);
    }
    async function writeEdge(handle, key, child) {
        const ref = await materialize(child);
        await put(edgeKey(handle.node, handle.count++), [textEncoder.encode(JSON.stringify({ key, child: ref }))]);
    }
    async function spill(handle) {
        handle.node = nextNode(); handle.count = 0;
        const entries = handle.entries; handle.entries = null;
        for (const { key, child } of entries) await writeEdge(handle, key, child);
    }
    return {
        beginContainer(kind) { return { kind, entries: [], size: PACK_NODE_COST, node: null, count: 0 }; },
        async append(handle, key, child) {
            if (handle.node) { await writeEdge(handle, key, child); return; }
            handle.entries.push({ key, child });
            handle.size += PACK_EDGE_COST + textEncoder.encode(JSON.stringify(key)).byteLength + (child.pending ? child.size : PACK_BUDGET);
            if (handle.size > PACK_BUDGET) await spill(handle);
        },
        async endContainer(handle, count) {
            if (!handle.node) {
                if (count !== handle.entries.length) throw error('RECORD_CORRUPT');
                return { pending: true, kind: handle.kind, entries: handle.entries, size: handle.size };
            }
            if (count !== handle.count) throw error('RECORD_CORRUPT');
            await put(handle.node, [textEncoder.encode(JSON.stringify({ kind: handle.kind, count }))]);
            return owned({ node: handle.node, kind: handle.kind }, count);
        },
        async scalar(chunks) {
            const parts = []; let bytes = 0;
            const iterator = chunks[Symbol.asyncIterator]();
            for (;;) {
                const next = await iterator.next();
                if (next.done) break;
                parts.push(next.value); bytes += next.value.byteLength;
                if (bytes + PACK_SCALAR_COST > PACK_BUDGET) {
                    const node = nextNode();
                    await put(node, (async function* () { yield* parts; yield* { [Symbol.asyncIterator]: () => iterator }; })());
                    return owned({ node, kind: 'scalar' });
                }
            }
            const value = new Uint8Array(bytes); let offset = 0;
            for (const part of parts) { value.set(part, offset); offset += part.byteLength; }
            return { pending: true, kind: 'scalar', bytes: value, size: bytes + PACK_SCALAR_COST };
        },
        done: materialize
    };
}

// An intermediate JSON record tree: messages and their nested versions/large
// scalar fields are independent nodes. It preserves duplicate-key event order;
// the application migration layer will project these nodes into typed records.
// Completion seals staging but deliberately does not publish unvalidated data.
// sanitized: the caller already removed OMITTED_KEYS from the source, so the
// tree may be copied and inherited as written. onProgress({ records, bytes })
// is called every 512 records written.
export async function stageJsonRecordTree(store, source, { expectedHead, writerId, sanitized = false, onProgress, ...options } = {}) {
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
        if (onProgress && records % 512 === 0) try { onProgress({ records, bytes }); } catch (_) {}
    }
    const json = value => createFullBackupByteStream(value, { signal: options.signal });
    try {
        const sink = packingSink({ nextNode, put: write });
        const root = await sink.done(await readJsonRecords(source, sink, options));
        await write(ROOT, json(sanitized === true ? { format: 1, root, sanitized: true } : { format: 1, root }));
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
        const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
        const parts = [];
        // The store checks the sealed length during the same lookup that reads
        // the first chunk. A separate recordInfo call doubled cold small reads
        // and decoded every packed member twice. Count bytes here as well for
        // reader adapters that do not implement the optional budget.
        for await (const chunk of reader.readRecord(key, { maxBytes: budget.remaining })) {
            if (chunk.byteLength > budget.remaining) throw error('RECORD_READ_BUDGET');
            budget.remaining -= chunk.byteLength;
            parts.push(decoder.decode(chunk, { stream: true }));
        }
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
        // Inside a pack, a child is named relative to the pack.
        if (typeof value.child?.node === 'string' && value.child.node.startsWith('~')) {
            if (!ref.node.includes('~')) throw error('RECORD_CORRUPT');
            value.child = { ...value.child, node: packOf(ref.node) + value.child.node.slice(1) };
        }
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
            const sink = packingSink({ nextNode, put: (key, chunks) => account(() => stage.putRecord(key, chunks, { signal })),
                owned(ref, count) { if (ref.kind === 'array') arrayCounts.set(ref.node, count); return own(ref); } });
            return await sink.done(await readJsonRecords(createFullBackupByteStream(input, { signal,
                replacer: (key, value) => OMITTED_KEYS.has(key) ? undefined : value }), sink, { signal }));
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
    const sanitizedTrees = new Map();
    async function sanitized(reader, tree) {
        if (!sanitizedTrees.has(reader.generationId)) sanitizedTrees.set(reader.generationId, await tree.isSanitized());
        return sanitizedTrees.get(reader.generationId);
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
            if (current.node.includes('~') && await sanitized(reader, tree)) {
                // A pack is self-contained: copy it whole and keep the member.
                const source = packOf(current.node), packMemo = `${reader.generationId}/${source}`;
                let target = copies.get(packMemo);
                if (!target) {
                    target = nextNode() + '~';
                    await account(() => stage.copyRecord(reader, source, target));
                    copies.set(packMemo, target);
                }
                result = own({ node: target + current.node.slice(source.length), kind: current.kind });
                if (current.kind === 'array') arrayCounts.set(result.node, (await tree.metadata(current)).count);
            } else if (current.node.includes('~')) {
                // An unsanitized pack (a staged import) may hold unsafe keys:
                // its subtree becomes a new pack without them.
                async function load(ref) {
                    check();
                    if (ref.kind === 'scalar') {
                        const parts = []; let length = 0;
                        for await (const chunk of reader.readRecord(ref.node, { signal })) { parts.push(chunk); length += chunk.byteLength; }
                        const bytes = new Uint8Array(length); let offset = 0;
                        for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
                        return { kind: 'scalar', bytes };
                    }
                    const entries = [];
                    for await (const entry of ref.kind === 'object' ? tree.properties(ref) : tree.members(ref)) {
                        if (ref.kind === 'object' && OMITTED_KEYS.has(entry.key)) continue;
                        entries.push({ key: ref.kind === 'array' ? entries.length : entry.key, child: await load(entry.child) });
                    }
                    return { kind: ref.kind, entries };
                }
                const item = await load(current), node = nextNode();
                if (item.kind === 'scalar') {
                    await account(() => stage.putRecord(node, [item.bytes], { signal }));
                    result = own({ node, kind: 'scalar' });
                } else {
                    await account(() => stage.putRecord(node + '~', [encodePack(item)], { signal }));
                    result = own({ node: node + '~0', kind: item.kind });
                    if (item.kind === 'array') arrayCounts.set(result.node, item.entries.length);
                }
            } else if (current.kind === 'scalar') {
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
    // Writes an in-memory subtree as one pack: { kind: 'scalar', bytes } with
    // raw JSON bytes, or { kind, entries: [{ key, child }] }. Returns null
    // when the pack would be too large; the caller then writes records.
    async function pack(item) {
        check();
        try {
            (function validate(value, depth) {
                if (depth > 256) throw error('RECORD_READ_DEPTH');
                if (value?.kind === 'scalar') { if (!(value.bytes instanceof Uint8Array) || !value.bytes.byteLength) throw new TypeError('Expected scalar JSON bytes'); return; }
                if (!['object', 'array'].includes(value?.kind) || !Array.isArray(value.entries)) throw new TypeError('Expected a pack item');
                value.entries.forEach(({ key, child }, n) => {
                    if (value.kind === 'array' ? key !== n : typeof key !== 'string' || OMITTED_KEYS.has(key)) throw new TypeError('Invalid pack item key');
                    validate(child, depth + 1);
                });
            })(item, 0);
            const bytes = encodePack(item);
            if (bytes.byteLength > PACK_MAX_BYTES) return null;
            const node = nextNode();
            await account(() => stage.putRecord(node + '~', [bytes], { signal }));
            const ref = own({ node: node + '~0', kind: item.kind });
            if (item.kind === 'array') arrayCounts.set(ref.node, item.entries.length);
            return ref;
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
    return Object.freeze({ value: tracked(value), scalar: tracked(scalar), object: tracked(object), array: tracked(array), arrayRanges: tracked(arrayRanges), copy: tracked(copy), inherit: tracked(inherit), pack: tracked(pack), finish });
}

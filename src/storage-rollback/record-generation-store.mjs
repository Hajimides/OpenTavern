// P5 storage primitive. Explicit database name: importing this module never
// upgrades the application's legacy database. No whole-record read API exists.
export const RECORD_CHUNK_BYTES = 240 * 1024;
const LOOKUP_CACHE_ENTRIES = 32768, CACHED_CHUNK_BYTES = 64 * 1024, CHUNK_CACHE_BYTES = 8 * 1024 * 1024;
export const MAX_RECORD_BASE_DEPTH = 16;
// A record at most this long is staged in a batch; batches are bounded by
// both record count and bytes.
const SMALL_RECORD_BYTES = RECORD_CHUNK_BYTES, BATCH_RECORDS = 1024, BATCH_BYTES = 4 * 1024 * 1024;
const BLOOM_WORDS = 64;
function bloomBits(key) {
    let hash = 2166136261;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
    return [hash >>> 0 & 2047, (Math.imul(hash ^ hash >>> 16, 0x85ebca6b) >>> 0) & 2047];
}
function addBloom(gen, key) {
    if (!gen.keyBloom) return;
    for (const bit of bloomBits(key)) gen.keyBloom[bit >>> 5] |= 1 << (bit & 31);
}
function mayOwn(gen, key) {
    if (!gen.keyBloom) return true;
    if (!(gen.keyBloom instanceof Uint32Array) || gen.keyBloom.length !== BLOOM_WORDS) throw failure('RECORD_CORRUPT', 'Invalid key filter');
    return bloomBits(key).every(bit => (gen.keyBloom[bit >>> 5] & (1 << (bit & 31))) !== 0);
}
// A pack is one record holding a small JSON subtree (written by
// json-record-tree.mjs). Members `${P}~${n}` (node n) and `${P}~${n}/edge:…`
// live in pack record `${P}~`, so readers ask for them by key as for any
// record. Payload: u32 LE header length, UTF-8 JSON header {"v":1,"n":
// nodes,"e":edges}, then the scalars' bytes. A node is [offset, length] (a
// scalar) or [1 object | 2 array, first edge, count]; an edge is [key, node].
// Node and edge records are the JSON a tree writer would have stored.
export const RECORD_PACK_MAX_BYTES = RECORD_CHUNK_BYTES;
const PACK_MEMBER = /^(json:(?:[a-f0-9-]{36}:)?\d{16}~)(\d+)(?:\/edge:(\d{16}))?$/;
const packEncoder = new TextEncoder();
function packMember(key) {
    const match = PACK_MEMBER.exec(key);
    return match && { packKey: match[1], node: Number(match[2]), edge: match[3] === undefined ? null : Number(match[3]), rel: key.slice(match[1].length) };
}
function readPackIndex(bytes) {
    const corrupt = () => failure('RECORD_CORRUPT', 'Invalid record pack');
    if (bytes.byteLength < 4) throw corrupt();
    const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true), start = 4 + length;
    if (start > bytes.byteLength) throw corrupt();
    let header;
    try { header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, start))); } catch (_) { throw corrupt(); }
    if (header?.v !== 1 || !Array.isArray(header.n) || !Array.isArray(header.e)) throw corrupt();
    return { nodes: header.n, edges: header.e, start };
}
// The member's bytes, a fresh copy; null when the pack has no such member.
function packMemberBytes(index, data, member) {
    const corrupt = () => failure('RECORD_CORRUPT', 'Invalid record pack');
    const kindOf = node => !Array.isArray(node) ? null : node.length === 2 ? 'scalar' : node.length === 3 && node[0] === 1 ? 'object'
        : node.length === 3 && node[0] === 2 ? 'array' : null;
    const node = index.nodes[member.node], kind = kindOf(node);
    if (!kind) return null;
    if (kind === 'scalar') {
        const [offset, size] = node;
        if (member.edge !== null) return null;
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || index.start + offset + size > data.byteLength) throw corrupt();
        return data.slice(index.start + offset, index.start + offset + size);
    }
    const [, first, count] = node;
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count) || first < 0 || count < 0 || first + count > index.edges.length) throw corrupt();
    if (member.edge === null) return packEncoder.encode(JSON.stringify({ kind, count }));
    if (member.edge >= count) return null;
    const edge = index.edges[first + member.edge], [key, child] = Array.isArray(edge) ? edge : [];
    const childKind = Number.isSafeInteger(child) && child >= 0 ? kindOf(index.nodes[child]) : null;
    if (!childKind || (kind === 'array' ? key !== member.edge : typeof key !== 'string')) throw corrupt();
    return packEncoder.encode(JSON.stringify({ key, child: { node: '~' + child, kind: childKind } }));
}
const TABLES = ['control', 'generations', 'entries', 'payloads', 'chunks', 'readers'];
// Called only inside an explicitly owned versionchange transaction. The snapshot
// migration adapter reuses these tables in schema 3 alongside legacy snapshots.
export function createRecordGenerationTables(db) {
    for (const table of TABLES) if (!db.objectStoreNames.contains(table)) db.createObjectStore(table);
}
const ACTIVE = 'active', ORPHAN_SCAN = 'orphanScan';
const FORMAT = 1;
function id() {
    const c = globalThis.crypto;
    if (typeof c?.randomUUID === 'function') return c.randomUUID();
    const bytes = new Uint8Array(16);
    if (typeof c?.getRandomValues === 'function') c.getRandomValues(bytes);
    else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const failure = (code, message) => Object.assign(new Error(message), { code });
const sameHead = (a, b) => a === null && b === null || !!(a && b &&
    a.generationId === b.generationId && a.revision === b.revision && a.commitId === b.commitId);
const safeAdd = (a, b) => {
    const sum = a + b;
    if (!Number.isSafeInteger(sum) || sum < 0) throw failure('RECORD_SIZE', 'Record size exceeds safe integer range');
    return sum;
};
function keyCheck(key) {
    if (typeof key !== 'string' || !key.length || key.length > 4096) {
        throw failure('RECORD_KEY', 'Record keys must be nonempty strings of at most 4096 code units');
    }
}
function abortCheck(signal) {
    if (signal?.aborted) throw new DOMException('Record operation cancelled', 'AbortError');
}
function request(req) {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
// Only IDB requests are awaited inside work. All file IO, generators and user
// decisions run outside this short transaction; success waits for oncomplete.
function transaction(db, tables, mode, work) {
    return new Promise((resolve, reject) => {
        let tx, result, cause;
        try {
            tx = db.transaction(tables, mode);
            tx.oncomplete = () => resolve(result);
            tx.onabort = tx.onerror = () => reject(cause || tx.error || failure('RECORD_TX', 'Record transaction aborted'));
            const stores = Object.fromEntries(tables.map(name => [name, tx.objectStore(name)]));
            Promise.resolve(work(stores)).then(value => { result = value; }, error => {
                cause = error;
                try { tx.abort(); } catch (_) { reject(error); }
            });
        } catch (error) {
            if (tx) { try { tx.abort(); } catch (_) {} }
            reject(error);
        }
    });
}
const range = prefix => IDBKeyRange.bound([prefix], [prefix, []]);
async function getGeneration(stores, generationId, token, status) {
    const generation = await request(stores.generations.get(generationId));
    if (!generation || generation.format !== FORMAT || generation.token !== token || generation.status !== status) {
        throw failure('RECORD_STATE', 'Generation is unavailable or not writable');
    }
    return generation;
}
async function generationChain(s, generationId) {
    const chain = [], seen = new Set();
    while (generationId) {
        if (seen.has(generationId) || chain.length > MAX_RECORD_BASE_DEPTH) throw failure('RECORD_CORRUPT', 'Invalid generation ancestry');
        seen.add(generationId);
        const gen = await request(s.generations.get(generationId));
        if (!gen || gen.format !== FORMAT || (chain.length ? gen.status !== 'published' : !['published', 'ready'].includes(gen.status))) {
            throw failure('RECORD_CORRUPT', 'Generation ancestor is unavailable');
        }
        chain.push(gen); generationId = gen.baseGenerationId;
    }
    return chain;
}
async function inheritedEntry(s, chain, key) {
    for (const gen of chain) {
        if (!mayOwn(gen, key)) continue;
        const entry = await request(s.entries.get([gen.generationId, key]));
        if (entry) return entry;
    }
    return undefined;
}

export const recordOwnerLockName = (databaseName, ownerId) => 'opentavern-record-owner:' + JSON.stringify([databaseName, ownerId]);

export async function openRecordGenerationStore({ databaseName, version = 1, owner, readCache } = {}) {
    if (!databaseName || typeof databaseName !== 'string') throw new TypeError('Explicit record database name required');
    // Schema integration with OpenTavernSnapshotDB belongs to the migration adapter.
    if (databaseName === 'OpenTavernSnapshotDB') throw new TypeError('Legacy database requires the migration adapter');
    const db = await new Promise((resolve, reject) => {
        let abandoned = false;
        const req = indexedDB.open(databaseName, version);
        req.onupgradeneeded = () => {
            if (abandoned) { req.transaction.abort(); return; }
            createRecordGenerationTables(req.result);
        };
        req.onsuccess = () => { if (abandoned) req.result.close(); else resolve(req.result); };
        req.onerror = () => reject(req.error);
        req.onblocked = () => { abandoned = true; reject(failure('RECORD_BLOCKED', 'Record database upgrade blocked')); };
    });
    db.onversionchange = () => db.close();
    return connectRecordGenerationStore(db, { owner, readCache });
}

// The caller owns schema/version selection. This never opens or upgrades a DB;
// close() transfers through to this connection, so callers must not reuse it.
// readCache sets the shared read budgets; zero disables that cache.
export function connectRecordGenerationStore(db, { owner, readCache = {} } = {}) {
    if (!db || TABLES.some(table => !db.objectStoreNames.contains(table))) throw new TypeError('Record tables are not initialized');
    const { lookupEntries = LOOKUP_CACHE_ENTRIES, chunkBytes = CHUNK_CACHE_BYTES } = readCache;
    if (![lookupEntries, chunkBytes].every(value => Number.isSafeInteger(value) && value >= 0)) throw new TypeError('Invalid read cache budget');
    const tx = (tables, mode, work) => owner ? owner.run(() => transaction(db, tables, mode, work)) : transaction(db, tables, mode, work);
    const readHead = () => tx(['control'], 'readonly', async s => (await request(s.control.get(ACTIVE))) || null);
    // A published or sealed generation's entries and a sealed payload's
    // chunks never change, so every reader on this connection shares key
    // lookups and small single-chunk payloads; callers get their own copy of
    // a cached chunk. Generation ids are never reused.
    const sharedLookups = new Map(), sharedChunks = new Map(), packDirectories = new Map();
    let sharedChunkBytes = 0;
    function packIndex(payloadId, bytes) {
        let index = packDirectories.get(payloadId);
        if (index) { packDirectories.delete(payloadId); packDirectories.set(payloadId, index); return index; }
        index = readPackIndex(bytes); packDirectories.set(payloadId, index);
        if (packDirectories.size > 32) packDirectories.delete(packDirectories.keys().next().value);
        return index;
    }
    // A pack's single sealed chunk; members are copied slices of it. The
    // cached chunk itself is not copied per member, and never handed out.
    async function packData(payloadId, chunks, bytes, s) {
        if (chunks !== 1 || bytes > RECORD_PACK_MAX_BYTES) throw failure('RECORD_CORRUPT', 'Invalid record pack');
        let chunk = sharedChunks.get(payloadId);
        if (chunk) {
            if (payloadId !== recentPack) { sharedChunks.delete(payloadId); sharedChunks.set(payloadId, chunk); recentPack = payloadId; }
            return chunk;
        }
        chunk = await (s ? request(s.chunks.get([payloadId, 0])) : tx(['chunks'], 'readonly', t => request(t.chunks.get([payloadId, 0]))));
        if (!(chunk instanceof Uint8Array) || chunk.byteLength !== bytes) throw failure('RECORD_CORRUPT', 'Record chunk missing or invalid');
        rememberChunk(payloadId, chunk, RECORD_PACK_MAX_BYTES);
        return chunk;
    }
    async function packSlice(s, entry, member) {
        const payload = entry && await request(s.payloads.get(entry.payloadId));
        if (!payload?.sealed || !payload.refs) throw failure('RECORD_MISSING', 'Record missing');
        const data = await packData(entry.payloadId, payload.chunks, payload.bytes, s);
        const bytes = packMemberBytes(packIndex(entry.payloadId, data), data, member);
        if (!bytes) throw failure('RECORD_MISSING', 'Record missing');
        return bytes;
    }
    // Pack members are read in runs from one pack: re-touching the entry that
    // is already the most recent would only churn the maps.
    let recentLookup, recentPack;
    function rememberLookup(cacheKey, meta) {
        if (cacheKey === recentLookup && sharedLookups.get(cacheKey) === meta) return;
        sharedLookups.delete(cacheKey); sharedLookups.set(cacheKey, meta); recentLookup = cacheKey;
        while (sharedLookups.size > lookupEntries) sharedLookups.delete(sharedLookups.keys().next().value);
    }
    function cachedChunk(payloadId) {
        const chunk = sharedChunks.get(payloadId);
        if (!chunk) return undefined;
        sharedChunks.delete(payloadId); sharedChunks.set(payloadId, chunk);
        return chunk.slice();
    }
    // Packs may be larger than other cached chunks: their members are read
    // one by one.
    function rememberChunk(payloadId, chunk, limit = CACHED_CHUNK_BYTES, copy = true) {
        if (sharedChunks.has(payloadId) || chunk.byteLength > limit || chunk.byteLength > chunkBytes) return;
        sharedChunks.set(payloadId, copy ? chunk.slice() : chunk); sharedChunkBytes += chunk.byteLength;
        while (sharedChunkBytes > chunkBytes && sharedChunks.size) {
            const [oldest, old] = sharedChunks.entries().next().value;
            sharedChunks.delete(oldest); sharedChunkBytes -= old.byteLength;
        }
    }

    async function createStaging({ expectedHead, writerId = '', baseReader } = {}) {
        if (expectedHead === undefined) throw new TypeError('Observed head required, including null for an empty store');
        const generationId = id(), token = id();
        const expected = expectedHead === null ? null : structuredClone(expectedHead);
        let baseGenerationId = null, inheritanceDepth = 0;
        await tx(['control', 'generations', 'readers'], 'readwrite', async s => {
            if (!sameHead(expected, (await request(s.control.get(ACTIVE))) || null)) throw failure('STORAGE_CONFLICT', 'Storage revision changed');
            if (baseReader) {
                const pin = await request(s.readers.get(baseReader.readerId));
                const base = pin && await request(s.generations.get(pin.generationId));
                if (!base || pin.generationId !== baseReader.generationId || base.status !== 'published' || !sameHead(base.head, expected)) {
                    throw failure('RECORD_READER', 'Inheritance requires the observed published generation and a live reader');
                }
                inheritanceDepth = (await generationChain(s, base.generationId)).length;
                if (inheritanceDepth > MAX_RECORD_BASE_DEPTH) throw failure('RECORD_BASE_DEPTH', 'Compact the snapshot before extending its ancestry');
                baseGenerationId = base.generationId;
                base.dependents = safeAdd(base.dependents || 0, 1);
                await request(s.generations.put(base, baseGenerationId));
            }
            await request(s.generations.add({ format: FORMAT, generationId, token, status: 'staging',
                expectedHead: expected, writerId, records: 0, bytes: 0, incomplete: 0, createdAt: Date.now(),
                baseGenerationId, inheritanceDepth, dependents: 0, ownerId: owner?.id || null,
                keyBloom: baseGenerationId ? new Uint32Array(BLOOM_WORDS) : null }, generationId));
        });
        const sourceChains = new Map();
        async function pinnedChain(s, reader) {
            const pin = await request(s.readers.get(reader.readerId));
            if (!pin || pin.generationId !== reader.generationId) throw failure('RECORD_READER', 'Reader has been released');
            if (!sourceChains.has(pin.generationId)) sourceChains.set(pin.generationId, await generationChain(s, pin.generationId));
            return sourceChains.get(pin.generationId);
        }
        async function failStage() {
            writable = false;
            await tx(['generations'], 'readwrite', async s => {
                const gen = await request(s.generations.get(generationId));
                if (gen?.token === token && gen.status === 'staging') {
                    gen.status = 'failed'; await request(s.generations.put(gen, generationId));
                }
            });
        }
        // Small records wait in a bounded batch and are written together in
        // one transaction, already sealed: a snapshot with many short fields
        // otherwise costs three transactions per value. A batch failure fails
        // the stage at the next write or at seal; seal writes the last batch.
        let batch = [], batchBytes = 0, flushing = Promise.resolve(), writable = true;
        function flushBatch() {
            const items = batch; batch = []; batchBytes = 0;
            if (!items.length) return flushing;
            const run = flushing.then(() => tx(['generations', 'entries', 'payloads', 'chunks', 'readers'], 'readwrite', async s => {
                const gen = await getGeneration(s, generationId, token, 'staging');
                const writes = [];
                let bytes = gen.bytes;
                // A copy shares its source payload while that source is still
                // pinned by a live reader.
                const copied = new Map(), pins = new Map();
                for (const item of items) if (item.copy) {
                    copied.set(item.copy.payloadId, (copied.get(item.copy.payloadId) || 0) + 1);
                    pins.set(item.copy.readerId, item.copy.generationId);
                }
                for (const [readerId, pinned] of pins) {
                    if ((await request(s.readers.get(readerId)))?.generationId !== pinned) throw failure('RECORD_READER', 'Reader has been released');
                }
                const shared = new Map();
                for (const [payloadId, count] of copied) {
                    const payload = await request(s.payloads.get(payloadId));
                    if (!payload?.sealed || !payload.refs) throw failure('RECORD_MISSING', 'Source record missing');
                    payload.refs = safeAdd(payload.refs, count); shared.set(payloadId, payload.bytes);
                    writes.push(request(s.payloads.put(payload, payloadId)));
                }
                for (const item of items) {
                    // add, not put: duplicate keys must never leak payload references.
                    if (item.copy) {
                        writes.push(request(s.entries.add({ payloadId: item.copy.payloadId }, [generationId, item.key])));
                        addBloom(gen, item.key); bytes = safeAdd(bytes, shared.get(item.copy.payloadId));
                        continue;
                    }
                    writes.push(request(s.entries.add({ payloadId: item.payloadId }, [generationId, item.key])));
                    writes.push(request(s.payloads.add({ sealed: true, refs: 1, chunks: item.bytes ? 1 : 0, bytes: item.bytes }, item.payloadId)));
                    if (item.bytes) writes.push(request(s.chunks.add(item.chunk, [item.payloadId, 0])));
                    addBloom(gen, item.key); bytes = safeAdd(bytes, item.bytes);
                }
                gen.records = safeAdd(gen.records, items.length); gen.bytes = bytes;
                writes.push(request(s.generations.put(gen, generationId)));
                await Promise.all(writes);
            })).catch(async error => {
                try { await failStage(); } catch (_) {}
                throw error;
            });
            // Later calls see the failed stage itself (RECORD_STATE).
            flushing = run.catch(() => {});
            return run;
        }
        // Reads at most SMALL_RECORD_BYTES ahead; a longer source keeps
        // streaming after what was read.
        async function readSmall(source, signal) {
            const iterator = source[Symbol.asyncIterator] ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();
            const parts = []; let bytes = 0;
            for (;;) {
                const next = await iterator.next();
                if (next.done) break;
                abortCheck(signal);
                const chunk = next.value;
                if (!(chunk instanceof Uint8Array) || !chunk.byteLength || chunk.byteLength > RECORD_CHUNK_BYTES) {
                    throw failure('RECORD_CHUNK', 'Expected a nonempty bounded Uint8Array chunk');
                }
                parts.push(chunk.slice()); bytes += chunk.byteLength;
                if (bytes > SMALL_RECORD_BYTES) {
                    return { large: { async *[Symbol.asyncIterator]() { yield* parts; yield* { [Symbol.asyncIterator]: () => iterator }; } } };
                }
            }
            const chunk = parts.length === 1 ? parts[0] : new Uint8Array(bytes);
            if (parts.length !== 1) { let offset = 0; for (const part of parts) { chunk.set(part, offset); offset += part.byteLength; } }
            return { chunk, bytes };
        }
        async function putRecord(key, source, { signal } = {}) {
            let payloadId;
            try {
                keyCheck(key); abortCheck(signal);
                const small = await readSmall(source, signal);
                abortCheck(signal);
                if (!small.large) {
                    // Batched records are checked here, not in a transaction:
                    // a closed owner or a finished stage takes no more input.
                    if (owner) await owner.run(() => undefined);
                    if (!writable) throw failure('RECORD_STATE', 'Generation is unavailable or not writable');
                    batch.push({ key, payloadId: id(), chunk: small.chunk, bytes: small.bytes });
                    batchBytes += small.bytes;
                    if (batch.length >= BATCH_RECORDS || batchBytes >= BATCH_BYTES) await flushBatch();
                    return { chunks: small.bytes ? 1 : 0, bytes: small.bytes };
                }
                source = small.large;
                await flushBatch();
                payloadId = id();
                await tx(['generations', 'entries', 'payloads'], 'readwrite', async s => {
                    const gen = await getGeneration(s, generationId, token, 'staging');
                    // add, not put: duplicate keys must never leak payload references.
                    await request(s.entries.add({ payloadId }, [generationId, key]));
                    await request(s.payloads.add({ sealed: false, refs: 1, chunks: 0, bytes: 0 }, payloadId));
                    gen.records = safeAdd(gen.records, 1); gen.incomplete = safeAdd(gen.incomplete, 1);
                    addBloom(gen, key);
                    await request(s.generations.put(gen, generationId));
                });
                let sequence = 0, bytes = 0;
                for await (const chunk of source) {
                    abortCheck(signal);
                    if (!(chunk instanceof Uint8Array) || !chunk.byteLength || chunk.byteLength > RECORD_CHUNK_BYTES) {
                        throw failure('RECORD_CHUNK', 'Expected a nonempty bounded Uint8Array chunk');
                    }
                    // Own the buffer before an awaited transaction lets the producer mutate it.
                    const owned = chunk.slice();
                    const nextBytes = safeAdd(bytes, owned.byteLength);
                    await tx(['generations', 'payloads', 'chunks'], 'readwrite', async s => {
                        const gen = await getGeneration(s, generationId, token, 'staging');
                        const payload = await request(s.payloads.get(payloadId));
                        if (!payload || payload.sealed || payload.chunks !== sequence || payload.bytes !== bytes) {
                            throw failure('RECORD_STATE', 'Record append sequence mismatch');
                        }
                        await request(s.chunks.add(owned, [payloadId, sequence]));
                        payload.chunks = safeAdd(sequence, 1); payload.bytes = nextBytes;
                        gen.bytes = safeAdd(gen.bytes, owned.byteLength);
                        await request(s.payloads.put(payload, payloadId));
                        await request(s.generations.put(gen, generationId));
                    });
                    bytes = nextBytes; sequence++;
                }
                abortCheck(signal);
                await tx(['generations', 'payloads'], 'readwrite', async s => {
                    const gen = await getGeneration(s, generationId, token, 'staging');
                    const payload = await request(s.payloads.get(payloadId));
                    if (!payload || payload.sealed || payload.chunks !== sequence || payload.bytes !== bytes) {
                        throw failure('RECORD_STATE', 'Record completion mismatch');
                    }
                    payload.sealed = true; gen.incomplete--;
                    await request(s.payloads.put(payload, payloadId));
                    await request(s.generations.put(gen, generationId));
                });
                return { chunks: sequence, bytes };
            } catch (error) {
                // Preserve the original IO/abort error if marking fails (e.g. quota).
                try { await failStage(); } catch (_) {}
                throw error;
            }
        }
        async function copyRecord(reader, sourceKey, destinationKey = sourceKey) {
            keyCheck(sourceKey); keyCheck(destinationKey);
            // Verify a durable pin in this database, rather than trusting an object
            // claiming that a generation is still alive.
            try {
                const member = packMember(sourceKey);
                if (member) return await tx(['generations', 'readers', 'entries', 'payloads', 'chunks'], 'readwrite', async s => {
                    // One member of a pack becomes a record of its own.
                    const gen = await getGeneration(s, generationId, token, 'staging');
                    const bytes = await packSlice(s, await inheritedEntry(s, await pinnedChain(s, reader), member.packKey), member);
                    const payloadId = id();
                    await request(s.entries.add({ payloadId }, [generationId, destinationKey]));
                    await request(s.payloads.add({ sealed: true, refs: 1, chunks: bytes.byteLength ? 1 : 0, bytes: bytes.byteLength }, payloadId));
                    if (bytes.byteLength) await request(s.chunks.add(bytes, [payloadId, 0]));
                    gen.records = safeAdd(gen.records, 1); gen.bytes = safeAdd(gen.bytes, bytes.byteLength);
                    addBloom(gen, destinationKey);
                    await request(s.generations.put(gen, generationId));
                    return { bytes: bytes.byteLength, chunks: bytes.byteLength ? 1 : 0 };
                });
                // The reader resolves the source (usually from its cache); the
                // batch shares the payload, checking the reader's pin again.
                if (owner) await owner.run(() => undefined);
                if (!writable) throw failure('RECORD_STATE', 'Generation is unavailable or not writable');
                const info = await reader.recordInfo(sourceKey);
                batch.push({ key: destinationKey, copy: { payloadId: info.payloadId, readerId: reader.readerId, generationId: reader.generationId } });
                if (batch.length >= BATCH_RECORDS) await flushBatch();
                return { bytes: info.bytes, chunks: info.chunks };
            } catch (error) { try { await failStage(); } catch (_) {} throw error; }
        }
        async function inheritRecord(reader, key) {
            keyCheck(key);
            const member = packMember(key);
            return tx(['generations', 'readers', 'entries', 'payloads', 'chunks'], 'readonly', async s => {
                await getGeneration(s, generationId, token, 'staging');
                if (!baseGenerationId || reader.generationId !== baseGenerationId) throw failure('RECORD_FOREIGN_REFERENCE', 'Reader is not the inherited base');
                if (member) {
                    const bytes = await packSlice(s, await inheritedEntry(s, await pinnedChain(s, reader), member.packKey), member);
                    return { bytes: bytes.byteLength, chunks: bytes.byteLength ? 1 : 0 };
                }
                const entry = await inheritedEntry(s, await pinnedChain(s, reader), key);
                const payload = entry && await request(s.payloads.get(entry.payloadId));
                if (!payload?.sealed || !payload.refs) throw failure('RECORD_MISSING', 'Inherited record missing');
                return { bytes: payload.bytes, chunks: payload.chunks };
            });
        }
        async function seal({ records, bytes } = {}) {
            await flushBatch();
            await tx(['generations'], 'readwrite', async s => {
                const gen = await getGeneration(s, generationId, token, 'staging');
                if (gen.incomplete || gen.records !== records || gen.bytes !== bytes) {
                    throw failure('RECORD_INCOMPLETE', 'Record count or size does not match completed input');
                }
                gen.status = 'ready'; await request(s.generations.put(gen, generationId));
            });
            writable = false;
        }
        async function publish() {
            return tx(['control', 'generations'], 'readwrite', async s => {
                const gen = await request(s.generations.get(generationId));
                const current = (await request(s.control.get(ACTIVE))) || null;
                // Idempotent retry only while this exact commit remains current.
                if (gen?.token === token && gen.status === 'published' && sameHead(gen.head, current)) return gen.head;
                if (gen?.token !== token || gen.status !== 'ready') throw failure('RECORD_STATE', 'Generation is not ready');
                if (!sameHead(gen.expectedHead, current)) throw failure('STORAGE_CONFLICT', 'Storage revision changed');
                const head = { format: FORMAT, generationId, revision: safeAdd(current?.revision || 0, 1),
                    commitId: id(), writerId: gen.writerId };
                gen.status = 'published'; gen.head = head;
                await request(s.generations.put(gen, generationId));
                await request(s.control.put(head, ACTIVE));
                return head;
            });
        }
        async function discard() {
            batch = []; batchBytes = 0; writable = false;
            await tx(['generations', 'readers'], 'readwrite', async s => {
                const gen = await request(s.generations.get(generationId));
                if (!gen) return;
                if (gen.token !== token || gen.status === 'published') throw failure('RECORD_STATE', 'Cannot discard published generation');
                await requireNoReaders(s, generationId);
                gen.status = 'deleting'; await request(s.generations.put(gen, generationId));
            });
            await sweepDeleting({ generationId });
        }
        // The writer capability is required to inspect sealed staging. Ordinary
        // openReader can never discover unpublished input or accidentally use it
        // for startup. Pins protect inspection and merging from cancellation GC.
        const openReader = () => pinReader(undefined, { generationId, token });
        return Object.freeze({ generationId, baseGenerationId, inheritanceDepth, putRecord, copyRecord, inheritRecord, seal, publish, discard, openReader });
    }

    async function requireNoReaders(s, generationId) {
        await new Promise((resolve, reject) => {
            const req = s.readers.openCursor();
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
                const cursor = req.result;
                if (!cursor) { resolve(); return; }
                if (cursor.value.generationId === generationId) { reject(failure('RECORD_BUSY', 'Generation has a reader')); return; }
                cursor.continue();
            };
        });
    }
    async function pinReader(expectedHead, staging, { pin = true, prefetch = 0 } = {}) {
        const usePin = Boolean(staging) || pin !== false;
        const prefetchCount = Number.isSafeInteger(prefetch) && prefetch > 0 ? Math.min(prefetch, 1024) : 0;
        const readerId = usePin ? id() : null;
        let chain;
        const head = await tx(usePin ? ['control', 'generations', 'readers'] : ['control', 'generations'], usePin ? 'readwrite' : 'readonly', async s => {
            const chosen = staging || (expectedHead === undefined ? (await request(s.control.get(ACTIVE))) || null : expectedHead);
            if (!chosen) throw failure('RECORD_MISSING', 'No published generation');
            const gen = await request(s.generations.get(chosen.generationId));
            if (staging) {
                if (gen?.status !== 'ready' || gen.token !== staging.token) throw failure('RECORD_STATE', 'Staging is not sealed or owned');
            } else if (gen?.status !== 'published' || !sameHead(gen.head, chosen)) throw failure('RECORD_MISSING', 'Published generation unavailable');
            chain = await generationChain(s, chosen.generationId);
            for (const ancestor of chain) {
                if (ancestor.keyBloom && (!(ancestor.keyBloom instanceof Uint32Array) || ancestor.keyBloom.length !== BLOOM_WORDS)) {
                    throw failure('RECORD_CORRUPT', 'Invalid key filter');
                }
            }
            if (usePin) await request(s.readers.add({ generationId: chosen.generationId, ownerId: owner?.id || null }, readerId));
            return staging ? { generationId: gen.generationId, unpublished: true } : gen.head;
        });
        let closed = false, operations = 0;
        const begin = () => { if (closed) throw failure('RECORD_READER', 'Reader has been released'); operations++; };
        // One transaction resolves the entry and, for a small single-chunk
        // payload, also reads its chunk. When prefetch is enabled, also loads a
        // bounded forward window of consecutive entries/payloads/small chunks
        // from the owning generation in the same readonly transaction.
        async function lookup(key, { firstChunk = false, firstLimit = CACHED_CHUNK_BYTES } = {}) {
            keyCheck(key);
            const member = packMember(key);
            if (member) return lookupMember(key, member, firstChunk);
            const cacheKey = head.generationId + '\u0000' + key;
            let meta = cacheKey && sharedLookups.get(cacheKey);
            if (meta) {
                rememberLookup(cacheKey, meta);
                const first = firstChunk ? cachedChunk(meta.payloadId) : undefined;
                if (first || !firstChunk || meta.chunks !== 1 || meta.bytes > firstLimit) return { meta, first };
            }
            const found = await tx(['entries', 'payloads', 'chunks'], 'readonly', async s => {
                let current = meta, foundGenIndex = -1;
                if (!current) {
                    let entry;
                    for (let i = 0; i < chain.length; i++) {
                        if (!mayOwn(chain[i], key)) continue;
                        const row = await request(s.entries.get([chain[i].generationId, key]));
                        if (row) { entry = row; foundGenIndex = i; break; }
                    }
                    const payload = entry && await request(s.payloads.get(entry.payloadId));
                    if (!payload?.sealed || !payload.refs) throw failure('RECORD_MISSING', 'Record missing');
                    current = Object.freeze({ payloadId: entry.payloadId, chunks: payload.chunks, bytes: payload.bytes });
                }
                const firstPromise = firstChunk && current.chunks === 1 && current.bytes <= firstLimit
                    ? request(s.chunks.get([current.payloadId, 0])) : null;
                let prefetchResult = null;
                if (!meta && prefetchCount > 0 && lookupEntries > 0 && foundGenIndex >= 0) {
                    const gen = chain[foundGenIndex];
                    const bounds = IDBKeyRange.bound([gen.generationId, key], [gen.generationId, []], true, false);
                    const [neighborKeys, neighborEntries] = await Promise.all([
                        request(s.entries.getAllKeys(bounds, prefetchCount)),
                        request(s.entries.getAll(bounds, prefetchCount))
                    ]);
                    const rawCandidates = [];
                    for (let i = 0; i < neighborKeys.length; i++) {
                        const nk = neighborKeys[i]?.[1], ne = neighborEntries[i];
                        if (typeof nk !== 'string' || !ne?.payloadId) continue;
                        const nCacheKey = head.generationId + '\u0000' + nk;
                        if (sharedLookups.has(nCacheKey)) continue;
                        rawCandidates.push({ key: nk, cacheKey: nCacheKey, payloadId: ne.payloadId });
                    }
                    let candidates = rawCandidates;
                    if (foundGenIndex > 0 && rawCandidates.length) {
                        const checks = [];
                        for (let ci = 0; ci < rawCandidates.length; ci++) {
                            const nk = rawCandidates[ci].key;
                            for (let j = 0; j < foundGenIndex; j++) {
                                if (mayOwn(chain[j], nk)) checks.push([ci, j, nk]);
                            }
                        }
                        if (checks.length) {
                            const hits = await Promise.all(checks.map(([, j, nk]) => request(s.entries.getKey([chain[j].generationId, nk]))));
                            const shadowed = new Set();
                            for (let h = 0; h < hits.length; h++) {
                                if (hits[h] !== undefined) shadowed.add(checks[h][0]);
                            }
                            if (shadowed.size) candidates = rawCandidates.filter((_, ci) => !shadowed.has(ci));
                        }
                    }
                    if (candidates.length) {
                        const uniqueIds = [...new Set(candidates.map(c => c.payloadId))];
                        const payloadRows = await Promise.all(uniqueIds.map(pid => request(s.payloads.get(pid))));
                        const payloadById = new Map();
                        for (let i = 0; i < uniqueIds.length; i++) {
                            const p = payloadRows[i];
                            if (p?.sealed && p.refs > 0) payloadById.set(uniqueIds[i], p);
                        }
                        const batchChunkBudget = chunkBytes > 0
                            ? Math.max(Math.min(chunkBytes, RECORD_PACK_MAX_BYTES), Math.min(2 * 1024 * 1024, Math.floor(chunkBytes / 2)))
                            : 0;
                        let batchChunkBytes = 0;
                        const chunkJobs = [], chunkJobIds = new Set(), prefetched = [];
                        for (const c of candidates) {
                            const p = payloadById.get(c.payloadId);
                            if (!p) continue;
                            const limit = c.key.endsWith('~') ? RECORD_PACK_MAX_BYTES : CACHED_CHUNK_BYTES;
                            const wantChunk = p.chunks === 1 && p.bytes > 0 && p.bytes <= limit && p.bytes <= chunkBytes;
                            if (wantChunk && !sharedChunks.has(c.payloadId) && !chunkJobIds.has(c.payloadId)) {
                                if (batchChunkBytes + p.bytes > batchChunkBudget) break;
                                batchChunkBytes += p.bytes;
                                chunkJobIds.add(c.payloadId);
                                chunkJobs.push({ payloadId: c.payloadId, bytes: p.bytes, limit });
                            }
                            prefetched.push({
                                cacheKey: c.cacheKey,
                                meta: Object.freeze({ payloadId: c.payloadId, chunks: p.chunks, bytes: p.bytes }),
                                wantChunk
                            });
                        }
                        const chunkRows = chunkJobs.length
                            ? await Promise.all(chunkJobs.map(job => request(s.chunks.get([job.payloadId, 0]))))
                            : [];
                        const fetchedChunks = new Map();
                        for (let i = 0; i < chunkJobs.length; i++) {
                            const job = chunkJobs[i], chunk = chunkRows[i];
                            if (chunk instanceof Uint8Array && chunk.byteLength === job.bytes) {
                                fetchedChunks.set(job.payloadId, { chunk, limit: job.limit });
                            }
                        }
                        prefetchResult = { prefetched, fetchedChunks };
                    }
                }
                const first = firstPromise ? await firstPromise : undefined;
                return { meta: current, first, prefetchResult };
            });
            if (found.prefetchResult) {
                for (const [payloadId, item] of found.prefetchResult.fetchedChunks) {
                    rememberChunk(payloadId, item.chunk, item.limit, false);
                }
                for (const item of found.prefetchResult.prefetched) {
                    if (!item.wantChunk || sharedChunks.has(item.meta.payloadId)) {
                        rememberLookup(item.cacheKey, item.meta);
                    }
                }
            }
            if (cacheKey && lookupEntries > 0) rememberLookup(cacheKey, found.meta);
            return { meta: found.meta, first: found.first };
        }
        // A member is a slice of its pack's single chunk; its payload id names
        // the pack and the member, so it is unique and immutable as well.
        // Members are not cached themselves (there can be many per pack):
        // the pack's lookup, chunk and directory are.
        async function lookupMember(key, member, firstChunk) {
            const packCacheKey = head.generationId + '\u0000' + member.packKey;
            const cachedMeta = sharedLookups.get(packCacheKey);
            const cachedData = cachedMeta && sharedChunks.get(cachedMeta.payloadId);
            let pack, data;
            if (cachedMeta && cachedData) {
                pack = cachedMeta;
                if (pack.chunks !== 1 || pack.bytes > RECORD_PACK_MAX_BYTES) throw failure('RECORD_CORRUPT', 'Invalid record pack');
                rememberLookup(packCacheKey, pack);
                if (pack.payloadId !== recentPack) { sharedChunks.delete(pack.payloadId); sharedChunks.set(pack.payloadId, cachedData); recentPack = pack.payloadId; }
                data = cachedData;
            } else {
                const packLookup = await lookup(member.packKey, { firstChunk: true, firstLimit: RECORD_PACK_MAX_BYTES });
                pack = packLookup.meta;
                if (pack.chunks !== 1 || pack.bytes > RECORD_PACK_MAX_BYTES) throw failure('RECORD_CORRUPT', 'Invalid record pack');
                if (packLookup.first !== undefined) {
                    if (!(packLookup.first instanceof Uint8Array) || packLookup.first.byteLength !== pack.bytes) {
                        throw failure('RECORD_CORRUPT', 'Record chunk missing or invalid');
                    }
                    rememberChunk(pack.payloadId, packLookup.first, RECORD_PACK_MAX_BYTES);
                    data = packLookup.first;
                } else {
                    data = await packData(pack.payloadId, pack.chunks, pack.bytes);
                }
            }
            const bytes = packMemberBytes(packIndex(pack.payloadId, data), data, member);
            if (!bytes) throw failure('RECORD_MISSING', 'Record missing');
            const meta = Object.freeze({ payloadId: pack.payloadId + '~' + member.rel, chunks: bytes.byteLength ? 1 : 0, bytes: bytes.byteLength, pack: true });
            return firstChunk && bytes.byteLength ? { meta, first: bytes } : { meta };
        }
        async function* keys() {
            begin();
            try {
                let previous;
                for (;;) {
                    const key = await tx(['entries'], 'readonly', async s => {
                        let next = null;
                        for (const gen of chain) {
                            const bounds = previous === undefined ? range(gen.generationId)
                                : IDBKeyRange.bound([gen.generationId, previous], [gen.generationId, []], true);
                            const cursor = await request(s.entries.openKeyCursor(bounds));
                            if (cursor && (next === null || cursor.key[1] < next)) next = cursor.key[1];
                        }
                        return next;
                    });
                    if (key === null) return;
                    previous = key; yield key;
                }
            } finally { operations--; }
        }
        async function* readRecord(key, { signal, maxBytes = Infinity } = {}) {
            begin();
            try {
                if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new RangeError('Invalid record read budget');
                const { meta: payload, first } = await lookup(key, { firstChunk: true }); let bytes = 0;
                if (payload.bytes > maxBytes) throw failure('RECORD_READ_BUDGET', 'Record exceeds read budget');
                for (let sequence = 0; sequence < payload.chunks; sequence++) {
                    abortCheck(signal);
                    const chunk = sequence === 0 && first !== undefined ? first
                        : await tx(['chunks'], 'readonly', s => request(s.chunks.get([payload.payloadId, sequence])));
                    if (!(chunk instanceof Uint8Array) || !chunk.byteLength || chunk.byteLength > RECORD_CHUNK_BYTES) {
                        throw failure('RECORD_CORRUPT', 'Record chunk missing or invalid');
                    }
                    if (!payload.pack && payload.chunks === 1 && chunk.byteLength === payload.bytes) rememberChunk(payload.payloadId, chunk);
                    bytes = safeAdd(bytes, chunk.byteLength);
                    yield chunk;
                }
                abortCheck(signal);
                if (bytes !== payload.bytes) throw failure('RECORD_CORRUPT', 'Record byte count mismatch');
            } finally { operations--; }
        }
        async function recordInfo(key) {
            begin();
            try { const { meta } = await lookup(key); return { bytes: meta.bytes, chunks: meta.chunks, payloadId: meta.payloadId }; }
            finally { operations--; }
        }
        async function close() {
            if (closed) return;
            if (operations) throw failure('RECORD_BUSY', 'Close or return all record iterators before releasing reader');
            closed = true;
            if (!usePin) return;
            try { await tx(['readers'], 'readwrite', s => request(s.readers.delete(readerId))); }
            catch (error) { closed = false; throw error; }
        }
        return Object.freeze({ generationId: head.generationId, readerId, head: Object.freeze(head), inheritanceDepth: chain.length - 1, keys, readRecord, recordInfo, close });
    }

    // Durable pins protect data until released or owner death is proven by
    // recoverAbandonedOwners. Unowned legacy pins remain conservative.
    async function collectGeneration(generationId) {
        await tx(['control', 'generations', 'readers'], 'readwrite', async s => {
            if ((await request(s.control.get(ACTIVE)))?.generationId === generationId) throw failure('RECORD_BUSY', 'Cannot collect active generation');
            const gen = await request(s.generations.get(generationId));
            if (!gen) return;
            if (gen.status !== 'published' && gen.status !== 'deleting') throw failure('RECORD_STATE', 'Unpublished generation belongs to its writer');
            if (gen.dependents) throw failure('RECORD_BUSY', 'Generation is inherited by another version');
            await requireNoReaders(s, generationId);
            gen.status = 'deleting'; await request(s.generations.put(gen, generationId));
        });
        await sweepDeleting({ generationId });
    }
    // Reclaims generations marked deleting: all of them, or only
    // `generationId`. A payload is deleted in the transaction that releases
    // its last reference, so no orphan is left to find later. Payloads that
    // older versions left at zero references are found once, in the full sweep.
    async function sweepDeleting({ batchSize = 256, signal, generationId: only } = {}) {
        if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1024) throw new RangeError('Invalid cleanup batch size');
        async function* deletingGenerations() {
            if (only !== undefined) { yield only; return; }
            let after;
            for (;;) {
                abortCheck(signal);
                const key = await tx(['generations'], 'readonly', async s => {
                    const cursor = await request(s.generations.openKeyCursor(after === undefined ? null : IDBKeyRange.lowerBound(after, true)));
                    return cursor?.key ?? null;
                });
                if (key === null) return;
                after = key; yield key;
            }
        }
        for await (const generationId of deletingGenerations()) {
            for (;;) {
                abortCheck(signal);
                const more = await tx(['generations', 'entries', 'payloads', 'chunks'], 'readwrite', async s => {
                    const gen = await request(s.generations.get(generationId));
                    if (gen?.status !== 'deleting') return false;
                    const keys = await request(s.entries.getAllKeys(range(generationId), batchSize));
                    const released = new Map();
                    for (const entry of await Promise.all(keys.map(key => request(s.entries.get(key))))) {
                        released.set(entry.payloadId, (released.get(entry.payloadId) || 0) + 1);
                    }
                    const ids = [...released.keys()], writes = [];
                    const payloads = await Promise.all(ids.map(payloadId => request(s.payloads.get(payloadId))));
                    payloads.forEach((payload, i) => {
                        const payloadId = ids[i], count = released.get(payloadId);
                        if (!payload || !Number.isSafeInteger(payload.refs) || payload.refs < count) throw failure('RECORD_CORRUPT', 'Invalid payload reference count');
                        payload.refs -= count;
                        if (payload.refs) writes.push(request(s.payloads.put(payload, payloadId)));
                        else writes.push(request(s.chunks.delete(range(payloadId))), request(s.payloads.delete(payloadId)));
                    });
                    for (const key of keys) writes.push(request(s.entries.delete(key)));
                    if (keys.length < batchSize) {
                        if (gen.baseGenerationId) {
                            const base = await request(s.generations.get(gen.baseGenerationId));
                            if (!base || !Number.isSafeInteger(base.dependents) || base.dependents < 1) throw failure('RECORD_CORRUPT', 'Invalid generation dependency count');
                            base.dependents--; writes.push(request(s.generations.put(base, base.generationId)));
                        }
                        writes.push(request(s.generations.delete(generationId)));
                    }
                    await Promise.all(writes);
                    return keys.length === batchSize;
                });
                if (!more) break;
            }
        }
        if (only === undefined) await sweepUnreferencedPayloads(signal);
    }
    // One pass over all payloads, in pages, then remembered as done.
    async function sweepUnreferencedPayloads(signal) {
        if (await tx(['control'], 'readonly', s => request(s.control.get(ORPHAN_SCAN))) === FORMAT) return;
        const page = 512;
        let after;
        for (;;) {
            abortCheck(signal);
            const last = await tx(['payloads', 'chunks'], 'readwrite', s => new Promise((resolve, reject) => {
                let seen = 0, last = null;
                const req = s.payloads.openCursor(after === undefined ? null : IDBKeyRange.lowerBound(after, true));
                req.onerror = () => reject(req.error);
                req.onsuccess = () => {
                    const cursor = req.result;
                    if (!cursor) { resolve(null); return; }
                    last = cursor.key;
                    if (cursor.value?.refs === 0) { s.chunks.delete(range(cursor.key)); cursor.delete(); }
                    if (++seen === page) resolve(last); else cursor.continue();
                };
            }));
            if (last === null) break;
            after = last;
        }
        await tx(['control'], 'readwrite', s => request(s.control.put(FORMAT, ORPHAN_SCAN)));
    }
    const openReader = (expectedHead, options) => pinReader(expectedHead, undefined, options);
    const openReadonlyGeneration = (expectedHead, options) => pinReader(expectedHead, undefined, { ...options, pin: false });
    async function* metadataRows(table, signal) {
        let after;
        for (;;) {
            abortCheck(signal);
            const row = await tx([table], 'readonly', async s => {
                const cursor = await request(s[table].openCursor(after === undefined ? null : IDBKeyRange.lowerBound(after, true)));
                return cursor ? { key: cursor.key, value: cursor.value } : null;
            });
            if (!row) return; after = row.key; yield row;
        }
    }
    // An explicit maintenance operation, separate from abandoned-owner recovery.
    // User-visible message versions are records in the active tree, not these
    // obsolete storage commits. Pins and ancestry retain every in-use commit.
    async function collectObsoleteGenerations({ expectedHead, signal } = {}) {
        if (!expectedHead?.generationId || !expectedHead.commitId || !Number.isSafeInteger(expectedHead.revision)) {
            throw new TypeError('Explicit published head required');
        }
        const expected = { ...expectedHead };
        const assertHead = async s => {
            if (!sameHead((await request(s.control.get(ACTIVE))) || null, expected)) throw failure('STORAGE_CONFLICT', 'Storage revision changed during maintenance');
        };
        let collected = 0, retainedReaders = 0, retainedDependencies = 0;
        for (;;) {
            abortCheck(signal);
            await tx(['control'], 'readonly', assertHead);
            await sweepDeleting({ signal });
            let marked = 0; retainedReaders = 0; retainedDependencies = 0;
            for await (const { key, value } of metadataRows('generations', signal)) {
                if (value.status !== 'published' || key === expected.generationId) continue;
                const outcome = await tx(['control', 'generations', 'readers'], 'readwrite', async s => {
                    await assertHead(s);
                    const gen = await request(s.generations.get(key));
                    if (gen?.status !== 'published') return 'gone';
                    if (gen.dependents) return 'dependency';
                    try { await requireNoReaders(s, key); } catch (error) { if (error.code === 'RECORD_BUSY') return 'reader'; throw error; }
                    gen.status = 'deleting'; await request(s.generations.put(gen, key)); return 'marked';
                });
                if (outcome === 'marked') { marked++; collected++; }
                else if (outcome === 'reader') retainedReaders++;
                else if (outcome === 'dependency') retainedDependencies++;
            }
            abortCheck(signal);
            await tx(['control'], 'readonly', assertHead);
            // The next pass first sweeps the leaves marked above, releasing
            // their base dependencies. No new published commits can join this
            // run without changing expectedHead and stopping maintenance.
            if (!marked) return { collected, retainedReaders, retainedDependencies };
        }
    }
    // Never infer owner death from a timestamp. Older unowned records remain
    // conservative; only an exclusive lock held through deletion is proof.
    // reclaim: false only marks the abandoned stages; a later sweep frees them.
    async function recoverAbandonedOwners({ signal, reclaim = true } = {}) {
        const locks = globalThis.navigator?.locks;
        if (!locks?.request) return { supported: false, readers: 0, stages: 0, busyOwners: 0 };
        const result = { supported: true, readers: 0, stages: 0, busyOwners: 0 }, owners = new Set();
        for (const table of ['readers', 'generations']) for await (const { value } of metadataRows(table, signal)) {
            if (typeof value.ownerId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.ownerId)) owners.add(value.ownerId);
        }
        for (const ownerId of owners) {
            abortCheck(signal);
            await locks.request(recordOwnerLockName(db.name, ownerId), { mode: 'exclusive', ifAvailable: true }, async lock => {
                if (!lock) { result.busyOwners++; return; }
                for await (const { key, value } of metadataRows('readers', signal)) {
                    if (value.ownerId !== ownerId) continue;
                    const removed = await tx(['readers'], 'readwrite', async s => {
                        if ((await request(s.readers.get(key)))?.ownerId !== ownerId) return false;
                        await request(s.readers.delete(key)); return true;
                    });
                    if (removed) result.readers++;
                }
                for await (const { key, value } of metadataRows('generations', signal)) {
                    if (value.ownerId !== ownerId || !['staging', 'ready', 'failed'].includes(value.status)) continue;
                    const removed = await tx(['control', 'generations', 'readers'], 'readwrite', async s => {
                        const gen = await request(s.generations.get(key));
                        if (!gen || gen.ownerId !== ownerId || !['staging', 'ready', 'failed'].includes(gen.status) || gen.dependents
                            || (await request(s.control.get(ACTIVE)))?.generationId === key) return false;
                        try { await requireNoReaders(s, key); } catch (error) { if (error.code === 'RECORD_BUSY') return false; throw error; }
                        gen.status = 'deleting'; await request(s.generations.put(gen, key)); return true;
                    });
                    if (removed) result.stages++;
                }
            });
        }
        if (reclaim) await sweepDeleting({ signal });
        return result;
    }
    return Object.freeze({ readHead, createStaging, openReader, openReadonlyGeneration, collectGeneration, collectObsoleteGenerations, sweepDeleting, recoverAbandonedOwners, close: () => db.close() });
}

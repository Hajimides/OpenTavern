// P5 storage primitive. Explicit database name: importing this module never
// upgrades the application's legacy database. No whole-record read API exists.
export const RECORD_CHUNK_BYTES = 240 * 1024;
const LOOKUP_CACHE_ENTRIES = 32768, CACHED_CHUNK_BYTES = 64 * 1024, CHUNK_CACHE_BYTES = 8 * 1024 * 1024;
export const MAX_RECORD_BASE_DEPTH = 16;
// A record at most this long is staged in a batch; batches are bounded by
// both record count and bytes.
const SMALL_RECORD_BYTES = 64 * 1024, BATCH_RECORDS = 1024, BATCH_BYTES = 4 * 1024 * 1024;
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
const TABLES = ['control', 'generations', 'entries', 'payloads', 'chunks', 'readers'];
// Called only inside an explicitly owned versionchange transaction. The snapshot
// migration adapter reuses these tables in schema 3 alongside legacy snapshots.
export function createRecordGenerationTables(db) {
    for (const table of TABLES) if (!db.objectStoreNames.contains(table)) db.createObjectStore(table);
}
const ACTIVE = 'active';
const FORMAT = 1;
const id = () => crypto.randomUUID();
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
    // A published generation's entries and a sealed payload's chunks never
    // change, so every reader on this connection shares key lookups and small
    // single-chunk payloads. Staging lookups are never cached; callers get
    // their own copy of a cached chunk.
    const sharedLookups = new Map(), sharedChunks = new Map();
    let sharedChunkBytes = 0;
    function rememberLookup(cacheKey, meta) {
        sharedLookups.delete(cacheKey); sharedLookups.set(cacheKey, meta);
        while (sharedLookups.size > lookupEntries) sharedLookups.delete(sharedLookups.keys().next().value);
    }
    function cachedChunk(payloadId) {
        const chunk = sharedChunks.get(payloadId);
        if (!chunk) return undefined;
        sharedChunks.delete(payloadId); sharedChunks.set(payloadId, chunk);
        return chunk.slice();
    }
    function rememberChunk(payloadId, chunk) {
        if (sharedChunks.has(payloadId) || chunk.byteLength > CACHED_CHUNK_BYTES || chunk.byteLength > chunkBytes) return;
        sharedChunks.set(payloadId, chunk.slice()); sharedChunkBytes += chunk.byteLength;
        while (sharedChunkBytes > chunkBytes) {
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
            const run = flushing.then(() => tx(['generations', 'entries', 'payloads', 'chunks'], 'readwrite', async s => {
                const gen = await getGeneration(s, generationId, token, 'staging');
                const writes = [];
                let bytes = gen.bytes;
                for (const item of items) {
                    // add, not put: duplicate keys must never leak payload references.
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
                return await tx(['generations', 'readers', 'entries', 'payloads'], 'readwrite', async s => {
                    const gen = await getGeneration(s, generationId, token, 'staging');
                    const entry = await inheritedEntry(s, await pinnedChain(s, reader), sourceKey);
                    const payload = entry && await request(s.payloads.get(entry.payloadId));
                    if (!payload?.sealed || !payload.refs) throw failure('RECORD_MISSING', 'Source record missing');
                    await request(s.entries.add(entry, [generationId, destinationKey]));
                    payload.refs = safeAdd(payload.refs, 1);
                    gen.records = safeAdd(gen.records, 1); gen.bytes = safeAdd(gen.bytes, payload.bytes);
                    addBloom(gen, destinationKey);
                    await request(s.payloads.put(payload, entry.payloadId));
                    await request(s.generations.put(gen, generationId));
                    return { bytes: payload.bytes, chunks: payload.chunks };
                });
            } catch (error) { try { await failStage(); } catch (_) {} throw error; }
        }
        async function inheritRecord(reader, key) {
            keyCheck(key);
            return tx(['generations', 'readers', 'entries', 'payloads'], 'readonly', async s => {
                await getGeneration(s, generationId, token, 'staging');
                if (!baseGenerationId || reader.generationId !== baseGenerationId) throw failure('RECORD_FOREIGN_REFERENCE', 'Reader is not the inherited base');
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
            await sweepDeleting();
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
    async function pinReader(expectedHead, staging) {
        const readerId = id();
        let chain;
        const head = await tx(['control', 'generations', 'readers'], 'readwrite', async s => {
            const chosen = staging || (expectedHead === undefined ? (await request(s.control.get(ACTIVE))) || null : expectedHead);
            if (!chosen) throw failure('RECORD_MISSING', 'No published generation');
            const gen = await request(s.generations.get(chosen.generationId));
            if (staging) {
                if (gen?.status !== 'ready' || gen.token !== staging.token) throw failure('RECORD_STATE', 'Staging is not sealed or owned');
            } else if (gen?.status !== 'published' || !sameHead(gen.head, chosen)) throw failure('RECORD_MISSING', 'Published generation unavailable');
            chain = await generationChain(s, chosen.generationId);
            await request(s.readers.add({ generationId: chosen.generationId, ownerId: owner?.id || null }, readerId));
            return staging ? { generationId: gen.generationId, unpublished: true } : gen.head;
        });
        let closed = false, operations = 0;
        const begin = () => { if (closed) throw failure('RECORD_READER', 'Reader has been released'); operations++; };
        // One transaction resolves the entry and, for a small single-chunk
        // payload, also reads its chunk.
        async function lookup(key, { firstChunk = false } = {}) {
            keyCheck(key);
            const cacheKey = staging ? null : head.generationId + '\u0000' + key;
            let meta = cacheKey && sharedLookups.get(cacheKey);
            if (meta) {
                rememberLookup(cacheKey, meta);
                const first = firstChunk ? cachedChunk(meta.payloadId) : undefined;
                if (first || !firstChunk || meta.chunks !== 1 || meta.bytes > CACHED_CHUNK_BYTES) return { meta, first };
            }
            const found = await tx(['entries', 'payloads', 'chunks'], 'readonly', async s => {
                let current = meta;
                if (!current) {
                    const entry = await inheritedEntry(s, chain, key);
                    const payload = entry && await request(s.payloads.get(entry.payloadId));
                    if (!payload?.sealed || !payload.refs) throw failure('RECORD_MISSING', 'Record missing');
                    current = Object.freeze({ payloadId: entry.payloadId, chunks: payload.chunks, bytes: payload.bytes });
                }
                const first = firstChunk && current.chunks === 1 && current.bytes <= CACHED_CHUNK_BYTES
                    ? await request(s.chunks.get([current.payloadId, 0])) : undefined;
                return { meta: current, first };
            });
            if (cacheKey) rememberLookup(cacheKey, found.meta);
            return found;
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
        async function* readRecord(key, { signal } = {}) {
            begin();
            try {
                const { meta: payload, first } = await lookup(key, { firstChunk: true }); let bytes = 0;
                for (let sequence = 0; sequence < payload.chunks; sequence++) {
                    abortCheck(signal);
                    const chunk = sequence === 0 && first !== undefined ? first
                        : await tx(['chunks'], 'readonly', s => request(s.chunks.get([payload.payloadId, sequence])));
                    if (!(chunk instanceof Uint8Array) || !chunk.byteLength || chunk.byteLength > RECORD_CHUNK_BYTES) {
                        throw failure('RECORD_CORRUPT', 'Record chunk missing or invalid');
                    }
                    if (payload.chunks === 1 && chunk.byteLength === payload.bytes) rememberChunk(payload.payloadId, chunk);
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
        await sweepDeleting();
    }
    async function sweepDeleting({ batchSize = 64, signal } = {}) {
        if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 256) throw new RangeError('Invalid cleanup batch size');
        // Only a bounded metadata page is held at once, including orphan payloads.
        async function* metadataKeys(table) {
            let after;
            for (;;) {
                abortCheck(signal);
                const key = await tx([table], 'readonly', async s => {
                    const cursor = await request(s[table].openKeyCursor(after === undefined ? null : IDBKeyRange.lowerBound(after, true)));
                    return cursor?.key ?? null;
                });
                if (key === null) return;
                after = key; yield key;
            }
        }
        for await (const generationId of metadataKeys('generations')) {
            for (;;) {
                abortCheck(signal);
                const more = await tx(['generations', 'entries', 'payloads'], 'readwrite', async s => {
                    const gen = await request(s.generations.get(generationId));
                    if (gen?.status !== 'deleting') return false;
                    const keys = await request(s.entries.getAllKeys(range(generationId), batchSize));
                    for (const key of keys) {
                        const entry = await request(s.entries.get(key));
                        const payload = await request(s.payloads.get(entry.payloadId));
                        if (!payload || payload.refs < 1) throw failure('RECORD_CORRUPT', 'Invalid payload reference count');
                        payload.refs--;
                        await request(s.payloads.put(payload, entry.payloadId));
                        await request(s.entries.delete(key));
                    }
                    if (keys.length < batchSize) {
                        if (gen.baseGenerationId) {
                            const base = await request(s.generations.get(gen.baseGenerationId));
                            if (!base || !Number.isSafeInteger(base.dependents) || base.dependents < 1) throw failure('RECORD_CORRUPT', 'Invalid generation dependency count');
                            base.dependents--; await request(s.generations.put(base, base.generationId));
                        }
                        await request(s.generations.delete(generationId));
                    }
                    return keys.length === batchSize;
                });
                if (!more) break;
            }
        }
        for await (const payloadId of metadataKeys('payloads')) {
            for (;;) {
                abortCheck(signal);
                const more = await tx(['payloads', 'chunks'], 'readwrite', async s => {
                    const payload = await request(s.payloads.get(payloadId));
                    if (!payload || payload.refs !== 0) return false;
                    const keys = await request(s.chunks.getAllKeys(range(payloadId), batchSize));
                    for (const key of keys) await request(s.chunks.delete(key));
                    if (keys.length < batchSize) await request(s.payloads.delete(payloadId));
                    return keys.length === batchSize;
                });
                if (!more) break;
            }
        }
    }
    const openReader = expectedHead => pinReader(expectedHead);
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
    async function recoverAbandonedOwners({ signal } = {}) {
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
        await sweepDeleting({ signal }); return result;
    }
    return Object.freeze({ readHead, createStaging, openReader, collectGeneration, collectObsoleteGenerations, sweepDeleting, recoverAbandonedOwners, close: () => db.close() });
}

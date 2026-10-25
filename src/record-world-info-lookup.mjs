const fail = (code, message) => Object.assign(new Error(message), { code });
const text = value => String(value || '');
const safeId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/i.test(value);
function fingerprint(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
}
function positive(value, maximum, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid ' + name);
}

// Prepares only requested getwi names. Fingerprints must include every eligible
// entry (including nonmatches) to preserve the legacy 32-bit deduplication rule.
// Entry bodies are streamed for hashing; only matched results are materialized.
export function prepareRecordWorldInfoLookup(snapshot, conversation, options) {
    return walkWorldInfo(snapshot, conversation, options);
}

// Same ordering, character filters and deduplication as getwi. Visitors retain
// only selected bounded payloads; character handles belong to this snapshot.
export function visitRecordWorldInfoEntries(snapshot, conversation, options, visit) {
    if (typeof visit !== 'function') throw new TypeError('World info visitor required');
    return walkWorldInfo(snapshot, conversation, { ...options, names: [] }, visit);
}

async function walkWorldInfo(snapshot, conversation, { names, maxScan = 10000,
    maxMetadataBytes = 2 * 1024 * 1024, maxFingerprintBytes = 256 * 1024 * 1024,
    maxContentBytes = 8 * 1024 * 1024, signal, charactersOnly = false } = {}, visit) {
    if (!Array.isArray(names) || names.length > 200 || names.some(name => typeof name !== 'string' || name.length > 4096)) throw new TypeError('At most 200 explicit world info names required');
    positive(maxScan, 1000000, 'world info scan limit');
    positive(maxMetadataBytes, 64 * 1024 * 1024, 'world info metadata budget');
    positive(maxFingerprintBytes, 64 * 1024 * 1024 * 1024, 'world info fingerprint budget');
    positive(maxContentBytes, 64 * 1024 * 1024, 'world info content budget');
    const check = () => { if (signal?.aborted) throw new DOMException('World info lookup cancelled', 'AbortError'); };
    let scanned = 0, metadataBytes = 0, fingerprintBytes = 0, contentBytes = 0, entriesRead = 0;
    const queries = new Map([...new Set(names.map(name => name.trim()).filter(Boolean))].map(name => [name, { exact: null, partial: null }]));
    const output = new Map(), characters = [];
    let isGroup = false;
    const finish = () => Object.freeze({ names: Object.freeze([...output.keys()]), scanned, entriesRead, metadataBytes, fingerprintBytes, contentBytes,
        ...(visit ? { characters: Object.freeze(characters.map(card => card.handle)), isGroup } : {}),
        lookup(name) {
            const key = text(name).trim(); if (!key) return '';
            if (!output.has(key)) throw fail('RECORD_LOOKUP_NOT_PREPARED', 'World info name was not prepared for this view');
            return output.get(key);
        } });
    check(); if (!queries.size && !visit) return finish();
    const scan = () => { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'World info scan limit exceeded'); };
    async function fields(handle, keys, cap = maxMetadataBytes) {
        check(); if (handle?.kind !== 'object') return {};
        if (metadataBytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'World info metadata budget exceeded');
        if (cap < 1) throw fail('RECORD_READ_BUDGET', 'World info field budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: Math.min(cap, maxMetadataBytes - metadataBytes) });
        metadataBytes += result.bytesRead; check(); return result.data;
    }
    async function child(handle, key) { check(); return handle?.kind === 'object' ? snapshot.field(handle, key) : undefined; }
    async function scalar(handle) {
        check(); const bytes = await snapshot.scalarBytes(handle);
        if (bytes > maxMetadataBytes - metadataBytes) throw fail('RECORD_READ_BUDGET', 'World info scalar metadata budget exceeded');
        const value = await snapshot.read(handle, { maxBytes: maxMetadataBytes - metadataBytes });
        metadataBytes += bytes; check(); return value;
    }
    async function character(handle) {
        if (!handle) return;
        if (handle.kind === 'scalar' && !await scalar(handle)) return;
        if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'World info character requires normalization');
        characters.push({ handle, ...await fields(handle, ['name', 'tags']) });
    }
    const group = await child(conversation, 'group'), members = await child(group, 'members');
    if (members?.kind === 'array' && await snapshot.arrayLength(members) >= 2) {
        isGroup = true;
        const ordered = [], count = await snapshot.arrayLength(members);
        for (let offset = 0; offset < count; offset += 200) {
            const page = await snapshot.arrayPage(members, { offset, limit: Math.min(200, count - offset) });
            for (const member of page.items) {
                scan(); if (member.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group member requires normalization');
                ordered.push({ handle: await child(member, 'character'), ...await fields(member, ['order']) });
            }
        }
        ordered.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        // Muted members still contribute to conversation-wide world info filters.
        for (const member of ordered) await character(member.handle);
    } else await character(await child(conversation, 'character'));
    if (visit && charactersOnly) return finish();
    function passes(filter) {
        const names = filter.names || [], tags = filter.tags || [];
        if (!names.length && !tags.length) return true;
        for (const list of [names, tags]) if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character filter requires text lists');
        const matched = characters.some(card => {
            if (card.name && typeof card.name !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character name requires text');
            const nameMatch = names.some(name => (card.name || '').toLowerCase() === name.toLowerCase());
            const cardTags = card.tags || [];
            if (tags.length && (!Array.isArray(cardTags) || cardTags.some(tag => tag && typeof tag !== 'string'))) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character tags require a list');
            const tagMatch = tags.length && cardTags.some(tag => tags.some(wanted => (tag || '').toLowerCase() === wanted.toLowerCase()));
            return nameMatch || tagMatch;
        });
        return filter.isExclude ? !matched : matched;
    }
    const seen = new Set();
    async function entry(handle, filterByCharacter, sourceName) {
        scan(); if (!['object', 'array'].includes(handle.kind)) return;
        if (filterByCharacter && !passes(await fields(await child(handle, 'characterFilter'), ['names', 'tags', 'isExclude']))) return;
        entriesRead++;
        const header = await fields(handle, ['comment', 'name', 'title', 'key', 'keys']);
        const label = text(header.comment || header.name || header.title || header.key || header.keys);
        const keys = header.keys || header.key || [], keyText = Array.isArray(keys) ? keys.join('\n') : text(keys);
        const content = await child(handle, 'content'); let hash, inline;
        if (!content) { inline = ''; hash = fingerprint(label + '\n'); }
        else if (content.kind === 'scalar') {
            if (fingerprintBytes >= maxFingerprintBytes) throw fail('RECORD_READ_BUDGET', 'World info fingerprint budget exceeded');
            const result = await snapshot.scalarTextFingerprint(content, { prefix: label + '\n', maxBytes: maxFingerprintBytes - fingerprintBytes, signal });
            hash = result.hash; fingerprintBytes += result.bytesRead;
        } else {
            // Legacy non-string content uses JS String coercion. Bound this
            // uncommon compatibility read; never decode an unbounded container.
            const before = metadataBytes;
            inline = text((await fields(handle, ['content'], maxFingerprintBytes - fingerprintBytes)).content);
            fingerprintBytes += metadataBytes - before; hash = fingerprint(label + '\n' + inline);
        }
        check(); if (seen.has(hash)) return; seen.add(hash);
        const match = { handle, inline };
        if (visit) await visit({ handle, content, inline, label, fingerprint: hash, sourceName, readContent: () => loadContent(match) });
        for (const [needle, result] of queries) {
            if (label === needle || keyText === needle) result.exact = match;
            else if (!result.partial && (label.includes(needle) || keyText.includes(needle))) result.partial = match;
        }
    }
    async function book(handle, filterByCharacter = false, sourceName = '') {
        scan(); const entries = await child(handle, 'entries');
        if (entries?.kind === 'array') {
            const count = await snapshot.arrayLength(entries);
            for (let offset = 0; offset < count; offset += 200) {
                const page = await snapshot.arrayPage(entries, { offset, limit: Math.min(200, count - offset) });
                for (const item of page.items) await entry(item, filterByCharacter, sourceName);
            }
        } else if (entries?.kind === 'object') {
            if (metadataBytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'World info key budget exceeded');
            const index = await snapshot.objectEntries(entries, { maxEntries: maxScan - scanned, maxBytes: maxMetadataBytes - metadataBytes, signal });
            metadataBytes += index.bytesRead;
            for (const item of index.items) await entry(item.handle, filterByCharacter, sourceName);
        }
    }
    const settings = await child(snapshot.root, 'settings'), books = await child(snapshot.root, 'worldBooks');
    const local = (await fields(conversation, ['worldBookIds'])).worldBookIds;
    const global = (await fields(settings, ['globalWorldBookIds'])).globalWorldBookIds;
    const localIds = Array.isArray(local) ? local : [], ids = localIds.concat(Array.isArray(global) ? global : []), listed = new Set();
    for (const id of ids) {
        scan(); if (!safeId(id) || listed.has(id)) continue;
        const source = await child(books, id); if (!source) continue;
        listed.add(id); await book(source, !localIds.includes(id), visit ? (await fields(source, ['name'])).name || id : '');
    }
    const localBook = await child(conversation, 'worldInfo'); if (localBook) await book(localBook, false, visit ? (await fields(localBook, ['name'])).name || 'conversation' : '');
    for (const card of characters) {
        const embedded = await child(card.handle, 'character_book'); if (embedded) await book(embedded, false, (card.name || 'character') + ':embedded');
        const raw = await child(card.handle, 'rawCard'), data = await child(raw, 'data');
        const rawBook = await child(data?.kind === 'object' ? data : raw, 'character_book'); if (rawBook) await book(rawBook, false, (card.name || 'character') + ':raw');
    }
    const loaded = new Map();
    for (const [needle, result] of queries) {
        check(); const match = result.exact || result.partial;
        if (!match) { output.set(needle, ''); continue; }
        if (!loaded.has(match)) loaded.set(match, await loadContent(match));
        output.set(needle, loaded.get(match));
    }
    check(); return finish();
    async function loadContent(match) {
        check(); let value = match.inline;
        if (value === undefined) {
            if (contentBytes >= maxContentBytes) throw fail('RECORD_READ_BUDGET', 'World info result budget exceeded');
            const read = await snapshot.readFields(match.handle, ['content'], { maxBytes: maxContentBytes - contentBytes });
            contentBytes += read.bytesRead; value = text(read.data.content);
        } else {
            const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
            if (bytes > maxContentBytes - contentBytes) throw fail('RECORD_READ_BUDGET', 'World info result budget exceeded');
            contentBytes += bytes;
        }
        check(); return value;
    }
}

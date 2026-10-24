import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
function positive(value, maximum, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid ' + name);
}
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);

// Capture the RPC's data-only options before the first asynchronous read. Preserve
// the legacy slice conversions (including fractional/negative range endpoints).
export function captureFrontendMessageQuery(query) {
    const opts = query && typeof query === 'object' ? query : {};
    const rawLimit = typeof query === 'number' ? query : (Number.isFinite(Number(opts.limit)) ? Number(opts.limit) : 50);
    if (Number.isNaN(rawLimit)) throw new RangeError('Invalid message limit');
    const limit = Math.trunc(Math.max(1, Math.min(200, rawLimit)));
    if (Array.isArray(query) && query.length >= 2) {
        if (!scalar(query[0]) || !scalar(query[1])) throw new TypeError('Scalar range endpoints required');
        return Object.freeze({ limit, range: Object.freeze([Math.max(0, Number(query[0]) || 0), Number(query[1]) + 1]) });
    }
    for (const key of ['before', 'after']) if (opts[key] != null) {
        if (!scalar(opts[key])) throw new TypeError('Scalar message anchor required');
        return Object.freeze({ limit, [key]: opts[key] });
    }
    return Object.freeze({ limit });
}

export async function selectRecordFrontendMessages(snapshot, conversation, { query, maxScan = 10000, maxMetadataBytes = 2 * 1024 * 1024, signal } = {}) {
    positive(maxScan, 1000000, 'message scan limit'); positive(maxMetadataBytes, 64 * 1024 * 1024, 'message metadata budget');
    // query is already captured by the owning view; no live caller object survives.
    const check = () => { if (signal?.aborted) throw new DOMException('Frontend message read cancelled', 'AbortError'); };
    check();
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    const count = await snapshot.arrayLength(history);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Frontend message scan limit exceeded');
    const visible = [], firstIds = new Map();
    let metadataBytes = 0;
    for (let offset = 0; offset < count; offset += 200) {
        check(); const page = await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) });
        for (let n = 0; n < page.items.length; n++) {
            check(); const handle = page.items[n], index = offset + n;
            if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Frontend message requires normalization');
            if (metadataBytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Frontend message metadata budget exceeded');
            const value = await snapshot.readFields(handle, ['role', 'id', 'messageId'], { maxBytes: Math.min(16384, maxMetadataBytes - metadataBytes) });
            metadataBytes += value.bytesRead;
            if (!scalar(value.data.id) || !scalar(value.data.messageId)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message IDs require normalization');
            const row = { handle, index, ...value.data };
            for (const id of [row.id, row.messageId]) if (!firstIds.has(id)) firstIds.set(id, index);
            if (row.role !== 'system') visible.push(row);
        }
    }
    let selected = visible;
    if (query.range) selected = selected.slice(query.range[0], Math.min(selected.length, query.range[1]));
    else if (query.before != null) {
        const index = selected.findIndex(row => row.id === query.before || row.messageId === query.before);
        if (index >= 0) selected = selected.slice(0, index);
    } else if (query.after != null) {
        const index = selected.findIndex(row => row.id === query.after || row.messageId === query.after);
        if (index >= 0) selected = selected.slice(index + 1);
    }
    selected = selected.slice(-query.limit);
    // getMvuDataForMessage treats numeric IDs as raw array indices. For strings,
    // the earliest match across id, messageId and String(rawIndex) wins, even if
    // that row is a system message or a duplicate ID before the selected row.
    function variableIndex(row) {
        const ref = row.id || row.messageId || row.index;
        if (typeof ref === 'number') return Number.isInteger(ref) && ref >= 0 && ref < count ? ref : null;
        const byId = firstIds.get(ref), number = Number(String(ref));
        const byPosition = Number.isInteger(number) && number >= 0 && number < count && String(number) === String(ref) ? number : undefined;
        if (byId === undefined) return byPosition ?? null;
        return byPosition === undefined ? byId : Math.min(byId, byPosition);
    }
    const positions = selected.map(variableIndex);
    check(); return { selected, positions, count, metadataBytes };
}

export async function readRecordFrontendMessages(snapshot, conversation, { query, normalizeData, applyContent,
    maxScan = 10000, maxMetadataBytes = 2 * 1024 * 1024, maxBodyBytes = 8 * 1024 * 1024,
    maxOutputBytes = 16 * 1024 * 1024, mvu = {}, signal } = {}) {
    if (typeof normalizeData !== 'function' || typeof applyContent !== 'function') throw new TypeError('MVU interpreter required');
    positive(maxScan, 1000000, 'message scan limit'); positive(maxMetadataBytes, 64 * 1024 * 1024, 'message metadata budget');
    positive(maxBodyBytes, 64 * 1024 * 1024, 'message body budget'); positive(maxOutputBytes, 64 * 1024 * 1024, 'message output budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Frontend message read cancelled', 'AbortError'); };
    const { selected, positions, count, metadataBytes } = await selectRecordFrontendMessages(snapshot, conversation, { query, maxScan, maxMetadataBytes, signal });
    let bodyBytes = 0;
    const variables = await readRecordMvuSnapshots(snapshot, conversation, { ...mvu, indices: positions.filter(i => i !== null),
        includeCurrent: positions.includes(null), normalizeData, applyContent, signal });
    const byIndex = new Map(variables.states.map(state => [state.index, state.data]));
    const result = [];
    for (let i = 0; i < selected.length; i++) {
        check(); const row = selected[i];
        if (bodyBytes >= maxBodyBytes) throw fail('RECORD_READ_BUDGET', 'Frontend message body budget exceeded');
        const value = await snapshot.readFields(row.handle, ['content', 'name', 'createdAt'], { maxBytes: maxBodyBytes - bodyBytes });
        bodyBytes += value.bytesRead;
        result.push({ id: row.id || row.messageId || String(i), role: row.role || 'assistant',
            content: String(value.data.content == null ? '' : value.data.content), name: value.data.name || '',
            mesid: row.index, createdAt: value.data.createdAt || null,
            data: positions[i] === null ? variables.current : byIndex.get(positions[i]) });
    }
    // Clone repeated variable references independently, and bound the entire RPC
    // payload including escaping and copies of the same state in several rows.
    const decoder = new TextDecoder(), pieces = []; let outputBytes = 0;
    for await (const chunk of createFullBackupByteStream(result, { signal, chunkBytes: 4096 })) {
        outputBytes += chunk.byteLength;
        if (outputBytes > maxOutputBytes) throw fail('RECORD_READ_BUDGET', 'Frontend message output budget exceeded');
        pieces.push(decoder.decode(chunk, { stream: true }));
    }
    check(); pieces.push(decoder.decode());
    return Object.freeze({ messages: Object.freeze(JSON.parse(pieces.join(''))), scanned: count, metadataBytes, bodyBytes,
        outputBytes, mvuScanned: variables.scanned, mvuBytesRead: variables.bytesRead });
}

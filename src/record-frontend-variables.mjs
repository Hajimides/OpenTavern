import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);
const reserved = new Set(['stat_data', 'display_data', 'schema', 'initialized_lorebooks', '__proto__', 'prototype', 'constructor']);
function positive(value, maximum, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid ' + name);
}
export function frontendRecordDomId(row, index) {
    const raw = row.id || row.messageId;
    return String(raw == null || raw === '' ? index : raw).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'message';
}
export function captureFrontendVariableReference(ref) {
    if (ref == null) return Object.freeze({ default: true });
    const value = ref && ref.id ? ref.id : ref;
    if (!scalar(value) && (Array.isArray(value) ? value.length > 200 || value.some(item => !scalar(item))
        : ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) throw new TypeError('JSON message reference required');
    let text;
    if (Array.isArray(value)) {
        const parts = []; let length = Math.max(0, value.length - 1);
        for (const item of value) {
            const part = item == null ? '' : String(item); length += part.length;
            if (length > 4096) throw new RangeError('Message reference too long');
            parts.push(part);
        }
        text = parts.join(',');
    } else text = String(value);
    if (text.length > 4096) throw new RangeError('Message reference too long');
    return Object.freeze({ value: scalar(value) ? value : undefined, text, scalar: scalar(value) });
}

export async function readRecordFrontendVariables(snapshot, conversation, sourceIndex, { reference, normalizeData, applyContent,
    maxScan = 10000, maxMetadataBytes = 2 * 1024 * 1024, maxLocalBytes = 2 * 1024 * 1024,
    maxLocalEntries = 10000, maxOutputBytes = 8 * 1024 * 1024, bootstrap = false, mvu = {}, signal } = {}) {
    positive(maxScan, 1000000, 'variable identity scan limit'); positive(maxMetadataBytes, 64 * 1024 * 1024, 'variable identity budget');
    positive(maxLocalBytes, 64 * 1024 * 1024, 'local variable budget'); positive(maxLocalEntries, 1000000, 'local variable count');
    positive(maxOutputBytes, 64 * 1024 * 1024, 'variable output budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Frontend variable read cancelled', 'AbortError'); };
    check(); const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    const count = await snapshot.arrayLength(history);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Variable identity scan limit exceeded');
    const rows = []; let metadataBytes = 0;
    for (let offset = 0; offset < count; offset += 200) {
        check(); const block = await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) });
        for (const handle of block.items) {
            check(); if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message requires normalization');
            if (metadataBytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Variable identity budget exceeded');
            const fields = await snapshot.readFields(handle, ['id', 'messageId'], { maxBytes: Math.min(16384, maxMetadataBytes - metadataBytes) });
            metadataBytes += fields.bytesRead;
            if (!scalar(fields.data.id) || !scalar(fields.data.messageId)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message IDs require normalization');
            rows.push(fields.data);
        }
    }
    let ref = reference;
    if (ref.default) {
        const source = rows[sourceIndex];
        if (!source) throw fail('RECORD_MISSING', 'Frame message not found');
        const wanted = frontendRecordDomId(source, sourceIndex);
        const matched = rows.find((row, index) => String(row.id || row.messageId || '') === wanted || frontendRecordDomId(row, index) === wanted);
        // The old RPC passes the message object itself when id is falsy. It
        // does not fall back to messageId here, unlike getChatMessages.
        if (bootstrap) {
            const value = matched && (matched.id || matched.messageId);
            // Unlike the variables RPC, bootstrap passes messageId as fallback
            // and does not add local ST variables to the historical MVU data.
            ref = value == null ? { scalar: false, text: '[object Object]' } : captureFrontendVariableReference(value);
        } else ref = matched?.id ? captureFrontendVariableReference(matched.id) : { scalar: false, text: '[object Object]' };
    }
    let index = -1;
    if (ref.scalar && typeof ref.value === 'number') {
        if (Number.isInteger(ref.value) && ref.value >= 0 && ref.value < count) index = ref.value;
    } else {
        index = rows.findIndex((row, i) => ref.scalar && (row.id === ref.value || row.messageId === ref.value) || String(i) === ref.text);
    }
    const states = await readRecordMvuSnapshots(snapshot, conversation, { ...mvu, indices: index < 0 ? [] : [index],
        includeCurrent: index < 0, normalizeData, applyContent, signal });
    let data = index < 0 ? states.current : states.states[0].data;
    let localBytes = 0, localKeyBytes = 0;
    const vars = bootstrap ? null : await snapshot.field(conversation, 'stLocalVars');
    if (vars?.kind === 'object') {
        data = normalizeData(data);
        if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.then === 'function') throw new TypeError('Synchronous MVU data required');
        const entries = await snapshot.objectEntries(vars, { maxEntries: maxLocalEntries, maxBytes: maxLocalBytes, signal });
        localKeyBytes = entries.bytesRead;
        for (const { key } of entries.items) {
            check(); if (reserved.has(key) || typeof data[key] !== 'undefined') continue;
            if (localBytes + localKeyBytes >= maxLocalBytes) throw fail('RECORD_READ_BUDGET', 'Local variable read budget exceeded');
            const fields = await snapshot.readFields(vars, [key], { maxBytes: maxLocalBytes - localKeyBytes - localBytes });
            localBytes += fields.bytesRead; data[key] = fields.data[key];
        }
    }
    const decoder = new TextDecoder(), pieces = []; let outputBytes = 0;
    for await (const chunk of createFullBackupByteStream(data, { signal, chunkBytes: 4096 })) {
        outputBytes += chunk.byteLength;
        if (outputBytes > maxOutputBytes) throw fail('RECORD_READ_BUDGET', 'Frontend variable output budget exceeded');
        pieces.push(decoder.decode(chunk, { stream: true }));
    }
    check(); pieces.push(decoder.decode());
    return Object.freeze({ data: JSON.parse(pieces.join('')), messageIndex: index < 0 ? null : index,
        scanned: count, metadataBytes, localBytes, localKeyBytes, outputBytes, mvuScanned: states.scanned, mvuBytesRead: states.bytesRead });
}

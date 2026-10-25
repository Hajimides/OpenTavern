import { readRecordSummaryCoverage } from './record-summary-coverage.mjs';
import { replayRecordMvuDeletion } from './record-mvu-snapshots.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);

export async function planRecordMessageDelete(snapshot, { conversationKey, messageIndex, confirmed = false, now = Date.now(),
    normalizeData, applyContent, maxScan = 10000, maxMetadataBytes = 2 * 1024 * 1024, summaries = {}, replay = {}, allowEmpty = false, signal } = {}) {
    if (typeof conversationKey !== 'string' || !conversationKey || ['__proto__', 'prototype', 'constructor'].includes(conversationKey) ||
        !Number.isSafeInteger(messageIndex) || messageIndex < 0 || typeof confirmed !== 'boolean' || !Number.isFinite(now)) throw new TypeError('Invalid message deletion');
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 1000000 || !Number.isSafeInteger(maxMetadataBytes) || maxMetadataBytes < 1 || maxMetadataBytes > 64 * 1024 * 1024) throw new RangeError('Invalid deletion budget');
    summaries = { ...summaries }; replay = { ...replay };
    const check = () => { if (signal?.aborted) throw new DOMException('Message deletion cancelled', 'AbortError'); };
    let bytesRead = 0;
    async function fields(handle, keys) {
        check(); if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Deletion metadata requires normalization');
        if (bytesRead >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Deletion metadata budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: maxMetadataBytes - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    check();
    const collection = await snapshot.field(snapshot.root, 'conversations'), conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const list = await snapshot.field(conv, 'messages');
    if (list?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'History requires normalization');
    const count = await snapshot.arrayLength(list);
    if (messageIndex >= count) throw fail('RECORD_MISSING', 'Message not found');
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Deletion scan budget exceeded');
    const headers = [];
    for (let offset = 0; offset < count; offset += 200) {
        for (const handle of (await snapshot.arrayPage(list, { offset, limit: Math.min(200, count - offset) })).items) {
            const header = await fields(handle, ['id', 'messageId', 'role', 'stage', 'parentId']);
            if (![header.id, header.messageId, header.parentId].every(scalar)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Deletion identity requires scalar fields');
            headers.push(header);
        }
    }
    const target = headers[messageIndex], removed = new Set([messageIndex]);
    if (!['user', 'assistant'].includes(target.role)) throw fail('RECORD_MUTATION_BLOCKED', 'Only displayed user/assistant messages can be deleted');
    if (target.role === 'user') {
        for (let i = messageIndex + 1; i < Math.min(count, messageIndex + 3) && headers[i].role === 'assistant'; i++) removed.add(i);
    } else if (target.stage !== 'second') {
        if (!target.id) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Main reply identity required');
        headers.forEach((row, index) => { if (row.role === 'assistant' && row.stage === 'second' && row.parentId === target.id) removed.add(index); });
    }
    const removedIndices = [...removed].sort((a, b) => a - b);
    if (!confirmed) throw Object.assign(fail('RECORD_CONFIRM_REQUIRED', 'Confirm message deletion'), {
        extraCount: removed.size - 1, removedMessages: removed.size, messageIndex, conversationKey, messageId: target.id || target.messageId || String(messageIndex)
    });
    const coverage = await readRecordSummaryCoverage(snapshot, conv, { ...summaries, excludedIndices: removedIndices, signal });
    const header = await fields(conv, ['id', 'favoriteMessageIds']);
    if (!scalar(header.id)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Conversation identity requires scalar data');
    const live = new Set(), seen = new Set();
    headers.forEach((row, index) => { if (!removed.has(index) && row.role !== 'system') {
        if (row.id) live.add(String(row.id)); if (row.messageId) live.add(String(row.messageId));
    } });
    const favorites = (Array.isArray(header.favoriteMessageIds) ? header.favoriteMessageIds : []).filter(value => {
        const id = String(value || ''); if (!id || seen.has(id)) return false;
        seen.add(id); return live.has(String(value));
    });
    const base = ['conversations', conversationKey], operations = coverage.invalid.map(index => ({ op: 'set', path: [...base, 'summaries', index, 'status'], value: 'invalid' }));
    const mvu = await snapshot.field(conv, 'mvu');
    const hasMvu = mvu && (mvu.kind !== 'scalar' || (await fields(conv, ['mvu'])).mvu);
    if (hasMvu) {
        const result = await replayRecordMvuDeletion(snapshot, conv,
            { ...replay, indices: [count - 1], includeCurrent: false, normalizeData, applyContent, signal }, removedIndices);
        operations.push({ op: 'set', path: [...base, 'mvu', 'current'], value: result.states[0].data });
    }
    // Descending splices preserve source positions for noncontiguous children.
    for (const index of removedIndices.slice().reverse()) operations.push({ op: 'splice', path: [...base, 'messages'], index, deleteCount: 1, items: [] });
    operations.push({ op: 'set', path: [...base, 'favoriteMessageIds'], value: favorites }, { op: 'set', path: [...base, 'updated'], value: now },
        { op: 'set', path: [...base, '_wiCache'], value: null }, { op: 'set', path: [...base, '_lastRenderedVisibleCount'], value: 0 });
    check(); return { changed: true, operations, emptyMvu: !hasMvu && allowEmpty === true, effects: {
        conversationKey, messageIndex: Math.min(messageIndex, count - removed.size - 1), removedIndices,
        invalidateWorldInfo: true, refreshFavorites: true,
        messageDeleted: { chatId: header.id, messageId: target.id || target.messageId || String(messageIndex), originalIndex: messageIndex }
    } };
}

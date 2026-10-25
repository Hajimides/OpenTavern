import { frontendRecordDomId } from './record-frontend-variables.mjs';
import { captureRecordMvuValue } from './record-mvu-replace.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
const methods = new Set(['replaceMvuData', 'replaceVariables', 'updateVariablesWith', 'patchMvuData']);
export function captureRecordFrontendMvuWrite({ method, value } = {}) {
    if (!methods.has(method)) throw fail('RECORD_RPC_UNSUPPORTED', 'Unknown variable write method');
    if (method === 'patchMvuData' ? !Array.isArray(value) : !plain(value)) throw new TypeError('Invalid variable write argument');
    return { method, value: method === 'patchMvuData' ? captureRecordMvuValue({ value }).value : captureRecordMvuValue(value) };
}

export function computeRecordFrontendMvuWrite(request, current, { normalizeData, mergeData, applyPatch } = {}) {
    if (request.method === 'replaceMvuData' || request.method === 'replaceVariables') return { changed: true, value: request.value, result: true };
    if (request.method === 'updateVariablesWith') {
        if (typeof normalizeData !== 'function' || typeof mergeData !== 'function') throw new TypeError('MVU merge interpreter required');
        let next = normalizeData(current), updates = request.value;
        if (!plain(next) || typeof next.then === 'function') throw new TypeError('Synchronous MVU data required');
        if (plain(updates.stat_data) || plain(updates.display_data) || plain(updates.schema)) next = mergeData(next, updates);
        else next.stat_data = mergeData(next.stat_data, updates);
        return { changed: true, value: captureRecordMvuValue(next), result: true };
    }
    if (typeof applyPatch !== 'function') throw new TypeError('MVU patch interpreter required');
    const patched = applyPatch(current, request.value);
    if (!plain(patched) || !Array.isArray(patched.commands) || !Array.isArray(patched.errors)) throw new TypeError('Synchronous MVU patch result required');
    const errors = patched.errors.map(error => ({ index: error.index, reason: error.reason }));
    if (!patched.commands.some(command => command.op !== 'test')) {
        if (errors.length) throw new Error('Mvu.patch rejected all operations: ' + JSON.stringify(errors));
        return { changed: false, result: true };
    }
    return { changed: true, value: captureRecordMvuValue(patched.data), result: errors.length ? { applied: patched.commands.length, errors } : true };
}

// The legacy frame locator and manual-variable locator have different rules.
// Resolve both against headers, never assume the frame's raw row is the target.
export async function readRecordFrontendWriteTarget(snapshot, conversation, sourceIndex,
    { maxScan = 10000, maxBytes = 2 * 1024 * 1024, signal } = {}) {
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 1000000 ||
        !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) throw new RangeError('Invalid write target budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Write target resolution cancelled', 'AbortError'); };
    let bytesRead = 0; const rows = [];
    async function fields(handle, names) {
        check(); if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Write target metadata exceeds budget');
        const result = await snapshot.readFields(handle, names, { maxBytes: Math.min(16384, maxBytes - bytesRead) });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    const conv = await fields(conversation, ['id']);
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    const total = await snapshot.arrayLength(history);
    if (total > maxScan) throw fail('RECORD_READ_BUDGET', 'Write target scan exceeds budget');
    for (let offset = 0; offset < total; offset += 200) {
        for (const handle of (await snapshot.arrayPage(history, { offset, limit: Math.min(200, total - offset) })).items) {
            if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message requires normalization');
            const row = await fields(handle, ['id', 'messageId', 'role']);
            if ([row.id, row.messageId, conv.id].some(value => value != null && !['string', 'number', 'boolean'].includes(typeof value))) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message identity requires scalar fields');
            rows.push(row);
        }
    }
    const source = rows[sourceIndex];
    if (!source) throw fail('RECORD_MISSING', 'Frame message not found');
    const domId = frontendRecordDomId(source, sourceIndex);
    const matchedIndex = rows.findIndex((row, index) => String(row.id || row.messageId || '') === domId || frontendRecordDomId(row, index) === domId);
    const matched = rows[matchedIndex];
    if (matched?.role !== 'assistant') throw new Error('Variable writes are limited to the current assistant message');
    const ref = matched.id != null ? matched.id : matchedIndex;
    if (ref === '') throw new Error('Variable update was rejected');
    const messageIndex = typeof ref === 'number' ? Number.isInteger(ref) && ref >= 0 && ref < rows.length ? ref : -1
        : rows.findIndex((row, index) => row.id != null && row.id === ref || String(index) === String(ref));
    if (messageIndex < 0) throw new Error('Variable update was rejected');
    // Numeric legacy IDs can redirect to a user row. Do not grant a card an
    // assistant-only write capability for that malformed target.
    if (rows[messageIndex].role !== 'assistant') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Variable write reference redirects to a non-assistant message');
    check(); return Object.freeze({ messageIndex, matchedIndex, messageId: rows[messageIndex].id ?? null,
        writerKey: String(conv.id || '') + ':' + String(matched.id || matched.messageId || matchedIndex), bytesRead, scanned: rows.length });
}

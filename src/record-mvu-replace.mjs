import { replayRecordMvuReplacement } from './record-mvu-snapshots.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
const unsafe = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);

// Capture before the application's first await, with the legacy serialized
// UTF-16 limit. Reject accessors/cycles rather than executing caller code.
export function captureRecordMvuValue(value) {
    if (!plain(value)) throw new TypeError('Variable update must be an object');
    let size = 0, nodes = 0; const ancestors = new Set(), maximum = 1024 * 1024;
    function charge(n) { size += n; if (size > maximum) throw fail('RECORD_READ_BUDGET', 'Variable update exceeds serialized limit'); }
    function text(value) { if (value.length > maximum) throw fail('RECORD_READ_BUDGET', 'Variable text exceeds limit'); charge(JSON.stringify(value).length); return value; }
    function copy(value, depth = 0) {
        if (++nodes > 200000 || depth > 128) throw fail('RECORD_READ_BUDGET', 'Variable structure exceeds limit');
        if (typeof value === 'string') return text(value);
        if (value === null || typeof value === 'boolean' || typeof value === 'number') {
            const result = typeof value === 'number' && !Number.isFinite(value) ? null : value;
            charge(JSON.stringify(result).length); return result;
        }
        if ((!plain(value) && !Array.isArray(value)) || ancestors.has(value)) throw new TypeError('Variables require acyclic JSON data');
        ancestors.add(value); charge(2);
        try {
            if (Array.isArray(value)) {
                if (value.length > 200000) throw fail('RECORD_READ_BUDGET', 'Variable array exceeds limit');
                const result = [];
                for (let i = 0; i < value.length; i++) {
                    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
                    if (descriptor && !('value' in descriptor)) throw new TypeError('Variable accessors are not allowed');
                    if (i) charge(1); result.push(copy(descriptor?.value ?? null, depth + 1));
                }
                return result;
            }
            const result = {}; let count = 0;
            for (const key of Object.keys(value)) {
                if (unsafe.has(key)) throw new TypeError('Reserved variable field');
                const descriptor = Object.getOwnPropertyDescriptor(value, key);
                if (!('value' in descriptor)) throw new TypeError('Variable accessors are not allowed');
                if (descriptor.value === undefined) continue;
                if (count++) charge(1); text(key); charge(1);
                result[key] = copy(descriptor.value, depth + 1);
            }
            return result;
        } finally { ancestors.delete(value); }
    }
    return copy(value);
}

// Atomic storage change only. The caller owns authorization, single-card writer
// arbitration, and delivery of these effects after durable flush.
export async function planRecordMvuReplace(snapshot, { conversationKey, messageIndex, value, normalizeData, applyContent,
    now = Date.now(), signal, replay = {}, allowEmpty = false } = {}) {
    if (typeof conversationKey !== 'string' || !conversationKey || unsafe.has(conversationKey) ||
        !Number.isSafeInteger(messageIndex) || messageIndex < 0 || !Number.isFinite(now) ||
        typeof normalizeData !== 'function' || typeof applyContent !== 'function') throw new TypeError('Invalid MVU replacement');
    const captured = captureRecordMvuValue(value), limits = { ...replay };
    const check = () => { if (signal?.aborted) throw new DOMException('Variable replacement cancelled', 'AbortError'); };
    check();
    const collection = await snapshot.field(snapshot.root, 'conversations');
    const conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const history = await snapshot.field(conv, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    const total = await snapshot.arrayLength(history);
    if (messageIndex >= total) throw fail('RECORD_MISSING', 'Message not found');
    const message = (await snapshot.arrayPage(history, { offset: messageIndex, limit: 1 })).items[0];
    if (message.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message requires normalization');
    const { data: header } = await snapshot.readFields(message, ['id', 'role', 'swipe_id'], { maxBytes: 16384 });
    if (header.role !== 'assistant') throw new TypeError('Variable writes require an assistant message');
    const data = normalizeData(captured);
    if (!plain(data) || typeof data.then === 'function') throw new TypeError('Synchronous MVU normalization required');
    const swipes = await snapshot.field(message, 'swipes');
    const count = swipes?.kind === 'array' ? await snapshot.arrayLength(swipes) : 0;
    const selected = Number(header.swipe_id), swipeIndex = count ? Number.isInteger(selected) && selected >= 0 && selected < count ? selected : 0 : null;
    const mvu = await snapshot.field(conv, 'mvu');
    const emptyMvu = allowEmpty === true && (!mvu || mvu.kind === 'scalar' &&
        !(await snapshot.readFields(conv, ['mvu'], { maxBytes: 16384 })).data.mvu);
    const result = emptyMvu ? null : await replayRecordMvuReplacement(snapshot, conv,
        { maxStateBytes: 8 * 1024 * 1024, ...limits, indices: [total - 1], includeCurrent: false, normalizeData, applyContent, signal },
        { index: messageIndex, data });
    check();
    const base = ['conversations', conversationKey], target = [...base, 'messages', messageIndex];
    const operations = [
        { op: 'set', path: [...target, 'mvuManualData'], value: data },
        swipeIndex === null ? { op: 'remove', path: [...target, 'mvuManualSwipeId'] } : { op: 'set', path: [...target, 'mvuManualSwipeId'], value: swipeIndex },
        ...(result ? [{ op: 'set', path: [...base, 'mvu', 'current'], value: result.states[0].data }] : []),
        { op: 'set', path: [...base, 'updated'], value: now }
    ];
    return { changed: true, operations, emptyMvu, effects: { conversationKey, messageIndex,
        mvuUpdate: { commands: [], variables: data, messageId: header.id ?? null, manual: true } } };
}

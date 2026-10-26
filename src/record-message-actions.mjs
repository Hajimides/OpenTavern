import { createRecordSnapshotPreview } from './record-snapshot-preview.mjs';
import { planRecordMvuInitialization } from './record-mvu-initialize.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const normalize = message => fail('RECORD_NORMALIZATION_REQUIRED', message);
const unsafe = key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key);

async function target(snapshot, conversationKey, messageIndex, keys) {
    if (unsafe(conversationKey) || !Number.isSafeInteger(messageIndex) || messageIndex < 0) throw new TypeError('Invalid message action');
    const collection = await snapshot.field(snapshot.root, 'conversations'), conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const list = await snapshot.field(conv, 'messages');
    if (list?.kind !== 'array') throw normalize('History requires normalization');
    const handle = messageIndex < await snapshot.arrayLength(list) ? (await snapshot.arrayPage(list, { offset: messageIndex, limit: 1 })).items[0] : null;
    if (!handle || handle.kind !== 'object') throw fail('RECORD_MISSING', 'Message not found');
    return { conv, handle, data: (await snapshot.readFields(handle, keys, { maxBytes: 64 * 1024 })).data, base: ['conversations', conversationKey] };
}

// toggleMessageFavorite: the deduplicated favorite list with this row's id
// added or removed, and updated.
export async function planRecordFavoriteToggle(snapshot, { conversationKey, messageIndex, now, maxBytes = 4 * 1024 * 1024, signal } = {}) {
    if (!Number.isFinite(now)) throw new TypeError('Invalid favorite toggle');
    const { conv, data, base } = await target(snapshot, conversationKey, messageIndex, ['id', 'role']);
    if (data.role === 'system') throw fail('RECORD_MUTATION_BLOCKED', 'System rows cannot be favorited');
    // getMessageFavoriteId would assign a missing id first.
    if (!data.id) throw normalize('Message identity required');
    const id = String(data.id), stored = (await snapshot.readFields(conv, ['favoriteMessageIds'], { maxBytes })).data.favoriteMessageIds;
    if (signal?.aborted) throw new DOMException('Favorite toggle cancelled', 'AbortError');
    const seen = new Set(), ids = (Array.isArray(stored) ? stored : []).filter(value => {
        const key = String(value || ''); if (!key || seen.has(key)) return false; seen.add(key); return true;
    });
    const position = ids.indexOf(id), on = position === -1;
    if (on) ids.push(id); else ids.splice(position, 1);
    return { changed: true, operations: [{ op: 'set', path: [...base, 'favoriteMessageIds'], value: ids }, { op: 'set', path: [...base, 'updated'], value: now }],
        effects: { conversationKey, messageIndex, messageId: id, favorited: on } };
}

// switchGreetingSwipe: swipe position/content, the manual MVU owner, summary
// revision and invalidation, a forced MVU re-initialization on the swiped
// history (same batch), updated and _wiCache.
export async function planRecordGreetingSwipe(snapshot, { conversationKey, messageIndex, delta, now, initializedAt = now, mvu = {}, preview = {}, signal } = {}) {
    if (!Number.isSafeInteger(delta) || !Number.isFinite(now) || !Number.isFinite(initializedAt)) throw new TypeError('Invalid greeting swipe');
    const { conv, handle, data, base } = await target(snapshot, conversationKey, messageIndex, ['id', 'role', 'swipe_id', 'summaryRevision', 'mvuManualData', 'mvuManualSwipeId']);
    const swipes = await snapshot.field(handle, 'swipes'), length = swipes?.kind === 'array' ? await snapshot.arrayLength(swipes) : 0;
    if (data.role !== 'assistant' || length < 2) throw fail('RECORD_MUTATION_BLOCKED', 'Only greetings with alternatives can be swiped');
    const path = [...base, 'messages', messageIndex], operations = [];
    if (data.mvuManualData && !Number.isInteger(data.mvuManualSwipeId)) {
        const index = Number(data.swipe_id);
        operations.push({ op: 'set', path: [...path, 'mvuManualSwipeId'], value: Number.isInteger(index) && index >= 0 && index < length ? index : 0 });
    }
    let next = (Number(data.swipe_id) || 0) + delta;
    next = (next + length) % length;
    operations.push({ op: 'set', path: [...path, 'swipe_id'], value: next }, { op: 'copy', from: [...path, 'swipes', next], path: [...path, 'content'] },
        { op: 'set', path: [...path, 'summaryRevision'], value: (Number(data.summaryRevision) || 0) + 1 });
    // invalidateSummariesForMessage.
    const summaries = await snapshot.field(conv, 'summaries');
    if (data.id && summaries?.kind === 'array') {
        const total = await snapshot.arrayLength(summaries);
        for (let offset = 0; offset < total; offset += 200) {
            const page = (await snapshot.arrayPage(summaries, { offset, limit: Math.min(200, total - offset) })).items;
            for (let i = 0; i < page.length; i++) {
                if (signal?.aborted) throw new DOMException('Greeting swipe cancelled', 'AbortError');
                if (page[i].kind !== 'object') continue;
                const summary = (await snapshot.readFields(page[i], ['status', 'sourceMessages'], { maxBytes: 4 * 1024 * 1024 })).data;
                if (summary.status === 'valid' && Array.isArray(summary.sourceMessages) && summary.sourceMessages.some(source => source && source.id === data.id)) {
                    operations.push({ op: 'set', path: [...base, 'summaries', offset + i, 'status'], value: 'invalid' });
                }
            }
        }
    }
    // initializeMvuConversation(conv, true) when MVU exists, otherwise only when markers do.
    const state = await snapshot.field(conv, 'mvu');
    const present = state && (state.kind !== 'scalar' || (await snapshot.valueInfo(state)).truthy);
    const view = await createRecordSnapshotPreview(snapshot, operations, { ...preview, signal });
    const init = await planRecordMvuInitialization(view, { ...mvu, conversationKey, force: !!present, now: initializedAt, signal });
    operations.push(...init.operations);
    operations.push({ op: 'set', path: [...base, 'updated'], value: now }, { op: 'set', path: [...base, '_wiCache'], value: null });
    return { changed: true, operations, effects: { conversationKey, messageIndex, ...init.effects,
        messageSwiped: { chatId: (await snapshot.readFields(conv, ['id'], { maxBytes: 4096 })).data.id, messageId: data.id, swipeId: next } } };
}

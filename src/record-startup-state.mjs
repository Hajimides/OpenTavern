const fail = (code, message) => Object.assign(new Error(message), { code });
const reserved = new Set(['__proto__', 'prototype', 'constructor']);

// Conversation fields owned by record planners (or bulky runtime caches). They
// are neither loaded into memory nor written by the state sync.
export const RECORD_CONVERSATION_PLANNER_FIELDS = Object.freeze(['messages', 'summaries', 'mvu', 'stLocalVars', '_wiTimedEffects',
    '_pendingResponseRegeneration', '_wiCache']);
export const RECORD_STATE_PLAIN_SECTIONS = Object.freeze(['stateSchemaVersion', 'messageHistoryVersion', 'activeConvId', 'conversationOrder',
    'worldBookOrder', 'charactersMigrated']);
export const RECORD_STATE_MAP_SECTIONS = Object.freeze(['settings', 'characters', 'worldBooks']);

// The in-memory part of a record-mode state: every small section in full and
// one shell per conversation (all fields except the planner-owned ones),
// with each conversation's message count. Message bodies are never read here.
export async function readRecordStartupState(snapshot, { maxBytes = 256 * 1024 * 1024, maxConversations = 100000, signal } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 * 1024 * 1024) throw new RangeError('Invalid startup state budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Startup state read cancelled', 'AbortError'); };
    let bytesRead = 0;
    const remaining = () => { if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Startup state exceeds budget'); return maxBytes - bytesRead; };
    const state = {};
    for (const key of [...RECORD_STATE_PLAIN_SECTIONS, ...RECORD_STATE_MAP_SECTIONS]) {
        check(); const handle = await snapshot.field(snapshot.root, key);
        if (!handle) continue;
        const value = await snapshot.readWithStats(handle, { maxBytes: remaining() });
        bytesRead += value.bytesRead; state[key] = value.value;
    }
    const collection = await snapshot.field(snapshot.root, 'conversations');
    state.conversations = {};
    const messageCounts = {};
    if (collection) {
        if (collection.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Conversations require an object');
        const entries = await snapshot.objectEntries(collection, { maxEntries: maxConversations, maxBytes: Math.min(remaining(), 64 * 1024 * 1024), signal });
        bytesRead += entries.bytesRead;
        const skip = new Set(RECORD_CONVERSATION_PLANNER_FIELDS);
        for (const { key, handle } of entries.items) {
            check();
            if (reserved.has(key)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Reserved conversation key');
            if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Conversation requires an object');
            const names = (await snapshot.fields(handle)).filter(name => !skip.has(name));
            const shell = {};
            for (let i = 0; i < names.length; i += 200) {
                const part = await snapshot.readFields(handle, names.slice(i, i + 200), { maxBytes: remaining() });
                bytesRead += part.bytesRead;
                for (const name of names.slice(i, i + 200)) if (Object.prototype.hasOwnProperty.call(part.data, name)) shell[name] = part.data[name];
            }
            state.conversations[key] = shell;
            const history = await snapshot.field(handle, 'messages');
            messageCounts[key] = history?.kind === 'array' ? await snapshot.arrayLength(history) : 0;
        }
    }
    check(); return Object.freeze({ state, bytesRead, messageCounts: Object.freeze(messageCounts) });
}

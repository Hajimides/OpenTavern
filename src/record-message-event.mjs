const fail = (code, message) => Object.assign(new Error(message), { code });
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);

export async function readRecordMessageEvent(snapshot, { conversationKey, messageIndex, messageId } = {},
    { maxBytes = 16 * 1024 * 1024, maxHeaderBytes = 16384, signal } = {}) {
    if (typeof conversationKey !== 'string' || !conversationKey || !Number.isSafeInteger(messageIndex) || messageIndex < 0 || !messageId || !scalar(messageId)) throw new TypeError('Invalid message event identity');
    for (const [value, limit] of [[maxBytes, 256 * 1024 * 1024], [maxHeaderBytes, 1024 * 1024]]) {
        if (!Number.isSafeInteger(value) || value < 1 || value > limit) throw new RangeError('Invalid message event budget');
    }
    const check = () => { if (signal?.aborted) throw new DOMException('Message event read cancelled', 'AbortError'); };
    check(); const collection = await snapshot.field(snapshot.root, 'conversations');
    const conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Event conversation is missing');
    const history = await snapshot.field(conv, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Event history requires normalization');
    const message = await snapshot.field(history, messageIndex);
    if (message?.kind !== 'object') throw fail('RECORD_MISSING', 'Event message is missing');
    const header = await snapshot.readFields(conv, ['id'], { maxBytes: Math.min(maxBytes, maxHeaderBytes) });
    const identity = await snapshot.readFields(message, ['id'], { maxBytes: Math.min(maxBytes, maxHeaderBytes) });
    if (!scalar(header.data.id) || identity.data.id !== messageId) throw fail('RECORD_STALE_VIEW', 'Event message identity changed');
    const remaining = maxBytes - header.bytesRead - identity.bytesRead;
    if (remaining < 1) throw fail('RECORD_READ_BUDGET', 'Message event exceeds budget');
    const data = await snapshot.read(message, { maxBytes: remaining }); check();
    return { chatId: header.data.id, messageId, message: data };
}

// One consumer per controller. Retain a failed read's exact published snapshot;
// once materialized, release it before dispatch. Generic follow-up retries can
// reuse this receipt without delivering MESSAGE_UPDATED again.
export function createRecordMessageEventConsumer({ application, emit, readOptions = () => ({}) } = {}) {
    if (typeof application?.acquireCommittedRead !== 'function' || typeof emit !== 'function' || typeof readOptions !== 'function') throw new TypeError('Committed reader, emitter and read options required');
    let pending = null, delivered = null, running = null;
    function consume(receipt) {
        if (!receipt?.effects?.notifyMessageUpdated) return Promise.resolve(false);
        if (typeof receipt.id !== 'string' || !receipt.id || !receipt.head || !receipt.effects.messageUpdated) return Promise.reject(new TypeError('Saved message receipt required'));
        if (delivered === receipt.id) return Promise.resolve(true);
        if (pending && pending.id !== receipt.id) return Promise.reject(fail('RECORD_EFFECTS_PENDING', 'Finish the pending message event first'));
        if (running) return running;
        pending ||= { id: receipt.id, head: { ...receipt.head }, target: { ...receipt.effects.messageUpdated }, lease: null, payload: null };
        const attempt = pending;
        running = (async () => {
            if (!attempt.payload) {
                attempt.lease ||= await application.acquireCommittedRead({ head: attempt.head });
                const options = readOptions();
                if (!options || typeof options !== 'object' || typeof options.then === 'function') throw new TypeError('Synchronous event read options required');
                attempt.payload = await readRecordMessageEvent(attempt.lease.snapshot, attempt.target, { ...options });
            }
            if (attempt.lease) { await attempt.lease.release(); attempt.lease = null; }
            if (await emit(attempt.payload, receipt) === false) throw fail('RECORD_EVENT_DELIVERY', 'Message event dispatch was rejected');
            delivered = attempt.id; pending = null; return true;
        })().finally(() => { running = null; });
        return running;
    }
    return consume;
}

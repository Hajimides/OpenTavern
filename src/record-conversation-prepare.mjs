import { RecordValue } from './record-value.mjs';
import { createJsonRecordTreeWriter } from './json-record-tree.mjs';
import { normalizeRecordConversationHeader } from './record-conversation-header.mjs';
import { normalizeRecordMessageHistory } from './record-message-history.mjs';
import { normalizeRecordSummaries } from './record-summary.mjs';

// Owns only the derived private stages/readers. Incoming/local readers belong to
// the caller. close() is required after merge projection, and also on cancellation
// or planning failure. No prepared conversation is ever published as a head.
export function createRecordConversationPreparation(store, { expectedHead, ...options } = {}) {
    if (expectedHead === undefined) throw new TypeError('Observed head required');
    const resources = new Set();
    let busy = false, closed = false;
    const check = signal => { if (signal?.aborted) throw new DOMException('Conversation preparation cancelled', 'AbortError'); };
    async function release(resource) {
        if (resource.reader) { await resource.reader.close(); resource.reader = null; }
        await resource.stage.discard(); resources.delete(resource);
    }
    // into: a writer to emit the prepared conversation into directly, instead
    // of a private stage the caller then copies from; the result has no reader.
    async function prepareConversation({ id, reader, ref, signal = options.signal, into } = {}) {
        if (closed) throw new Error('Conversation preparation is closed');
        if (busy) throw new Error('Conversation preparation is already running');
        check(signal);
        if (ref?.kind !== 'object') return false;
        if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,80}$/i.test(id)) throw new TypeError('Expected normalized conversation ID');
        busy = true; let resource;
        try {
            // Sanitize on metadata access, before fingerprinting attachments.
            // Untouched subtrees are sanitized by writer.copy during projection.
            const value = RecordValue.from(reader, ref, { sanitize: true });
            if ((await value.get('messages'))?.kind !== 'array') return false;
            await value.set('id', id);
            const normalization = { ...options, signal };
            await normalizeRecordConversationHeader(value, normalization);
            await normalizeRecordMessageHistory(value, normalization);
            const { summaryCoverageRecovered } = await normalizeRecordSummaries(value, normalization);
            check(signal);
            if (into) return { reader: null, ref: await value.emit(into), summaryCoverageRecovered };
            resource = { stage: await store.createStaging({ expectedHead }), reader: null }; resources.add(resource);
            const writer = createJsonRecordTreeWriter(resource.stage, { signal });
            const preparedRef = await value.emit(writer); await writer.finish(preparedRef);
            check(signal);
            resource.reader = await resource.stage.openReader();
            check(signal);
            return { reader: resource.reader, ref: preparedRef, summaryCoverageRecovered };
        } catch (failure) {
            if (!resource && failure.code === 'RECORD_INVALID_CONVERSATION') return false;
            if (resource) {
                try { await release(resource); } catch (cleanupError) { failure.cleanupError = cleanupError; }
            }
            throw failure;
        } finally { busy = false; }
    }
    async function close() {
        if (busy) throw new Error('Cannot close running conversation preparation');
        closed = true;
        const errors = [];
        for (const resource of resources) {
            try { await release(resource); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, 'Conversation preparation cleanup incomplete');
    }
    return Object.freeze({ prepareConversation, close });
}

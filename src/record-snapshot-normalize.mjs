import { createJsonRecordTreeReader, createJsonRecordTreeWriter } from './json-record-tree.mjs';
import { createRecordConversationPreparation } from './record-conversation-prepare.mjs';

export const RECORD_NORMALIZATION_VERSION = 1;
const marker = 'recordNormalizationVersion';
const conversationId = /^[a-z0-9][a-z0-9-]{0,80}$/i;

// Snapshot migration copies the stored JSON as it is, while the page has
// always normalized a conversation when loading it into memory. Record storage
// does that once: one generation with every conversation normalized (header,
// message history with active versions synced as the page exports them,
// summaries) and all other fields shared by reference. The
// root marker lets an interrupted pass run again; null means nothing to do.
export async function normalizeRecordSnapshot(store, head, { makeId, now, writerId = '', signal, onProgress } = {}) {
    if (!head) throw new TypeError('Published head required');
    const check = () => { if (signal?.aborted) throw new DOMException('Snapshot normalization cancelled', 'AbortError'); };
    const reader = await store.openReader(head), tree = createJsonRecordTreeReader(reader);
    let preparation = null, stage = null;
    try {
        const root = await tree.root();
        if (root.kind !== 'object') throw Object.assign(new Error('Snapshot root requires an object'), { code: 'RECORD_NORMALIZATION_REQUIRED' });
        const done = await tree.get(root, marker);
        if (done?.kind === 'scalar' && await tree.materialize(done, { maxBytes: 64 }) >= RECORD_NORMALIZATION_VERSION) return null;
        preparation = createRecordConversationPreparation(store, { expectedHead: head, ...(makeId ? { makeId } : {}), ...(now ? { now } : {}),
            syncActiveVersions: true, signal });
        stage = await store.createStaging({ expectedHead: head, writerId });
        const writer = createJsonRecordTreeWriter(stage, { signal }), fields = [];
        let normalized = 0;
        for await (const { key, child } of tree.properties(root)) {
            check();
            if (key === marker) continue;
            if (key !== 'conversations' || child.kind !== 'object') { fields.push({ key, child: await writer.copy(reader, child) }); continue; }
            const entries = [], total = (await tree.metadata(child)).count;
            for await (const { key: id, child: conv } of tree.properties(child)) {
                check();
                // Keys the preparation cannot own stay as they are.
                const prepared = conversationId.test(id) ? await preparation.prepareConversation({ id, reader, ref: conv, signal, into: writer }) : false;
                entries.push({ key: id, child: prepared ? prepared.ref : await writer.copy(reader, conv) });
                if (typeof onProgress === 'function') onProgress(++normalized, total);
            }
            fields.push({ key, child: await writer.object(entries) });
        }
        fields.push({ key: marker, child: await writer.value(RECORD_NORMALIZATION_VERSION) });
        await writer.finish(await writer.object(fields)); check();
        const published = await stage.publish(); stage = null;
        return published;
    } catch (error) {
        if (stage) try { await stage.discard(); } catch (cleanupError) { error.cleanupError = cleanupError; }
        throw error;
    } finally {
        if (preparation) await preparation.close();
        await reader.close();
    }
}

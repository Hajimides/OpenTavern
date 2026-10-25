import { createRecordSnapshotPreview } from './record-snapshot-preview.mjs';
import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';
import { readRecordSummaryCoverage } from './record-summary-coverage.mjs';

// Complete dependent state before admitting one atomic message batch. The
// preview is never published; source/hash failures cannot commit half an edit.
export async function completeRecordMessageMutation(snapshot, plan, { conversationKey, normalizeData, applyContent,
    replay = {}, preview = {}, summaries = {}, signal } = {}) {
    if (!plan.changed) return plan;
    replay = { ...replay }; preview = { ...preview }; summaries = { ...summaries };
    const collection = await snapshot.field(snapshot.root, 'conversations'), conversation = await snapshot.field(collection, conversationKey);
    const mvu = await snapshot.field(conversation, 'mvu'), summaryList = await snapshot.field(conversation, 'summaries');
    const present = mvu && (mvu.kind !== 'scalar' || (await snapshot.readFields(conversation, ['mvu'], { maxBytes: 16384 })).data.mvu);
    const hasSummaries = summaryList && (summaryList.kind !== 'array' || await snapshot.arrayLength(summaryList) > 0);
    if (!present && !hasSummaries) return { ...plan, effects: { ...plan.effects, rebuildMvu: false } };
    const view = await createRecordSnapshotPreview(snapshot, plan.operations, { ...preview, signal });
    const conv = await view.field(await view.field(view.root, 'conversations'), conversationKey);
    const operations = [...plan.operations], effects = { ...plan.effects, rebuildMvu: false };
    if (hasSummaries) {
        const coverage = await readRecordSummaryCoverage(view, conv, { ...summaries, excludedIndices: [], signal });
        for (const index of coverage.invalid) operations.push({ op: 'set', path: ['conversations', conversationKey, 'summaries', index, 'status'], value: 'invalid' });
        effects.summariesRevalidated = true;
    }
    if (present) {
        const history = await view.field(conv, 'messages'), count = await view.arrayLength(history);
        // An edit/switch always retains its target message.
        if (!count) throw new TypeError('Message mutation must retain its target');
        const result = await readRecordMvuSnapshots(view, conv, { ...replay, indices: [count - 1], includeCurrent: false, normalizeData, applyContent, signal });
        operations.push({ op: 'set', path: ['conversations', conversationKey, 'mvu', 'current'], value: result.states[0].data }); effects.mvuRebuilt = true;
    }
    return { ...plan, operations, effects };
}

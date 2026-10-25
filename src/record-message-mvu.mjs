import { createRecordSnapshotPreview } from './record-snapshot-preview.mjs';
import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';

// Complete dependent variable state before admitting one atomic message batch.
// No preview is published and no follow-up save is needed after an edit/switch.
export async function completeRecordMessageMvu(snapshot, plan, { conversationKey, normalizeData, applyContent, replay = {}, preview = {}, signal } = {}) {
    if (!plan.changed) return plan;
    replay = { ...replay }; preview = { ...preview };
    const collection = await snapshot.field(snapshot.root, 'conversations'), conversation = await snapshot.field(collection, conversationKey);
    const mvu = await snapshot.field(conversation, 'mvu');
    const present = mvu && (mvu.kind !== 'scalar' || (await snapshot.readFields(conversation, ['mvu'], { maxBytes: 16384 })).data.mvu);
    if (!present) return { ...plan, effects: { ...plan.effects, rebuildMvu: false } };
    const view = await createRecordSnapshotPreview(snapshot, plan.operations, { ...preview, signal });
    const conv = await view.field(await view.field(view.root, 'conversations'), conversationKey);
    const history = await view.field(conv, 'messages'), count = await view.arrayLength(history);
    // An edit/switch always retains its target message.
    if (!count) throw new TypeError('Message mutation must retain its target');
    const result = await readRecordMvuSnapshots(view, conv, { ...replay, indices: [count - 1], includeCurrent: false, normalizeData, applyContent, signal });
    return { ...plan, operations: [...plan.operations, { op: 'set', path: ['conversations', conversationKey, 'mvu', 'current'], value: result.states[0].data }],
        effects: { ...plan.effects, rebuildMvu: false, mvuRebuilt: true } };
}

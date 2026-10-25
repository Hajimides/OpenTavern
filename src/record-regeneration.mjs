import { createRecordSnapshotPreview } from './record-snapshot-preview.mjs';
import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';
import { copyRecordResponseSnapshot } from './record-assistant-message.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const normalize = message => fail('RECORD_NORMALIZATION_REQUIRED', message);
const unsafe = key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key);

async function begin(snapshot, conversationKey, { maxScan, maxMetadataBytes, signal }) {
    if (unsafe(conversationKey)) throw new TypeError('Invalid conversation');
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 10000000 || !Number.isSafeInteger(maxMetadataBytes) || maxMetadataBytes < 1 ||
        maxMetadataBytes > 64 * 1024 * 1024) throw new RangeError('Invalid regeneration budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Regeneration cancelled', 'AbortError'); };
    let bytesRead = 0;
    async function fields(handle, keys) {
        check(); if (handle?.kind !== 'object') return {};
        if (bytesRead >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Regeneration metadata budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: maxMetadataBytes - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    const collection = await snapshot.field(snapshot.root, 'conversations'), conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const list = await snapshot.field(conv, 'messages');
    if (list?.kind !== 'array') throw normalize('History requires normalization');
    const count = await snapshot.arrayLength(list);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Regeneration scan limit exceeded');
    const headers = [];
    for (let offset = 0; offset < count; offset += 200) {
        for (const handle of (await snapshot.arrayPage(list, { offset, limit: Math.min(200, count - offset) })).items) {
            if (handle.kind !== 'object') throw normalize('Message requires normalization');
            headers.push({ handle, ...await fields(handle, ['id', 'role', 'stage', 'parentId', 'activeResponseVersion', 'speaker']) });
        }
    }
    return { check, fields, conv, headers, base: ['conversations', conversationKey] };
}

// rebuildMvuSnapshots on the planned history, plus the conversation markers
// every regeneration step writes (updated, _wiCache, _lastRenderedVisibleCount).
async function finish(snapshot, context, operations, { now, normalizeData, applyContent, replay = {}, preview = {}, signal }) {
    const { conv, base } = context;
    const mvu = await snapshot.field(conv, 'mvu');
    if (mvu && (mvu.kind !== 'scalar' || (await snapshot.valueInfo(mvu)).truthy)) {
        const view = await createRecordSnapshotPreview(snapshot, operations, { ...preview, signal });
        const planned = await view.field(await view.field(view.root, 'conversations'), base[1]);
        const count = await view.arrayLength(await view.field(planned, 'messages'));
        let current;
        if (count) current = (await readRecordMvuSnapshots(view, planned, { ...replay, indices: [count - 1], includeCurrent: false, normalizeData, applyContent, signal })).states[0].data;
        else current = normalizeData((await view.readFields(await view.field(planned, 'mvu'), ['initial'], { maxBytes: 16 * 1024 * 1024 })).data.initial);
        operations.push({ op: 'set', path: [...base, 'mvu', 'current'], value: current });
    }
    operations.push({ op: 'set', path: [...base, 'updated'], value: now }, { op: 'set', path: [...base, '_wiCache'], value: null },
        { op: 'set', path: [...base, '_lastRenderedVisibleCount'], value: 0 });
}

// restorePendingResponseRegeneration: reinsert the saved rows (copies) at the
// clamped insertion index and drop the pending record.
// planned: { length, insertIndex } of a pending record created by the same plan.
async function restoreOperations(snapshot, context, operations, remaining, planned) {
    const { conv, base, fields } = context;
    let length, insertIndex;
    if (planned) ({ length, insertIndex } = planned);
    else {
        const pending = await snapshot.field(conv, '_pendingResponseRegeneration');
        const saved = pending?.kind === 'object' ? await snapshot.field(pending, 'messages') : null;
        if (saved?.kind !== 'array') return false;
        length = await snapshot.arrayLength(saved); insertIndex = (await fields(pending, ['insertIndex'])).insertIndex;
    }
    const at = Math.max(0, Math.min(Number(insertIndex) || 0, remaining));
    for (let i = 0; i < length; i++) {
        operations.push({ op: 'splice', path: [...base, 'messages'], index: at + i, deleteCount: 0, items: [{}] });
        operations.push({ op: 'copy', from: [...base, '_pendingResponseRegeneration', 'messages', i], path: [...base, 'messages', at + i] });
    }
    operations.push({ op: 'remove', path: [...base, '_pendingResponseRegeneration'] });
    return true;
}

// regenerateMessage up to the request: syncActiveResponseVersion, the pending
// regeneration record, removal of the reply (and a main reply's second
// stages), MVU rebuild and, for a main reply, the group speaker selection. A
// main reply not preceded by a user row is restored immediately (the legacy
// restoreFailedResponseRegeneration), which still persists the version sync.
export async function planRecordRegenerationStart(snapshot, { conversationKey, messageIndex, now, normalizeData, applyContent,
    maxScan = 100000, maxMetadataBytes = 4 * 1024 * 1024, replay = {}, preview = {}, signal } = {}) {
    if (!Number.isSafeInteger(messageIndex) || messageIndex < 0 || !Number.isFinite(now) || typeof normalizeData !== 'function' ||
        typeof applyContent !== 'function') throw new TypeError('Invalid regeneration');
    const context = await begin(snapshot, conversationKey, { maxScan, maxMetadataBytes, signal });
    const { headers, base, conv, fields, check } = context, messages = [...base, 'messages'];
    const target = headers[messageIndex];
    if (!target) throw fail('RECORD_MISSING', 'Message not found');
    if (target.role !== 'assistant') throw fail('RECORD_MUTATION_BLOCKED', 'Only replies can be regenerated');
    if (typeof target.id !== 'string' || !target.id) throw normalize('Reply identity required');
    const versions = await snapshot.field(target.handle, 'responseVersions'), active = target.activeResponseVersion;
    const length = versions?.kind === 'array' ? await snapshot.arrayLength(versions) : 0;
    if (!length || !Number.isInteger(active) || active < 0 || active >= length) throw normalize('Response history requires normalization');
    const second = target.stage === 'second', path = [...messages, messageIndex], operations = [];
    const linked = second ? [] : headers.flatMap((row, i) => row.role === 'assistant' && row.stage === 'second' && row.parentId === target.id ? [i] : []);
    // syncActiveResponseVersion(conv, msg).
    const versionPath = [...path, 'responseVersions', active];
    await copyRecordResponseSnapshot(snapshot, operations, path, [...versionPath, 'message'], target.handle, false);
    operations.push({ op: 'set', path: [...versionPath, 'linkedMessages'], value: [] });
    for (let slot = 0; slot < linked.length; slot++) {
        operations.push({ op: 'splice', path: [...versionPath, 'linkedMessages'], index: slot, deleteCount: 0, items: [{}] });
        await copyRecordResponseSnapshot(snapshot, operations, [...messages, linked[slot]], [...versionPath, 'linkedMessages', slot], headers[linked[slot]].handle, true);
    }
    const pendingPath = [...base, '_pendingResponseRegeneration'];
    operations.push({ op: 'set', path: pendingPath, value: { targetId: target.id, stage: second ? 'second' : 'main', insertIndex: messageIndex,
        responseVersions: null, activeResponseVersion: active, messages: [] } });
    operations.push({ op: 'copy', from: [...path, 'responseVersions'], path: [...pendingPath, 'responseVersions'] });
    [messageIndex, ...linked].forEach((index, slot) => {
        operations.push({ op: 'splice', path: [...pendingPath, 'messages'], index: slot, deleteCount: 0, items: [{}] });
        operations.push({ op: 'copy', from: [...messages, index], path: [...pendingPath, 'messages', slot] });
    });
    const removed = new Set([messageIndex, ...linked]);
    for (const index of [...removed].sort((a, b) => b - a)) operations.push({ op: 'splice', path: messages, index, deleteCount: 1, items: [] });
    const remaining = headers.filter((_, i) => !removed.has(i));
    const blocked = !second && remaining.at(-1)?.role !== 'user';
    let speakerName = null;
    if (blocked) await restoreOperations(snapshot, context, operations, remaining.length, { length: removed.size, insertIndex: messageIndex });
    await finish(snapshot, context, operations, { now, normalizeData, applyContent, replay, preview, signal });
    if (!blocked && !second) speakerName = await selectSpeaker(snapshot, context, operations, target, remaining);
    check();
    const parent = second ? headers.find(row => row.id && row.id === target.parentId) : null;
    return { changed: true, operations, effects: { conversationKey, blocked, stage: second ? 'second' : 'main', speakerName,
        parentId: parent ? parent.id : null, regenerationTarget: target.id } };
}

// restoreFailedResponseRegeneration after an empty, failed or aborted request.
export async function planRecordRegenerationRestore(snapshot, { conversationKey, now, normalizeData, applyContent,
    maxScan = 100000, maxMetadataBytes = 4 * 1024 * 1024, replay = {}, preview = {}, signal } = {}) {
    if (!Number.isFinite(now) || typeof normalizeData !== 'function' || typeof applyContent !== 'function') throw new TypeError('Invalid regeneration restore');
    const context = await begin(snapshot, conversationKey, { maxScan, maxMetadataBytes, signal }), operations = [];
    const pending = await snapshot.field(context.conv, '_pendingResponseRegeneration');
    if (!pending || pending.kind === 'scalar' && !(await snapshot.valueInfo(pending)).truthy) return { changed: false, operations: [], effects: {} };
    // A pending record without a message list is kept, but the rest still runs.
    await restoreOperations(snapshot, context, operations, context.headers.length);
    await finish(snapshot, context, operations, { now, normalizeData, applyContent, replay, preview, signal });
    context.check(); return { changed: true, operations, effects: { conversationKey, restored: true } };
}

// setActiveGroupSpeaker(conv, originalSpeaker || parseGroupMention(last user) ||
// activeSpeakerName) on the history after the reply was removed.
async function selectSpeaker(snapshot, context, operations, target, remaining) {
    const { conv, base, fields, check } = context;
    const group = await snapshot.field(conv, 'group'), members = group?.kind === 'object' ? await snapshot.field(group, 'members') : null;
    const total = members?.kind === 'array' ? await snapshot.arrayLength(members) : 0;
    if (total < 2) return null;
    const rows = [];
    for (let offset = 0; offset < total; offset += 200) {
        const page = await snapshot.arrayPage(members, { offset, limit: Math.min(200, total - offset) });
        for (let i = 0; i < page.items.length; i++) {
            check(); const member = page.items[i];
            if (member.kind !== 'object') throw normalize('Group member requires normalization');
            const meta = await fields(member, ['order', 'muted']), card = await snapshot.field(member, 'character');
            if (card && card.kind !== 'object') throw normalize('Group character requires normalization');
            rows.push({ index: offset + i, order: meta.order, muted: meta.muted, card, name: card ? (await fields(card, ['name'])).name : undefined });
        }
    }
    rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const available = rows.filter(row => !row.muted && row.card);
    const find = value => {
        const key = String((typeof value === 'string' ? value : value?.name) || '').trim().toLowerCase();
        return key ? available.find(row => String(row.name || '').trim().toLowerCase() === key) : null;
    };
    const original = find(target.speaker);
    let mentioned = null;
    const last = remaining.at(-1), text = (await fields(last.handle, ['content'])).content;
    const typed = typeof text === 'string' ? text.match(/@([^\s@，,。.!?]+)/)?.[1].trim() : null;
    if (typed) {
        const all = rows.filter(row => row.card);
        mentioned = all.find(row => row.name === typed) || all.find(row => String(row.name).toLowerCase() === typed.toLowerCase()) || null;
    }
    const stored = String((await fields(group, ['activeSpeakerName'])).activeSpeakerName || '').trim();
    let speaker = find(original ? original.name : mentioned ? mentioned.name : stored);
    if (!speaker && available.length) {
        speaker = find(stored);
        if (!speaker && !stored) {
            for (let i = remaining.length - 1; i >= 0 && !speaker; i--) {
                const row = remaining[i];
                if (row.role === 'assistant' && row.stage !== 'second' && row.speaker) speaker = find(row.speaker);
            }
        }
        speaker ||= available[0];
    }
    if (speaker && typeof speaker.name !== 'string') throw normalize('Group speaker requires a name');
    operations.push({ op: 'set', path: [...base, 'group', 'activeSpeakerName'], value: speaker ? speaker.name : '' });
    operations.push(speaker ? { op: 'copy', path: [...base, '_nextGroupSpeaker'], from: [...base, 'group', 'members', speaker.index, 'character'] }
        : { op: 'set', path: [...base, '_nextGroupSpeaker'], value: null });
    return speaker ? speaker.name : null;
}

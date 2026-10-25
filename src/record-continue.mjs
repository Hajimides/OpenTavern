import { createRecordSnapshotPreview } from './record-snapshot-preview.mjs';
import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';
import { copyRecordResponseSnapshot } from './record-assistant-message.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const normalize = message => fail('RECORD_NORMALIZATION_REQUIRED', message);
const unsafe = key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key);

// continueMessage keeps its start state in memory and saves once at the end.
// One batch per outcome: complete (prefix + generated text), salvaged (the
// streamed text kept after an error) or failed (restoreAfterContinueFailure).
// All three include what the start persisted indirectly: the synchronized
// original version and the turn user row; complete/salvaged keep the pushed
// version, and a group conversation keeps the speaker card in _nextGroupSpeaker.
export async function planRecordContinue(snapshot, { conversationKey, messageIndex, outcome, text = '', cot = '', usage = null,
    generationId = null, twoStageEnabled = false, versionId, startedAt, updatedAt, normalizeData, applyContent,
    maxScan = 100000, maxMetadataBytes = 4 * 1024 * 1024, maxContentBytes = 64 * 1024 * 1024, replay = {}, preview = {}, signal } = {}) {
    if (unsafe(conversationKey) || !Number.isSafeInteger(messageIndex) || messageIndex < 0 || !['complete', 'salvaged', 'failed'].includes(outcome) ||
        typeof text !== 'string' || typeof cot !== 'string' || (usage !== null && (typeof usage !== 'object' || Array.isArray(usage))) ||
        (generationId !== null && typeof generationId !== 'string') || typeof twoStageEnabled !== 'boolean' || typeof versionId !== 'string' || !versionId ||
        !Number.isFinite(startedAt) || !Number.isFinite(updatedAt) || typeof normalizeData !== 'function' || typeof applyContent !== 'function') throw new TypeError('Invalid continuation');
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 10000000 || !Number.isSafeInteger(maxMetadataBytes) || maxMetadataBytes < 1 ||
        maxMetadataBytes > 64 * 1024 * 1024 || !Number.isSafeInteger(maxContentBytes) || maxContentBytes < 1 || maxContentBytes > 256 * 1024 * 1024) throw new RangeError('Invalid continuation budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Continuation cancelled', 'AbortError'); };
    let bytesRead = 0;
    async function fields(handle, keys, cap = maxMetadataBytes) {
        check(); if (handle?.kind !== 'object') return {};
        if (bytesRead >= cap) throw fail('RECORD_READ_BUDGET', 'Continuation read budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: cap - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    const collection = await snapshot.field(snapshot.root, 'conversations'), conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const list = await snapshot.field(conv, 'messages');
    if (list?.kind !== 'array') throw normalize('History requires normalization');
    const count = await snapshot.arrayLength(list);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Continuation scan limit exceeded');
    const headers = [];
    for (let offset = 0; offset < count; offset += 200) {
        for (const handle of (await snapshot.arrayPage(list, { offset, limit: Math.min(200, count - offset) })).items) {
            if (handle.kind !== 'object') throw normalize('Message requires normalization');
            headers.push({ handle, ...await fields(handle, ['id', 'role', 'stage', 'parentId', 'activeResponseVersion', 'activeUserVersion', 'speaker',
                'incomplete', '_streamGenerationId', '_streamGenerationIds']) });
        }
    }
    const target = headers[messageIndex];
    if (!target) throw fail('RECORD_MISSING', 'Message not found');
    // shouldShowContinueButton: the last main reply with visible text.
    // findLastMainAssistantMessage skips the row hidden by _continueHideMsgId.
    const hiddenId = (await fields(conv, ['_continueHideMsgId']))._continueHideMsgId;
    let lastMain = -1;
    headers.forEach((row, i) => { if (row.role === 'assistant' && row.stage !== 'second' && !(hiddenId && row.id && row.id === hiddenId)) lastMain = i; });
    const original = (await fields(target.handle, ['content', 'cot'], maxContentBytes)).content;
    if (target.role !== 'assistant' || target.stage === 'second' || lastMain !== messageIndex || !String(original || '').trim()) {
        throw fail('RECORD_MUTATION_BLOCKED', 'Only the last main reply with text can be continued');
    }
    if (typeof target.id !== 'string' || !target.id) throw normalize('Reply identity required');
    const versions = await snapshot.field(target.handle, 'responseVersions'), active = target.activeResponseVersion;
    const length = versions?.kind === 'array' ? await snapshot.arrayLength(versions) : 0;
    if (!length || !Number.isInteger(active) || active < 0 || active >= length) throw normalize('Response history requires normalization');
    const base = ['conversations', conversationKey], messages = [...base, 'messages'], path = [...messages, messageIndex], operations = [];
    if (target.stage === undefined) operations.push({ op: 'set', path: [...path, 'stage'], value: 'main' });
    const linked = headers.flatMap((row, i) => row.role === 'assistant' && row.stage === 'second' && row.parentId === target.id ? [i] : []);
    async function sync(version, children) {
        const versionPath = [...path, 'responseVersions', version];
        await copyRecordResponseSnapshot(snapshot, operations, path, [...versionPath, 'message'], target.handle, false);
        operations.push({ op: 'set', path: [...versionPath, 'linkedMessages'], value: [] });
        for (let slot = 0; slot < children.length; slot++) {
            operations.push({ op: 'splice', path: [...versionPath, 'linkedMessages'], index: slot, deleteCount: 0, items: [{}] });
            await copyRecordResponseSnapshot(snapshot, operations, [...messages, children[slot]], [...versionPath, 'linkedMessages', slot], headers[children[slot]].handle, true);
        }
    }
    await sync(active, linked);
    // createResponseVersionRecord at the start (then synchronized at the end).
    const record = { id: versionId, createdAt: startedAt, message: null, linkedMessages: [] };
    let user = -1;
    for (let i = messageIndex - 1; i >= 0; i--) if (headers[i].role === 'user') { user = i; break; }
    const keep = outcome !== 'failed', recordPath = [...path, 'responseVersions', length];
    const userOps = [];
    let userLink = null;
    if (user >= 0) userLink = await userVersionLink(snapshot, headers[user], [...messages, user], userOps, fields, signal);
    operations.push(...userOps);
    if (keep) {
        operations.push({ op: 'splice', path: [...path, 'responseVersions'], index: length, deleteCount: 0, items: [record] });
        if (userLink) operations.push({ op: 'set', path: [...recordPath, 'userMessageId'], value: userLink.userMessageId },
            { op: 'set', path: [...recordPath, 'userVersionId'], value: userLink.userVersionId }, { op: 'copy', from: userLink.source, path: [...recordPath, 'userContent'] });
        operations.push({ op: 'set', path: [...path, 'activeResponseVersion'], value: length });
    }
    // getMessageSpeakerCharacter for a group conversation.
    const group = await snapshot.field(conv, 'group'), members = group?.kind === 'object' ? await snapshot.field(group, 'members') : null;
    const total = members?.kind === 'array' ? await snapshot.arrayLength(members) : 0;
    if (total >= 2) {
        const rows = [];
        for (let offset = 0; offset < total; offset += 200) {
            const page = await snapshot.arrayPage(members, { offset, limit: Math.min(200, total - offset) });
            for (let i = 0; i < page.items.length; i++) {
                const member = page.items[i];
                if (member.kind !== 'object') throw normalize('Group member requires normalization');
                const card = await snapshot.field(member, 'character');
                rows.push({ index: offset + i, order: (await fields(member, ['order'])).order, card, name: card?.kind === 'object' ? (await fields(card, ['name'])).name : undefined });
            }
        }
        rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        const speaker = target.speaker ? String(target.speaker).trim() : '';
        let from = null;
        if (speaker) {
            const lower = speaker.toLowerCase();
            const found = rows.find(row => row.card && row.name && (row.name === speaker || String(row.name).toLowerCase() === lower));
            if (found) from = [...base, 'group', 'members', found.index, 'character'];
            else {
                const library = await snapshot.field(snapshot.root, 'characters'), card = library?.kind === 'object' ? await snapshot.field(library, lower) : null;
                if (card && (card.kind !== 'scalar' || (await snapshot.valueInfo(card)).truthy)) from = ['characters', lower];
            }
        }
        if (!from) {
            const first = rows[0];
            if (first?.card && (first.card.kind !== 'scalar' || (await snapshot.valueInfo(first.card)).truthy)) from = [...base, 'group', 'members', first.index, 'character'];
        }
        if (from) operations.push({ op: 'copy', from, path: [...base, '_nextGroupSpeaker'] });
    }
    const hidden = await snapshot.field(conv, '_continueHideMsgId');
    const effects = { conversationKey, messageIndex, messageId: target.id, outcome };
    if (outcome === 'failed') {
        // restoreAfterContinueFailure puts removed second stages right after the reply.
        if (twoStageEnabled && linked.length) {
            const temp = [...base, '_recordContinueRestore'];
            operations.push({ op: 'set', path: temp, value: [] });
            linked.forEach((index, slot) => operations.push({ op: 'splice', path: temp, index: slot, deleteCount: 0, items: [{}] }, { op: 'copy', from: [...messages, index], path: [...temp, slot] }));
            for (const index of [...linked].sort((a, b) => b - a)) operations.push({ op: 'splice', path: messages, index, deleteCount: 1, items: [] });
            const at = messageIndex - linked.filter(index => index < messageIndex).length + 1;
            linked.forEach((_, slot) => operations.push({ op: 'splice', path: messages, index: at + slot, deleteCount: 0, items: [{}] }, { op: 'copy', from: [...temp, slot], path: [...messages, at + slot] }));
            operations.push({ op: 'remove', path: temp });
        }
        if (hidden) operations.push({ op: 'remove', path: [...base, '_continueHideMsgId'] });
        operations.push({ op: 'set', path: [...base, 'updated'], value: updatedAt }, { op: 'set', path: [...base, '_lastRenderedVisibleCount'], value: 0 });
        effects.messageUpdated = { conversationKey, messageIndex: twoStageEnabled ? messageIndex - linked.filter(index => index < messageIndex).length : messageIndex, messageId: target.id };
        check(); return { changed: true, operations, effects };
    }
    if (twoStageEnabled) for (const index of [...linked].sort((a, b) => b - a)) operations.push({ op: 'splice', path: messages, index, deleteCount: 1, items: [] });
    const at = twoStageEnabled ? messageIndex - linked.filter(index => index < messageIndex).length : messageIndex, current = [...messages, at];
    const remaining = twoStageEnabled ? [] : linked;
    if (outcome === 'complete') {
        if (hidden) operations.push({ op: 'remove', path: [...base, '_continueHideMsgId'] });
        const continued = text ? String(original) + text : String(original);
        operations.push({ op: 'set', path: [...current, 'content'], value: continued });
        if (cot) operations.push({ op: 'set', path: [...current, 'cot'], value: cot });
        if (target.incomplete) operations.push({ op: 'remove', path: [...current, 'incomplete'] });
        if (usage) operations.push({ op: 'set', path: [...current, 'usage'], value: usage });
        const mvuHandle = await snapshot.field(conv, 'mvu');
        if (mvuHandle && (mvuHandle.kind !== 'scalar' || (await snapshot.valueInfo(mvuHandle)).truthy)) effects.mvuUpdate = { content: continued, previousContent: String(original) };
        else if (/<(?:UpdateVariable|JSONPatch|json_patch|initvar)\b/i.test(continued)) Object.assign(effects, { needsMvuInitialization: true, mvuUpdate: { content: continued, previousContent: String(original) } });
    } else {
        // salvagePartialAssistantOnError keeps the stream only when it is not shorter.
        if (!text && !cot || text.length < String(original).length) throw new TypeError('Salvaged continuation must keep the streamed prefix');
        operations.push({ op: 'set', path: [...current, 'content'], value: text });
        if (cot) operations.push({ op: 'set', path: [...current, 'cot'], value: cot });
        operations.push({ op: 'set', path: [...current, 'incomplete'], value: true });
    }
    // Re-synchronize the pushed version from the updated row. The plan only
    // adds public fields, so the original private/version keys are the ones to drop.
    const versionPath = [...current, 'responseVersions', length];
    operations.push({ op: 'copy', from: current, path: [...versionPath, 'message'] });
    for (const key of await snapshot.fields(target.handle)) if (key.startsWith('_') || key === 'responseVersions' || key === 'activeResponseVersion') operations.push({ op: 'remove', path: [...versionPath, 'message', key] });
    operations.push({ op: 'set', path: [...versionPath, 'linkedMessages'], value: [] });
    for (let slot = 0; slot < remaining.length; slot++) {
        operations.push({ op: 'splice', path: [...versionPath, 'linkedMessages'], index: slot, deleteCount: 0, items: [{}] });
        await copyRecordResponseSnapshot(snapshot, operations, [...messages, remaining[slot]], [...versionPath, 'linkedMessages', slot], headers[remaining[slot]].handle, true);
    }
    if (outcome === 'complete') {
        const mvu = await snapshot.field(conv, 'mvu');
        if (mvu && (mvu.kind !== 'scalar' || (await snapshot.valueInfo(mvu)).truthy)) {
            const after = await createRecordSnapshotPreview(snapshot, operations, { ...preview, signal });
            const plan = await after.field(await after.field(after.root, 'conversations'), conversationKey);
            const size = await after.arrayLength(await after.field(plan, 'messages'));
            const state = (await readRecordMvuSnapshots(after, plan, { ...replay, indices: [size - 1], includeCurrent: false, normalizeData, applyContent, signal })).states[0].data;
            // rebuildMvuSnapshots precedes the version sync; the field order is unaffected.
            operations.push({ op: 'set', path: [...base, 'mvu', 'current'], value: state });
        }
    }
    // attachStreamGeneration.
    if (generationId && target._streamGenerationId !== generationId && !(Array.isArray(target._streamGenerationIds) && target._streamGenerationIds.includes(generationId))) {
        if (!target._streamGenerationId && !Array.isArray(target._streamGenerationIds)) operations.push({ op: 'set', path: [...current, '_streamGenerationId'], value: generationId });
        else {
            const ids = Array.isArray(target._streamGenerationIds) ? target._streamGenerationIds.slice() : [];
            if (target._streamGenerationId && !ids.includes(target._streamGenerationId)) ids.push(target._streamGenerationId);
            if (!ids.includes(generationId)) ids.push(generationId);
            operations.push({ op: 'set', path: [...current, '_streamGenerationIds'], value: ids });
        }
    }
    operations.push({ op: 'set', path: [...base, 'updated'], value: updatedAt }, { op: 'set', path: [...base, '_lastRenderedVisibleCount'], value: 0 });
    if (outcome === 'salvaged' && hidden) operations.push({ op: 'remove', path: [...base, '_continueHideMsgId'] });
    if (outcome === 'complete' && twoStageEnabled) effects.secondStage = { messageIndex: at, messageId: target.id };
    effects.messageIndex = at;
    check(); return { changed: true, operations, effects };
}

// getResponseUserVersionLink with ensureUserVersions' content synchronization.
async function userVersionLink(snapshot, row, rowPath, operations, fields, signal) {
    const versions = await snapshot.field(row.handle, 'userVersions');
    const length = versions?.kind === 'array' ? await snapshot.arrayLength(versions) : 0, active = Number(row.activeUserVersion);
    if (!length || !Number.isInteger(active) || active < 0 || active >= length) throw normalize('User versions require normalization');
    if ((await fields(row.handle, ['editHistory'])).editHistory !== undefined) throw normalize('User edit history requires normalization');
    let activeVersion;
    for (let offset = 0; offset < length; offset += 200) {
        const page = (await snapshot.arrayPage(versions, { offset, limit: Math.min(200, length - offset) })).items;
        for (let i = 0; i < page.length; i++) {
            const item = page[i];
            if (item.kind !== 'object') throw normalize('User version requires normalization');
            const keys = await snapshot.fields(item), data = await fields(item, ['id', 'createdAt']), text = await snapshot.field(item, 'content');
            if (keys.join() !== 'id,content,createdAt' || !data.id || !Number.isFinite(data.createdAt) || data.createdAt === 0 ||
                (await snapshot.valueInfo(text)).type !== 'string') throw normalize('User version requires normalization');
            if (offset + i === active) activeVersion = { id: data.id, text };
        }
    }
    if (!(await fields(row.handle, ['createdAt'])).createdAt) throw normalize('User message time requires normalization');
    const versionContent = [...rowPath, 'userVersions', active, 'content'], rowContent = [...rowPath, 'content'];
    const contentHandle = await snapshot.field(row.handle, 'content');
    const info = contentHandle ? await snapshot.valueInfo(contentHandle) : { truthy: false };
    if (info.truthy) {
        if (info.type !== 'string') throw normalize('User content requires text');
        if (!await snapshot.textEquals(contentHandle, activeVersion.text, { signal })) operations.push({ op: 'copy', from: rowContent, path: versionContent });
    } else operations.push({ op: 'copy', from: versionContent, path: rowContent });
    return { userMessageId: row.id, userVersionId: activeVersion.id, source: versionContent };
}

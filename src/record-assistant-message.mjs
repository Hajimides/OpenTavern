import { planRecordTavernHelperSeed } from './record-mvu-initialize.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const normalize = message => fail('RECORD_NORMALIZATION_REQUIRED', message);
const unsafe = key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key);
const marker = /<(?:UpdateVariable|JSONPatch|json_patch|initvar)\b/i;

// createResponseMessageSnapshot (linked=false) or createLinkedResponseMessageSnapshot
// as copy operations: private keys and version fields are dropped, then a
// linked snapshot appends responseVersions／activeResponseVersion like the clone.
export async function copyRecordResponseSnapshot(snapshot, operations, from, to, source, linked) {
    operations.push({ op: 'copy', from, path: to });
    for (const key of await snapshot.fields(source)) {
        if (key.startsWith('_') || key === 'responseVersions' || key === 'activeResponseVersion') operations.push({ op: 'remove', path: [...to, key] });
    }
    if (!linked) return;
    const versions = await snapshot.field(source, 'responseVersions');
    if (versions?.kind === 'array') operations.push({ op: 'copy', from: [...from, 'responseVersions'], path: [...to, 'responseVersions'] });
    const active = (await snapshot.readFields(source, ['activeResponseVersion'], { maxBytes: 1024 })).data.activeResponseVersion;
    if (Number.isInteger(active)) operations.push({ op: 'set', path: [...to, 'activeResponseVersion'], value: active });
}

// finishAssistantMessage as one record batch: the reply row, a matching pending
// regeneration's version history, the new response version (with its user
// version link and linked second-stage snapshots), a second stage's parent
// version sync, incremental MVU state and updated. Large existing text is
// copied by reference; only the generated reply itself is a literal.
export async function planRecordAssistantMessage(snapshot, { conversationKey, content, cot = '', speaker = null, stage, parentId = null,
    usage = null, incomplete = false, generationId = null, messageId, versionId, createdAt, versionCreatedAt = createdAt, updatedAt,
    normalizeData, applyContent, maxScan = 100000, maxMetadataBytes = 4 * 1024 * 1024, maxStateBytes = 2 * 1024 * 1024, seed = {}, signal } = {}) {
    if (unsafe(conversationKey) || typeof content !== 'string' || typeof cot !== 'string' || !(content || incomplete && cot) ||
        !['main', 'second'].includes(stage) || (speaker !== null && typeof speaker !== 'string') || (parentId !== null && typeof parentId !== 'string') ||
        (usage !== null && (typeof usage !== 'object' || Array.isArray(usage))) || typeof incomplete !== 'boolean' ||
        (generationId !== null && typeof generationId !== 'string') || typeof messageId !== 'string' || !messageId ||
        typeof versionId !== 'string' || !versionId || ![createdAt, versionCreatedAt, updatedAt].every(Number.isFinite) ||
        typeof normalizeData !== 'function' || typeof applyContent !== 'function') throw new TypeError('Invalid assistant message');
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 10000000 || !Number.isSafeInteger(maxMetadataBytes) || maxMetadataBytes < 1 ||
        maxMetadataBytes > 64 * 1024 * 1024) throw new RangeError('Invalid assistant message budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Assistant message cancelled', 'AbortError'); };
    let bytesRead = 0;
    async function fields(handle, keys) {
        check(); if (handle?.kind !== 'object') return {};
        if (bytesRead >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Assistant message metadata budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: maxMetadataBytes - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    const collection = await snapshot.field(snapshot.root, 'conversations'), conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const list = await snapshot.field(conv, 'messages');
    if (list?.kind !== 'array') throw normalize('History requires normalization');
    const count = await snapshot.arrayLength(list);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Assistant message scan limit exceeded');
    const base = ['conversations', conversationKey], messages = [...base, 'messages'], operations = [];
    const headers = [];
    for (let offset = 0; offset < count; offset += 200) {
        for (const handle of (await snapshot.arrayPage(list, { offset, limit: Math.min(200, count - offset) })).items) {
            if (handle.kind !== 'object') throw normalize('Message requires normalization');
            headers.push({ handle, ...await fields(handle, ['id', 'role', 'stage', 'parentId', 'activeUserVersion', 'activeResponseVersion']) });
        }
    }
    const pendingHandle = await snapshot.field(conv, '_pendingResponseRegeneration');
    let pending = pendingHandle?.kind === 'object' ? await fields(pendingHandle, ['stage', 'targetId']) : null;
    if (pending && pending.stage !== stage) pending = null;
    if (pending && (typeof pending.targetId !== 'string' || !pending.targetId)) throw normalize('Pending regeneration requires a target');
    const id = pending ? pending.targetId : messageId, index = count, path = [...messages, index];
    const message = { role: 'assistant', content, id, createdAt };
    if (cot) message.cot = cot;
    if (speaker) message.speaker = speaker;
    message.stage = stage;
    if (parentId) message.parentId = parentId;
    if (generationId) message._streamGenerationId = generationId;
    if (usage) message.usage = usage;
    if (incomplete) message.incomplete = true;
    operations.push({ op: 'splice', path: messages, index, deleteCount: 0, items: [message] });
    // MVU: initializeMvuConversation (seed, normalize) + updateMvuForAppendedMessage.
    const effects = { conversationKey, messageReceived: { conversationKey, messageIndex: index, messageId: id } };
    const mvu = await snapshot.field(conv, 'mvu');
    const present = mvu && (mvu.kind !== 'scalar' || (await snapshot.valueInfo(mvu)).truthy);
    if (present) {
        const initialHandle = mvu.kind === 'object' ? await snapshot.field(mvu, 'initial') : null;
        if (initialHandle?.kind !== 'object') throw normalize('MVU must be initialized before a reply is saved');
        const seeded = await planRecordTavernHelperSeed(snapshot, conv, base, { ...seed, maxStateBytes, signal });
        if (seeded) operations.push(seeded);
        const state = await fields(mvu, ['initial', 'current']);
        const initial = normalizeData(state.initial), before = normalizeData(state.current || state.initial);
        const after = applyContent(before, content).data;
        if (new TextEncoder().encode(JSON.stringify(after)).byteLength > maxStateBytes) throw fail('RECORD_READ_BUDGET', 'MVU state budget exceeded');
        operations.push({ op: 'set', path: [...base, 'mvu', 'version'], value: 1 }, { op: 'set', path: [...base, 'mvu', 'initial'], value: initial },
            { op: 'set', path: [...base, 'mvu', 'current'], value: after });
        effects.mvuUpdate = { messageId: id, content, base: before, data: after };
    } else if (marker.test(content)) Object.assign(effects, { needsMvuInitialization: true, mvuContent: content });
    const snapshotCopy = (from, to, source, linked) => copyRecordResponseSnapshot(snapshot, operations, from, to, source, linked);
    const literalSnapshot = Object.fromEntries(Object.entries(message).filter(([key]) => !key.startsWith('_')));
    const record = { id: versionId, createdAt: pending ? versionCreatedAt : createdAt, message: literalSnapshot, linkedMessages: [] };
    // getTurnUserMessage: the parent row for a second stage, then the nearest earlier user row.
    let anchor = index;
    if (stage === 'second' && parentId) { const found = headers.findIndex(row => row.id === parentId); if (found >= 0) anchor = found; }
    let user = -1;
    for (let i = anchor - 1; i >= 0; i--) if (headers[i].role === 'user') { user = i; break; }
    let userLink = null;
    if (user >= 0) {
        const row = headers[user], versions = await snapshot.field(row.handle, 'userVersions');
        const length = versions?.kind === 'array' ? await snapshot.arrayLength(versions) : 0, active = Number(row.activeUserVersion);
        if (!length || !Number.isInteger(active) || active < 0 || active >= length) throw normalize('User versions require normalization');
        // ensureUserVersions rewrites the turn's user row; only its content
        // synchronization is reproduced, other repairs need normalization.
        if ((await fields(row.handle, ['createdAt', 'editHistory'])).editHistory !== undefined) throw normalize('User edit history requires normalization');
        let activeVersion;
        for (let offset = 0; offset < length; offset += 200) {
            const page = (await snapshot.arrayPage(versions, { offset, limit: Math.min(200, length - offset) })).items;
            for (let i = 0; i < page.length; i++) {
                const item = page[i];
                if (item.kind !== 'object') throw normalize('User version requires normalization');
                const keys = await snapshot.fields(item), data = await fields(item, ['id', 'createdAt']), text = await snapshot.field(item, 'content');
                if (keys.join() !== 'id,content,createdAt' || !data.id || !Number.isFinite(data.createdAt) || data.createdAt === 0 ||
                    (await snapshot.valueInfo(text)).type !== 'string') throw normalize('User version requires normalization');
                if (offset + i === active) activeVersion = { item, id: data.id, text };
            }
        }
        if (!(await fields(row.handle, ['createdAt'])).createdAt) throw normalize('User message time requires normalization');
        const versionContent = [...messages, user, 'userVersions', active, 'content'], rowContent = [...messages, user, 'content'];
        const contentHandle = await snapshot.field(row.handle, 'content');
        const info = contentHandle ? await snapshot.valueInfo(contentHandle) : { truthy: false };
        if (info.truthy) {
            if (info.type !== 'string') throw normalize('User content requires text');
            if (!await snapshot.textEquals(contentHandle, activeVersion.text, { signal })) operations.push({ op: 'copy', from: rowContent, path: versionContent });
        } else operations.push({ op: 'copy', from: versionContent, path: rowContent });
        userLink = { userMessageId: row.id, userVersionId: activeVersion.id, source: versionContent };
    }
    const versionsPath = [...path, 'responseVersions'];
    let recordIndex = 0;
    if (pending) {
        const old = await snapshot.field(pendingHandle, 'responseVersions');
        if (old?.kind === 'array') { operations.push({ op: 'copy', from: [...base, '_pendingResponseRegeneration', 'responseVersions'], path: versionsPath }); recordIndex = await snapshot.arrayLength(old); }
        else operations.push({ op: 'set', path: versionsPath, value: [] });
        operations.push({ op: 'set', path: [...path, 'activeResponseVersion'], value: recordIndex });
        operations.push({ op: 'splice', path: versionsPath, index: recordIndex, deleteCount: 0, items: [record] });
    } else {
        operations.push({ op: 'set', path: versionsPath, value: [record] }, { op: 'set', path: [...path, 'activeResponseVersion'], value: 0 });
    }
    const recordPath = [...versionsPath, recordIndex];
    async function linked(parentIndex, parentHeaderId, destination) {
        let slot = 0;
        for (let i = 0; i < headers.length; i++) {
            const row = headers[i];
            if (row.role === 'assistant' && row.stage === 'second' && row.parentId === parentHeaderId) {
                operations.push({ op: 'splice', path: destination, index: slot, deleteCount: 0, items: [{}] });
                await snapshotCopy([...messages, i], [...destination, slot++], row.handle, true);
            }
        }
        return slot;
    }
    if (stage !== 'second') await linked(index, id, [...recordPath, 'linkedMessages']);
    if (userLink) operations.push({ op: 'set', path: [...recordPath, 'userMessageId'], value: userLink.userMessageId },
        { op: 'set', path: [...recordPath, 'userVersionId'], value: userLink.userVersionId }, { op: 'copy', from: userLink.source, path: [...recordPath, 'userContent'] });
    if (pending) operations.push({ op: 'remove', path: [...base, '_pendingResponseRegeneration'] });
    if (parentId) {
        const parent = headers.findIndex(row => row.id === parentId);
        if (parent >= 0) {
            // syncActiveResponseVersion(conv, parent), now including this reply.
            const row = headers[parent], parentVersions = await snapshot.field(row.handle, 'responseVersions');
            const length = parentVersions?.kind === 'array' ? await snapshot.arrayLength(parentVersions) : 0, active = row.activeResponseVersion;
            if (row.role !== 'assistant' || !length || !Number.isInteger(active) || active < 0 || active >= length) throw normalize('Parent response history requires normalization');
            const target = [...messages, parent, 'responseVersions', active];
            await snapshotCopy([...messages, parent], [...target, 'message'], row.handle, false);
            operations.push({ op: 'set', path: [...target, 'linkedMessages'], value: [] });
            if (row.stage !== 'second') {
                const slot = await linked(parent, parentId, [...target, 'linkedMessages']);
                if (stage === 'second') {
                    // The new row is last in history, after every existing child.
                    operations.push({ op: 'splice', path: [...target, 'linkedMessages'], index: slot, deleteCount: 0, items: [{}] });
                    operations.push({ op: 'copy', from: path, path: [...target, 'linkedMessages', slot] });
                    if (generationId) operations.push({ op: 'remove', path: [...target, 'linkedMessages', slot, '_streamGenerationId'] });
                }
            }
        }
    }
    operations.push({ op: 'set', path: [...base, 'updated'], value: updatedAt });
    effects.chatId = (await fields(conv, ['id'])).id;
    check(); return { changed: true, operations, effects };
}

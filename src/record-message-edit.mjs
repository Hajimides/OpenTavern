const fail = (code, message) => Object.assign(new Error(message), { code });
const omitted = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
const normalize = message => fail('RECORD_NORMALIZATION_REQUIRED', message);

// Plan against a fixed, normalized snapshot. No IO mutation occurs here. Copy
// operations capture immutable text/attachments at their position in the batch;
// they never decode a response just to preserve it as history.
export async function planRecordMessageEdit(snapshot, { conversationKey, messageIndex, content, mode = 'save-only',
    confirmTruncate = false, makeId = () => crypto.randomUUID(), now = Date.now(), signal } = {}) {
    if (typeof conversationKey !== 'string' || !conversationKey || omitted.has(conversationKey) ||
        !Number.isSafeInteger(messageIndex) || messageIndex < 0 || typeof content !== 'string' || !content.trim() ||
        !['save-only', 'regenerate'].includes(mode) || !Number.isFinite(now)) throw new TypeError('Invalid message edit');
    const text = content.trim(), operations = [], base = ['conversations', conversationKey];
    const check = () => { if (signal?.aborted) throw new DOMException('Message edit cancelled', 'AbortError'); };
    const set = (path, value) => operations.push({ op: 'set', path, value });
    const copy = (from, path) => operations.push({ op: 'copy', from, path });
    const remove = path => operations.push({ op: 'remove', path });
    const splice = (path, index, deleteCount, items = []) => operations.push({ op: 'splice', path, index, deleteCount, items });
    const pathFor = index => [...base, 'messages', index];
    check();
    const conversations = await snapshot.field(snapshot.root, 'conversations');
    const conv = conversations && await snapshot.field(conversations, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const list = await snapshot.field(conv, 'messages');
    if (list?.kind !== 'array') throw normalize('Conversation messages require normalization');
    const total = await snapshot.arrayLength(list), cache = new Map();
    if (messageIndex >= total) throw fail('RECORD_MISSING', 'Message not found');
    async function inspect(index) {
        check();
        if (!cache.has(index)) {
            const handle = (await snapshot.arrayPage(list, { offset: index, limit: 1 })).items[0];
            if (handle.kind !== 'object') throw normalize('Message requires normalization');
            const { data } = await snapshot.readFields(handle,
                ['id', 'role', 'stage', 'parentId', 'activeResponseVersion', 'activeUserVersion', 'summaryRevision'], { maxBytes: 16384 });
            cache.set(index, { handle, data });
        }
        return cache.get(index);
    }
    const target = await inspect(messageIndex), original = await snapshot.field(target.handle, 'content');
    if (!target.data.id || !['user', 'assistant'].includes(target.data.role)) throw normalize('Editable message identity/role required');
    if (mode === 'regenerate' && target.data.role !== 'user') throw new TypeError('Only user edits can regenerate');
    if (original && await snapshot.textEquals(original, text, { signal })) return { changed: false, operations: [], effects: {} };
    const regenerate = mode === 'regenerate', replies = [], linked = new Map();
    let nextUser = total, removedMessages = 0;
    // Header-only scan: linked second stages can be outside the immediate turn.
    for (let i = 0; i < total; i++) {
        const { data } = await inspect(i);
        if (data.role === 'assistant' && data.stage === 'second') {
            if (!linked.has(data.parentId)) linked.set(data.parentId, []);
            linked.get(data.parentId).push(i);
        }
        if (i > messageIndex) {
            if (data.role !== 'system') removedMessages++;
            if (nextUser === total && data.role === 'user') nextUser = i;
            if (i < nextUser && data.role === 'assistant') replies.push(i);
        }
    }
    if (regenerate && nextUser < total && confirmTruncate !== true) {
        throw Object.assign(fail('RECORD_CONFIRM_REQUIRED', 'Regeneration removes later user turns'), { removedMessages });
    }
    async function response(index) {
        const msg = await inspect(index), value = await snapshot.field(msg.handle, 'responseVersions');
        const count = value?.kind === 'array' ? await snapshot.arrayLength(value) : 0, active = msg.data.activeResponseVersion;
        if (!msg.data.stage || !count || !Number.isInteger(active) || active < 0 || active >= count) throw normalize('Response history requires normalization');
        const version = (await snapshot.arrayPage(value, { offset: active, limit: 1 })).items[0];
        if (version.kind !== 'object') throw normalize('Response version requires normalization');
        return { path: [...pathFor(index), 'responseVersions', active] };
    }
    async function messageSnapshot(index, destination, includeVersions) {
        copy(pathFor(index), destination);
        for (const key of await snapshot.fields((await inspect(index)).handle)) {
            if (!omitted.has(key) && (key.startsWith('_') || !includeVersions && ['responseVersions', 'activeResponseVersion'].includes(key))) remove([...destination, key]);
        }
    }
    async function syncResponse(index) {
        const info = await response(index), msg = await inspect(index);
        await messageSnapshot(index, [...info.path, 'message'], false);
        set([...info.path, 'linkedMessages'], []);
        const children = msg.data.stage === 'second' ? [] : linked.get(msg.data.id) || [];
        for (let i = 0; i < children.length; i++) {
            splice([...info.path, 'linkedMessages'], i, 0, [{}]);
            await messageSnapshot(children[i], [...info.path, 'linkedMessages', i], true);
        }
    }
    const targetPath = pathFor(messageIndex);
    let userVersionPath;
    if (target.data.role === 'user') {
        const versions = await snapshot.field(target.handle, 'userVersions');
        const count = versions?.kind === 'array' ? await snapshot.arrayLength(versions) : 0, active = target.data.activeUserVersion;
        if (!count || !Number.isInteger(active) || active < 0 || active >= count || !original) throw normalize('User history requires normalization');
        async function userVersion(index) {
            const version = (await snapshot.arrayPage(versions, { offset: index, limit: 1 })).items[0];
            if (version.kind !== 'object') throw normalize('User version requires normalization');
            const { data } = await snapshot.readFields(version, ['id'], { maxBytes: 8192 });
            if (!data.id || !['string', 'number'].includes(typeof data.id)) throw normalize('User version identity requires normalization');
            return version;
        }
        await userVersion(active);
        copy([...targetPath, 'content'], [...targetPath, 'userVersions', active, 'content']);
        let selected = -1;
        for (let i = 0; i < count; i++) {
            check();
            const version = await userVersion(i);
            const candidate = i === active ? original : await snapshot.field(version, 'content');
            if (candidate && await snapshot.textEquals(candidate, text, { signal })) { selected = i; break; }
        }
        if (selected < 0) {
            const id = makeId(); if (typeof id !== 'string' || !id) throw new TypeError('Invalid version ID');
            selected = count; splice([...targetPath, 'userVersions'], count, 0, [{ id, content: text, createdAt: now }]);
        }
        userVersionPath = [...targetPath, 'userVersions', selected];
        set([...targetPath, 'activeUserVersion'], selected); copy([...userVersionPath, 'content'], [...targetPath, 'content']);
    } else set([...targetPath, 'content'], text);
    set([...targetPath, 'editedAt'], now);
    set([...targetPath, 'summaryRevision'], (Number(target.data.summaryRevision) || 0) + 1);
    set([...base, 'updated'], now);
    // Runtime caches are invalidated by the consumer; do not retain stale ones
    // carried over from an old whole-state snapshot.
    for (const key of ['_wiCache', '_wiBudgetWarning', '_lastRenderedVisibleCount']) remove([...base, key]);
    const invalidated = new Set([target.data.id]);
    if (target.data.role === 'assistant') await syncResponse(messageIndex);
    else if (!regenerate) {
        for (const index of replies) {
            const info = await response(index);
            copy([...targetPath, 'id'], [...info.path, 'userMessageId']);
            copy([...userVersionPath, 'id'], [...info.path, 'userVersionId']);
            copy([...userVersionPath, 'content'], [...info.path, 'userContent']);
            if ((await inspect(index)).data.stage === 'second') await syncResponse(index);
        }
        // Parent snapshots must capture the already-updated child histories.
        for (const index of replies) if ((await inspect(index)).data.stage !== 'second') await syncResponse(index);
    } else {
        remove([...base, '_pendingResponseRegeneration']);
        const main = replies.find(index => cache.get(index).data.stage !== 'second');
        if (main !== undefined) {
            await syncResponse(main);
            const msg = await inspect(main), children = linked.get(msg.data.id) || [], pending = [...base, '_pendingResponseRegeneration'];
            set(pending, { targetId: msg.data.id, stage: 'main', insertIndex: messageIndex + 1, activeResponseVersion: msg.data.activeResponseVersion });
            copy([...pathFor(main), 'responseVersions'], [...pending, 'responseVersions']);
            set([...pending, 'messages'], []);
            const preserved = [main, ...children];
            for (let i = 0; i < preserved.length; i++) {
                splice([...pending, 'messages'], i, 0, [{}]); copy(pathFor(preserved[i]), [...pending, 'messages', i]);
            }
        }
        for (let i = messageIndex + 1; i < total; i++) invalidated.add(cache.get(i).data.id);
        splice([...base, 'messages'], messageIndex + 1, total - messageIndex - 1);
        remove([...base, '_wiTimedEffects']);
    }
    const summaries = await snapshot.field(conv, 'summaries');
    if (summaries?.kind === 'array') {
        const count = await snapshot.arrayLength(summaries);
        for (let i = 0; i < count; i++) {
            check(); const summary = (await snapshot.arrayPage(summaries, { offset: i, limit: 1 })).items[0];
            if (summary.kind !== 'object') continue;
            const { data } = await snapshot.readFields(summary, ['status'], { maxBytes: 1024 });
            if (data.status !== 'valid') continue;
            const sources = await snapshot.field(summary, 'sourceMessages');
            let invalidate = regenerate && sources?.kind !== 'array';
            if (sources?.kind === 'array') {
                const count = await snapshot.arrayLength(sources);
                for (let offset = 0; offset < count && !invalidate; offset += 200) {
                    for (const source of (await snapshot.arrayPage(sources, { offset, limit: 200 })).items) {
                        if (source.kind !== 'object') continue;
                        const { data } = await snapshot.readFields(source, ['id'], { maxBytes: 8192 });
                        if (data.id && invalidated.has(data.id)) { invalidate = true; break; }
                    }
                }
            }
            if (invalidate) set([...base, 'summaries', i, 'status'], 'invalid');
        }
    }
    check();
    return { changed: true, operations, effects: { conversationKey, messageIndex, regenerate,
        removedMessages: regenerate ? removedMessages : 0, invalidateWorldInfo: true, rebuildMvu: true,
        notifyMessageUpdated: !regenerate,
        ...(!regenerate ? { messageUpdated: { conversationKey, messageIndex, messageId: target.data.id } } : {}) } };
}

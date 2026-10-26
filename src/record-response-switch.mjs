const fail = (code, message) => Object.assign(new Error(message), { code });
const normalize = message => fail('RECORD_NORMALIZATION_REQUIRED', message);
const omitted = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);

// As with message editing, input histories and summary coverage must already be
// normalized. The plan preserves text through copy operations, including newly
// restored second stages whose first response history has not yet been created.
export async function planRecordResponseSwitch(snapshot, { conversationKey, messageIndex, versionIndex,
    now = Date.now(), makeId = () => crypto.randomUUID(), restart = false, signal } = {}) {
    if (typeof conversationKey !== 'string' || !conversationKey || omitted.has(conversationKey) ||
        !Number.isSafeInteger(messageIndex) || messageIndex < 0 || !Number.isSafeInteger(versionIndex) || versionIndex < 0 ||
        !Number.isFinite(now) || typeof restart !== 'boolean') throw new TypeError('Invalid response version switch');
    const check = () => { if (signal?.aborted) throw new DOMException('Response switch cancelled', 'AbortError'); };
    const operations = [], base = ['conversations', conversationKey], messagesPath = [...base, 'messages'];
    const set = (path, value) => operations.push({ op: 'set', path, value });
    const copy = (from, path) => operations.push({ op: 'copy', from, path });
    const remove = path => operations.push({ op: 'remove', path });
    const splice = (index, deleteCount, items = []) => operations.push({ op: 'splice', path: messagesPath, index, deleteCount, items });
    const pathFor = index => [...messagesPath, index];
    const newId = () => { const id = makeId(); if (typeof id !== 'string' || !id) throw new TypeError('Invalid history ID'); return id; };
    check();
    const conversations = await snapshot.field(snapshot.root, 'conversations');
    const conv = conversations && await snapshot.field(conversations, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const messages = await snapshot.field(conv, 'messages');
    if (messages?.kind !== 'array') throw normalize('Conversation messages require normalization');
    const count = await snapshot.arrayLength(messages), headers = [];
    if (messageIndex >= count) throw fail('RECORD_MISSING', 'Message not found');
    async function header(handle) {
        check(); if (handle?.kind !== 'object') throw normalize('Message requires normalization');
        const { data } = await snapshot.readFields(handle, ['id', 'role', 'stage', 'parentId', 'activeResponseVersion', 'activeUserVersion',
            'summaryRevision', 'createdAt', 'editedAt'], { maxBytes: 16384 });
        return { handle, data };
    }
    for (let offset = 0; offset < count; offset += 200) {
        for (const handle of (await snapshot.arrayPage(messages, { offset, limit: 200 })).items) headers.push(await header(handle));
    }
    const target = headers[messageIndex], path = pathFor(messageIndex), active = target.data.activeResponseVersion;
    if (!target.data.id || target.data.role !== 'assistant' || !target.data.stage) throw normalize('Assistant identity/stage required');
    const versions = await snapshot.field(target.handle, 'responseVersions');
    const length = versions?.kind === 'array' ? await snapshot.arrayLength(versions) : 0;
    if (!length || !Number.isInteger(active) || active < 0 || active >= length) throw normalize('Response history requires normalization');
    if (versionIndex >= length) throw new RangeError('Response version does not exist');
    if (versionIndex === active) return { changed: false, operations: [], effects: {} };
    if ((await snapshot.arrayPage(versions, { offset: active, limit: 1 })).items[0].kind !== 'object') throw normalize('Active response history requires normalization');
    const selected = (await snapshot.arrayPage(versions, { offset: versionIndex, limit: 1 })).items[0];
    if (selected.kind !== 'object') throw normalize('Response version requires normalization');
    const selectedMessage = await snapshot.field(selected, 'message');
    if (selectedMessage?.kind !== 'object') throw normalize('Response snapshot requires normalization');
    const { data: selectedHeader } = await snapshot.readFields(selectedMessage, ['stage'], { maxBytes: 1024 });
    const { data: association } = await snapshot.readFields(selected, ['userVersionId', 'userMessageId', 'createdAt'], { maxBytes: 16384 });
    const versionPath = [...path, 'responseVersions', versionIndex];
    const oldLinked = target.data.stage === 'second' ? [] : headers.flatMap((m, i) =>
        m.data.role === 'assistant' && m.data.stage === 'second' && m.data.parentId === target.data.id ? [i] : []);
    async function snapshotCopy(source, destination, handle, includeVersions = false) {
        if (handle?.kind !== 'object') throw normalize('Response snapshot requires normalization');
        copy(source, destination);
        for (const key of await snapshot.fields(handle)) {
            if (!omitted.has(key) && key.startsWith('_')) remove([...destination, key]);
        }
        if (!includeVersions) {
            remove([...destination, 'responseVersions']); remove([...destination, 'activeResponseVersion']);
        }
    }
    async function stringCopy(handle, source, destination) {
        if (handle.kind === 'scalar') {
            try { await snapshot.textPreview(handle, { maxCodeUnits: 0, signal }); copy(source, destination); return; }
            catch (error) { if (!(error instanceof TypeError)) throw error; }
        }
        // Normalized text stays a record reference. Small legacy non-string
        // association values use the same coercion as the original normalizer;
        // oversized malformed containers fail the read budget before enqueue.
        set(destination, String(await snapshot.read(handle, { maxBytes: 8192 }) || ''));
    }
    async function sync(source, handle, index, children) {
        const destination = [...source, 'responseVersions', index];
        await snapshotCopy(source, [...destination, 'message'], handle);
        set([...destination, 'linkedMessages'], []);
        for (let i = 0; i < children.length; i++) {
            operations.push({ op: 'splice', path: [...destination, 'linkedMessages'], index: i, deleteCount: 0, items: [{}] });
            await snapshotCopy(children[i].path, [...destination, 'linkedMessages', i], children[i].handle, true);
        }
    }
    await sync(path, target.handle, active, oldLinked.map(i => ({ path: pathFor(i), handle: headers[i].handle })));
    const invalidated = new Set([target.data.id]);
    function precedingUser(index) {
        for (let i = index - 1; i >= 0; i--) if (headers[i].data.role === 'user') return i;
        return -1;
    }
    let anchor = messageIndex;
    if (target.data.stage === 'second' && target.data.parentId) {
        const parent = headers.findIndex(m => m.data.id === target.data.parentId); if (parent >= 0) anchor = parent;
    }
    let restoredUser = -1, userChanged = false;
    if (association.userVersionId) {
        restoredUser = association.userMessageId ? headers.findIndex(m => m.data.role === 'user' && m.data.id === association.userMessageId) : -1;
        if (restoredUser < 0) restoredUser = precedingUser(anchor);
        if (restoredUser >= 0) {
            const user = headers[restoredUser], userPath = pathFor(restoredUser);
            const history = await snapshot.field(user.handle, 'userVersions');
            let size = history?.kind === 'array' ? await snapshot.arrayLength(history) : 0;
            if (!size || !Number.isInteger(user.data.activeUserVersion) || user.data.activeUserVersion < 0 || user.data.activeUserVersion >= size) throw normalize('User history requires normalization');
            const items = [];
            for (let offset = 0; offset < size; offset += 200) items.push(...(await snapshot.arrayPage(history, { offset, limit: 200 })).items);
            let selectedUser = -1;
            for (let i = 0; i < items.length; i++) {
                check(); if (items[i].kind !== 'object') throw normalize('User version requires normalization');
                const { data } = await snapshot.readFields(items[i], ['id'], { maxBytes: 8192 });
                if (selectedUser < 0 && data.id === association.userVersionId) selectedUser = i;
            }
            // ensureUserVersions synchronizes the active history before lookup.
            copy([...userPath, 'content'], [...userPath, 'userVersions', user.data.activeUserVersion, 'content']);
            if (selectedUser < 0 && await snapshot.field(selected, 'userContent')) {
                selectedUser = size++;
                operations.push({ op: 'splice', path: [...userPath, 'userVersions'], index: selectedUser, deleteCount: 0,
                    items: [{ id: association.userVersionId, createdAt: Number(association.createdAt || now) }] });
                copy([...versionPath, 'userContent'], [...userPath, 'userVersions', selectedUser, 'content']);
            }
            if (selectedUser < 0) restoredUser = -1;
            else {
                userChanged = user.data.activeUserVersion !== selectedUser;
                if (userChanged) {
                    set([...userPath, 'summaryRevision'], (Number(user.data.summaryRevision) || 0) + 1); invalidated.add(user.data.id);
                }
                set([...userPath, 'activeUserVersion'], selectedUser);
                copy([...userPath, 'userVersions', selectedUser, 'content'], [...userPath, 'content']);
                if (size > 1 && !user.data.editedAt) set([...userPath, 'editedAt'], Number(association.createdAt || now));
                // Retain only the changed metadata needed when new child histories
                // associate with the user preceding the restored main reply.
                user.data.activeUserVersion = selectedUser;
            }
        }
    }
    // Keep the history array in place while replacing message fields; this makes
    // selected.message a valid copy source until every field has been captured.
    for (const key of await snapshot.fields(target.handle)) if (!omitted.has(key) && key !== 'responseVersions') remove([...path, key]);
    for (const key of await snapshot.fields(selectedMessage)) {
        if (!omitted.has(key) && !key.startsWith('_') && !['responseVersions', 'activeResponseVersion'].includes(key)) copy([...versionPath, 'message', key], [...path, key]);
    }
    set([...path, 'role'], 'assistant'); set([...path, 'id'], target.data.id);
    set([...path, 'activeResponseVersion'], versionIndex);
    // A continuation retry restarts from an earlier version as the old retry
    // did, by resetting the text, which does not touch summary coverage.
    if (!restart) set([...path, 'summaryRevision'], (Number(target.data.summaryRevision) || 0) + 1);
    // openReplyHistory synchronizes the selected version after the UI switch and
    // gives missing stage the same default as ensureResponseVersions.
    if (!selectedHeader.stage) set([...path, 'stage'], 'main');
    for (const index of oldLinked.slice().reverse()) splice(index, 1);
    const shifted = index => index - oldLinked.filter(i => i < index).length;
    const finalIndex = shifted(messageIndex), finalPath = pathFor(finalIndex), restored = [];
    const children = await snapshot.field(selected, 'linkedMessages');
    if (selectedHeader.stage !== 'second' && children?.kind === 'array') {
        const size = await snapshot.arrayLength(children);
        for (let i = 0; i < size; i++) {
            check();
            const child = await header((await snapshot.arrayPage(children, { offset: i, limit: 1 })).items[0]);
            const childPath = pathFor(finalIndex + 1 + i);
            splice(finalIndex + 1 + i, 0, [{}]);
            copy([...finalPath, 'responseVersions', versionIndex, 'linkedMessages', i], childPath);
            set([...childPath, 'role'], 'assistant'); set([...childPath, 'stage'], 'second'); set([...childPath, 'parentId'], target.data.id);
            if (!child.data.id) set([...childPath, 'id'], newId());
            const childHistory = await snapshot.field(child.handle, 'responseVersions');
            const childCount = childHistory?.kind === 'array' ? await snapshot.arrayLength(childHistory) : 0;
            if (!childCount) {
                const firstPath = [...childPath, 'responseVersions', 0];
                const convTime = (await snapshot.readFields(conv, ['updated', 'created'], { maxBytes: 1024 })).data;
                set([...childPath, 'responseVersions'], [{ id: newId(), createdAt: child.data.createdAt || convTime.updated || convTime.created || now, linkedMessages: [] }]);
                set([...childPath, 'activeResponseVersion'], 0);
                await snapshotCopy(childPath, [...firstPath, 'message'], child.handle);
                const userIndex = precedingUser(messageIndex);
                if (userIndex >= 0) {
                    const userPath = pathFor(shifted(userIndex)), userActive = headers[userIndex].data.activeUserVersion;
                    const userHistory = await snapshot.field(headers[userIndex].handle, 'userVersions');
                    const userCount = userHistory?.kind === 'array' ? await snapshot.arrayLength(userHistory) : 0;
                    // A recovered missing user version is appended earlier in
                    // this batch, so its index equals the old stored length.
                    const addedUserVersion = userIndex === restoredUser && userActive === userCount;
                    if (!userCount || !Number.isInteger(userActive) || userActive < 0 || userActive >= userCount && !addedUserVersion) throw normalize('User history requires normalization');
                    copy([...userPath, 'id'], [...firstPath, 'userMessageId']);
                    copy([...userPath, 'userVersions', userActive, 'id'], [...firstPath, 'userVersionId']);
                    copy([...userPath, 'content'], [...firstPath, 'userContent']);
                }
            } else {
                // Linked snapshots can predate first activation. Normalize their
                // own response records at restoration, as ensureResponseVersions
                // does, without materializing the nested message bodies.
                for (let j = 0; j < childCount; j++) {
                    check();
                    const record = (await snapshot.arrayPage(childHistory, { offset: j, limit: 1 })).items[0];
                    const from = [...finalPath, 'responseVersions', versionIndex, 'linkedMessages', i, 'responseVersions', j];
                    const dest = [...childPath, 'responseVersions', j];
                    let string = false;
                    if (record.kind === 'scalar') {
                        try { await snapshot.textPreview(record, { maxCodeUnits: 0, signal }); string = true; }
                        catch (error) { if (!(error instanceof TypeError)) throw error; }
                    }
                    const meta = record.kind === 'object' ? (await snapshot.readFields(record,
                        ['id', 'createdAt', 'created', 'userMessageId', 'userVersionId'], { maxBytes: 16384 })).data : {};
                    set(dest, { id: string ? newId() : meta.id || newId(), createdAt: string ? now : Number(meta.createdAt || meta.created || now), linkedMessages: [] });
                    const savedMessage = record.kind === 'object' && await snapshot.field(record, 'message');
                    if (savedMessage?.kind === 'array') throw normalize('Linked response snapshot requires normalization');
                    await snapshotCopy(savedMessage?.kind === 'object' ? [...from, 'message'] : childPath, [...dest, 'message'],
                        savedMessage?.kind === 'object' ? savedMessage : child.handle);
                    if (string) copy(from, [...dest, 'message', 'content']);
                    const nested = record.kind === 'object' && await snapshot.field(record, 'linkedMessages');
                    if (nested?.kind === 'array') {
                        const nestedCount = await snapshot.arrayLength(nested);
                        for (let k = 0; k < nestedCount; k++) {
                            const linked = (await snapshot.arrayPage(nested, { offset: k, limit: 1 })).items[0];
                            operations.push({ op: 'splice', path: [...dest, 'linkedMessages'], index: k, deleteCount: 0, items: [{}] });
                            await snapshotCopy([...from, 'linkedMessages', k], [...dest, 'linkedMessages', k], linked, true);
                            if ((await snapshot.field(linked, 'responseVersions'))?.kind !== 'array') remove([...dest, 'linkedMessages', k, 'responseVersions']);
                            if (!Number.isInteger((await snapshot.readFields(linked, ['activeResponseVersion'], { maxBytes: 1024 })).data.activeResponseVersion)) remove([...dest, 'linkedMessages', k, 'activeResponseVersion']);
                        }
                    }
                    for (const key of ['userMessageId', 'userVersionId']) if (meta[key]) set([...dest, key], String(meta[key]));
                    const userContent = record.kind === 'object' && await snapshot.field(record, 'userContent');
                    if (userContent) await stringCopy(userContent, [...from, 'userContent'], [...dest, 'userContent']);
                }
                const childActive = child.data.activeResponseVersion;
                set([...childPath, 'activeResponseVersion'], Number.isInteger(childActive) && childActive >= 0 && childActive < childCount ? childActive : childCount - 1);
            }
            restored.push({ path: childPath, handle: child.handle });
        }
    }
    const remaining = selectedHeader.stage === 'second' ? [] : headers.flatMap((m, index) => index !== messageIndex && !oldLinked.includes(index) &&
        m.data.role === 'assistant' && m.data.stage === 'second' && m.data.parentId === target.data.id
        ? [{ path: pathFor(shifted(index) + (index > messageIndex ? restored.length : 0)), handle: m.handle }] : []);
    await sync(finalPath, selectedMessage, versionIndex, [...restored, ...remaining].sort((a, b) => a.path.at(-1) - b.path.at(-1)));
    set([...base, 'updated'], now); remove([...base, '_wiCache']); remove([...base, '_lastRenderedVisibleCount']);
    if (userChanged) { remove([...base, '_wiBudgetWarning']); remove([...base, '_wiTimedEffects']); }
    const summaries = await snapshot.field(conv, 'summaries');
    if (summaries?.kind === 'array') {
        const size = await snapshot.arrayLength(summaries);
        for (let i = 0; i < size; i++) {
            check(); const summary = (await snapshot.arrayPage(summaries, { offset: i, limit: 1 })).items[0];
            if (summary.kind !== 'object' || (await snapshot.readFields(summary, ['status'], { maxBytes: 1024 })).data.status !== 'valid') continue;
            const sources = await snapshot.field(summary, 'sourceMessages');
            if (sources?.kind !== 'array') continue;
            const count = await snapshot.arrayLength(sources); let invalid = false;
            for (let offset = 0; offset < count && !invalid; offset += 200) {
                for (const source of (await snapshot.arrayPage(sources, { offset, limit: 200 })).items) {
                    if (source.kind === 'object' && invalidated.has((await snapshot.readFields(source, ['id'], { maxBytes: 8192 })).data.id)) invalid = true;
                }
            }
            if (invalid) set([...base, 'summaries', i, 'status'], 'invalid');
        }
    }
    check();
    return { changed: true, operations, effects: { conversationKey, messageIndex: finalIndex,
        restoredUserIndex: restoredUser < 0 ? null : shifted(restoredUser) + (restoredUser > messageIndex ? restored.length : 0), userChanged,
        invalidateWorldInfo: true, rebuildMvu: true, openReplyHistory: true } };
}

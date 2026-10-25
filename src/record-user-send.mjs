import { createRecordSnapshotPreview } from './record-snapshot-preview.mjs';
import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const unsafe = key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key);
const placeholder = title => { const value = String(title || '').trim().toLowerCase(); return !value || value === 'new chat' || value === '新对话' || value === '新對話'; };

// The state changes of sendMessage before generation starts: the user row,
// MVU current rebuilt through it, conversation timestamps/title and, in a
// group, setActiveGroupSpeaker plus the temporary _nextGroupSpeaker card copy.
// ids and times come from the caller so a saving retry reuses the same row.
export async function planRecordUserMessage(snapshot, { conversationKey, text, attachments = [], messageId, versionId, createdAt, updatedAt,
    mention = null, parseMention = false, imageOnlyTitle, normalizeData, applyContent, maxScan = 100000, maxMetadataBytes = 2 * 1024 * 1024,
    replay = {}, preview = {}, signal } = {}) {
    if (unsafe(conversationKey) || typeof text !== 'string' || !Array.isArray(attachments) || !(text.trim() || attachments.length) ||
        typeof messageId !== 'string' || !messageId || typeof versionId !== 'string' || !versionId ||
        !Number.isFinite(createdAt) || !Number.isFinite(updatedAt) || typeof imageOnlyTitle !== 'string' ||
        (mention !== null && typeof mention !== 'string') || typeof parseMention !== 'boolean') throw new TypeError('Invalid user message');
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 10000000 || !Number.isSafeInteger(maxMetadataBytes) || maxMetadataBytes < 1 ||
        maxMetadataBytes > 64 * 1024 * 1024) throw new RangeError('Invalid user message budget');
    const check = () => { if (signal?.aborted) throw new DOMException('User message cancelled', 'AbortError'); };
    let bytesRead = 0, scanned = 0;
    async function fields(handle, keys) {
        check(); if (handle?.kind !== 'object') return {};
        if (bytesRead >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'User message metadata budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: maxMetadataBytes - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    const scan = () => { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'User message scan limit exceeded'); };
    const collection = await snapshot.field(snapshot.root, 'conversations'), conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const list = await snapshot.field(conv, 'messages');
    if (list?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'History requires normalization');
    const count = await snapshot.arrayLength(list), base = ['conversations', conversationKey];
    const message = { role: 'user', content: text, id: messageId, createdAt, userVersions: [{ id: versionId, content: text, createdAt }], activeUserVersion: 0 };
    if (attachments.length) message.attachments = attachments;
    const operations = [{ op: 'splice', path: [...base, 'messages'], index: count, deleteCount: 0, items: [message] }];
    const mvu = await snapshot.field(conv, 'mvu');
    if (mvu && (mvu.kind !== 'scalar' || (await fields(conv, ['mvu'])).mvu)) {
        // rebuildMvuSnapshots: replay through the appended row.
        const view = await createRecordSnapshotPreview(snapshot, operations, { ...preview, signal });
        const result = await readRecordMvuSnapshots(view, await view.field(await view.field(view.root, 'conversations'), conversationKey),
            { ...replay, indices: [count], includeCurrent: false, normalizeData, applyContent, signal });
        operations.push({ op: 'set', path: [...base, 'mvu', 'current'], value: result.states[0].data });
    }
    operations.push({ op: 'set', path: [...base, 'updated'], value: updatedAt }, { op: 'set', path: [...base, '_wiBudgetWarning'], value: false });
    const header = await fields(conv, ['id', 'title', 'titleCustom']);
    // isAutoManagedConversationTitle && isPlaceholderConversationTitle.
    if (!header.titleCustom && placeholder(header.title)) {
        operations.push({ op: 'set', path: [...base, 'title'], value: text ? text.slice(0, 50) + (text.length > 50 ? '...' : '') : imageOnlyTitle });
    }
    const group = await snapshot.field(conv, 'group'), members = group?.kind === 'object' ? await snapshot.field(group, 'members') : null;
    const total = members?.kind === 'array' ? await snapshot.arrayLength(members) : 0;
    let speaker = null;
    if (total >= 2) {
        const rows = [];
        for (let offset = 0; offset < total; offset += 200) {
            const page = await snapshot.arrayPage(members, { offset, limit: Math.min(200, total - offset) });
            for (let i = 0; i < page.items.length; i++) {
                scan(); const member = page.items[i];
                if (member.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group member requires normalization');
                const meta = await fields(member, ['order', 'muted']), card = await snapshot.field(member, 'character');
                if (card && card.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group character requires normalization');
                rows.push({ index: offset + i, order: meta.order, muted: meta.muted, card, name: card ? (await fields(card, ['name'])).name : undefined });
            }
        }
        rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        const available = rows.filter(row => !row.muted && row.card);
        const find = value => {
            const key = String(value || '').trim().toLowerCase();
            return key ? available.find(row => String(row.name || '').trim().toLowerCase() === key) : null;
        };
        if (mention === null && parseMention && text) {
            // parseGroupMention: first @name, exact then case-insensitive, muted members included.
            const typed = text.match(/@([^\s@，,。.!?]+)/)?.[1].trim();
            const all = rows.filter(row => row.card);
            const found = typed && (all.find(row => row.name === typed) || all.find(row => String(row.name).toLowerCase() === typed.toLowerCase()));
            if (found) mention = found.name;
        }
        const stored = String((await fields(group, ['activeSpeakerName'])).activeSpeakerName || '').trim();
        // setActiveGroupSpeaker(conv, mention || activeSpeakerName).
        speaker = find(mention !== null ? mention : stored);
        if (!speaker && available.length) {
            speaker = find(stored);
            if (!speaker && !stored) {
                for (let before = count; before > 0 && !speaker;) {
                    const offset = Math.max(0, before - 200), page = await snapshot.arrayPage(list, { offset, limit: before - offset });
                    for (let i = page.items.length - 1; i >= 0 && !speaker; i--) {
                        scan(); if (page.items[i].kind !== 'object') continue;
                        const data = await fields(page.items[i], ['role', 'stage', 'speaker']);
                        if (data.role === 'assistant' && data.stage !== 'second' && data.speaker) speaker = find(typeof data.speaker === 'string' ? data.speaker : data.speaker?.name);
                    }
                    before = offset;
                }
            }
            speaker ||= available[0];
        }
        if (speaker && typeof speaker.name !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group speaker requires a name');
        operations.push({ op: 'set', path: [...base, 'group', 'activeSpeakerName'], value: speaker ? speaker.name : '' });
        operations.push(speaker ? { op: 'copy', path: [...base, '_nextGroupSpeaker'], from: [...base, 'group', 'members', speaker.index, 'character'] }
            : { op: 'set', path: [...base, '_nextGroupSpeaker'], value: null });
    }
    check();
    return { changed: true, operations, effects: { conversationKey, messageIndex: count, speakerName: speaker ? speaker.name : null,
        messageSent: { chatId: header.id, message } } };
}

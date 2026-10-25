import { readRecordDisplayMacros } from './record-display-macros.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const noteFields = ['text', 'note_prompt', 'prompt', 'position', 'note_position', 'depth', 'note_depth',
    'role', 'note_role', 'interval', 'note_interval', 'enabled'];

// Request macro sources for one conversation. The display sources describe the
// current variable/MVU state; the raw author note is normalized by the host.
export async function readRecordPromptMacros(snapshot, conversation, { maxBytes = 2 * 1024 * 1024, maxScan = 10000, signal } = {}) {
    const sources = await readRecordDisplayMacros(snapshot, conversation, { maxBytes, maxScan, signal });
    const check = () => { if (signal?.aborted) throw new DOMException('Prompt macro read cancelled', 'AbortError'); };
    const chat = await snapshot.field(conversation, 'authorsNote');
    // getChatAuthorsNote accepts any non-null object, including arrays.
    let owner = chat && ['object', 'array'].includes(chat.kind) ? chat : null, source = 'chat';
    if (!owner) {
        const settings = await snapshot.field(snapshot.root, 'settings');
        const note = settings?.kind === 'object' ? await snapshot.field(settings, 'authorsNote') : null;
        owner = note && ['object', 'array'].includes(note.kind) ? note : null; source = 'default';
    }
    let authorsNote = null, bytesRead = sources.bytesRead, scanned = sources.scanned;
    async function fields(handle, names) {
        check(); if (handle?.kind !== 'object') return {};
        if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Prompt macro sources exceed read budget');
        const value = await snapshot.readFields(handle, names, { maxBytes: maxBytes - bytesRead });
        bytesRead += value.bytesRead; return value.data;
    }
    if (owner?.kind === 'array') authorsNote = {};
    else if (owner) authorsNote = await fields(owner, noteFields);
    // Group card fields pass each member as replacePlaceholders' character.
    // Rows follow readRecordPromptCharacters: all members, stable order sort.
    const group = await snapshot.field(conversation, 'group');
    const list = group?.kind === 'object' ? await snapshot.field(group, 'members') : null;
    const count = list?.kind === 'array' ? await snapshot.arrayLength(list) : 0, members = [];
    if (count >= 2) {
        for (let offset = 0; offset < count; offset += 200) {
            for (const member of (await snapshot.arrayPage(list, { offset, limit: Math.min(200, count - offset) })).items) {
                check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Prompt macro scan limit exceeded');
                if (member.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group member requires normalization');
                const card = await snapshot.field(member, 'character');
                if (card?.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group character requires normalization');
                const meta = await fields(member, ['order']), header = await fields(card, ['name']);
                let depthPrompt = '';
                for (const parent of [card, await snapshot.field(card, 'extensions')]) {
                    if (parent?.kind !== 'object') continue;
                    const data = await fields(await snapshot.field(parent, 'depth_prompt'), ['prompt', 'text', 'content']);
                    depthPrompt = String(data.prompt || data.text || data.content || '').trim();
                    if (depthPrompt) break;
                }
                members.push({ order: meta.order, name: header.name, depthPrompt });
            }
        }
        members.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }
    check(); return Object.freeze({ sources, authorsNote: authorsNote && Object.freeze(authorsNote), authorsNoteSource: source,
        members: Object.freeze(members.map(row => Object.freeze({ name: row.name, depthPrompt: row.depthPrompt }))), bytesRead, scanned });
}

// getConversationMessageCount: user turns, excluding second-stage rows.
export async function countRecordUserTurns(snapshot, conversation, { maxScan = 100000, maxBytes = 8 * 1024 * 1024, signal } = {}) {
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 10000000) throw new RangeError('Invalid user turn scan limit');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) throw new RangeError('Invalid user turn read budget');
    const check = () => { if (signal?.aborted) throw new DOMException('User turn count cancelled', 'AbortError'); };
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    const count = await snapshot.arrayLength(history);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'User turn scan limit exceeded');
    let turns = 0, bytesRead = 0;
    for (let offset = 0; offset < count; offset += 200) {
        check(); const page = await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) });
        for (const item of page.items) {
            check(); if (item.kind !== 'object') continue;
            if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'User turn metadata exceeds budget');
            const value = await snapshot.readFields(item, ['role', 'stage'], { maxBytes: maxBytes - bytesRead });
            bytesRead += value.bytesRead;
            if (value.data.role === 'user' && value.data.stage !== 'second') turns++;
        }
    }
    check(); return Object.freeze({ turns, scanned: count, bytesRead });
}

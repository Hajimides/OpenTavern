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
    // Only the fields getCharacterDepthPrompt reads, as a stand-in card object.
    async function depthSource(card) {
        const source = { depth_prompt: (await fields(card, ['depth_prompt'])).depth_prompt };
        const extensions = await snapshot.field(card, 'extensions');
        if (extensions?.kind === 'array') source.extensions = [];
        else if (extensions?.kind === 'object') source.extensions = { depth_prompt: (await fields(extensions, ['depth_prompt'])).depth_prompt };
        return Object.freeze(source);
    }
    function depthText(source) {
        for (const raw of [source.depth_prompt, source.extensions && !Array.isArray(source.extensions) ? source.extensions.depth_prompt : undefined]) {
            if (!raw || typeof raw !== 'object') continue;
            const prompt = String(raw.prompt || raw.text || raw.content || '').trim();
            if (prompt) return prompt;
        }
        return '';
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
                const meta = await fields(member, ['order']), header = await fields(card, ['name']), depth = await depthSource(card);
                members.push({ order: meta.order, name: header.name, depthPrompt: depthText(depth), depth });
            }
        }
        members.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }
    const primary = await snapshot.field(conversation, 'character');
    const character = primary?.kind === 'object' ? await depthSource(primary) : null;
    check(); return Object.freeze({ sources, authorsNote: authorsNote && Object.freeze(authorsNote), authorsNoteSource: source, character,
        members: Object.freeze(members.map(row => Object.freeze({ name: row.name, depthPrompt: row.depthPrompt, depth: row.depth }))), bytesRead, scanned });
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

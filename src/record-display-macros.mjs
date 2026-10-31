const fail = (code, message) => Object.assign(new Error(message), { code });

// Prepares macro inputs from one conversation in a pinned view. It never creates
// a partial conversation for the legacy renderer or initializes MVU while reading.
export async function readRecordDisplayMacros(snapshot, conversation, { maxBytes = 2 * 1024 * 1024, maxScan = 10000, includeMvuCurrent = true, signal } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) throw new RangeError('Invalid macro read budget');
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 1000000) throw new RangeError('Invalid macro scan limit');
    const check = () => { if (signal?.aborted) throw new DOMException('Macro context read cancelled', 'AbortError'); };
    let bytesRead = 0, scanned = 0;
    function scan() { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Macro context scan limit exceeded'); }
    async function fields(handle, names) {
        check();
        if (handle?.kind !== 'object' || !names.length) return {};
        if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Macro context exceeds read budget');
        const value = await snapshot.readFields(handle, names, { maxBytes: maxBytes - bytesRead });
        bytesRead += value.bytesRead; check(); return value.data;
    }
    const text = value => String(value || '');
    async function note(handle) {
        const data = await fields(handle, ['enabled', 'text', 'note_prompt', 'prompt']);
        return data.enabled === false ? '' : text(data.text || data.note_prompt || data.prompt);
    }
    async function depthPrompt(handle) {
        for (const parent of [handle, handle?.kind === 'object' ? await snapshot.field(handle, 'extensions') : null]) {
            if (parent?.kind !== 'object') continue;
            const value = await snapshot.field(parent, 'depth_prompt');
            const data = await fields(value, ['prompt', 'text', 'content']);
            const prompt = text(data.prompt || data.text || data.content).trim();
            if (prompt) return prompt;
        }
        return '';
    }
    check();
    const settings = await snapshot.field(snapshot.root, 'settings');
    if (settings && settings.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Settings require normalization');
    const config = await fields(settings, ['userName', 'userDescription', 'systemPrompt', 'postHistoryInstructions']);
    const header = await fields(conversation, ['id', '_nextGroupSpeaker']);
    const character = (conversation ? await snapshot.field(conversation, 'character') : undefined);
    let promptOwner = character;
    const group = (conversation ? await snapshot.field(conversation, 'group') : undefined);
    const members = group?.kind === 'object' ? await snapshot.field(group, 'members') : null;
    if (members?.kind === 'array' && await snapshot.arrayLength(members) >= 2) {
        const count = await snapshot.arrayLength(members), available = [];
        for (let offset = 0; offset < count; offset += 200) {
            const page = await snapshot.arrayPage(members, { offset, limit: Math.min(200, count - offset) });
            for (const member of page.items) {
                scan();
                const data = await fields(member, ['muted', 'order']);
                if (member.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group member requires normalization');
                const card = await snapshot.field(member, 'character');
                if (!card || data.muted || card.kind !== 'object') continue;
                const value = await fields(card, ['name']);
                available.push({ handle: card, order: data.order, name: value.name });
            }
        }
        available.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        const find = name => {
            const key = text(typeof name === 'string' ? name : name?.name).trim().toLowerCase();
            return key ? available.find(item => text(item.name).trim().toLowerCase() === key)?.handle : null;
        };
        const groupHeader = await fields(group, ['activeSpeakerName']);
        const storedName = text(groupHeader.activeSpeakerName).trim();
        let selected = find(header._nextGroupSpeaker) || find(storedName);
        if (!selected && !storedName && available.length) {
            const history = (conversation ? await snapshot.field(conversation, 'messages') : undefined);
            if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
            let before = await snapshot.arrayLength(history);
            while (before && !selected) {
                const start = Math.max(0, before - 200);
                const page = await snapshot.arrayPage(history, { offset: start, limit: before - start });
                for (let i = page.items.length - 1; i >= 0 && !selected; i--) {
                    scan(); const data = await fields(page.items[i], ['role', 'stage', 'speaker']);
                    if (data.role === 'assistant' && data.stage !== 'second' && data.speaker) selected = find(data.speaker);
                }
                before = start;
            }
        }
        // resolveSillyTavernCharacterFieldOwner falls back to conv.character.
        promptOwner = selected || available[0]?.handle || character;
    }
    const customPrompt = text(config.systemPrompt).trim(), customJailbreak = text(config.postHistoryInstructions).trim();
    // Do not read a large card prompt which is completely overridden by settings.
    const card = await fields(promptOwner, [...(!customPrompt ? ['system_prompt'] : []), ...(!customJailbreak ? ['post_history_instructions'] : [])]);
    const defaultNote = settings?.kind === 'object' ? await snapshot.field(settings, 'authorsNote') : null;
    const chatNote = (conversation ? await snapshot.field(conversation, 'authorsNote') : undefined);
    const defaultAuthorsNote = await note(defaultNote);
    const authorsNote = chatNote && ['object', 'array'].includes(chatNote.kind) ? await note(chatNote) : defaultAuthorsNote;
    const characterNote = await fields(character, ['authorsNote']);
    const vars = (conversation ? await snapshot.field(conversation, 'stLocalVars') : undefined);
    const localVars = vars?.kind === 'object' ? (await fields(conversation, ['stLocalVars'])).stLocalVars : {};
    const mvu = (conversation ? await snapshot.field(conversation, 'mvu') : undefined);
    let hasMvu = false, mvuData = null;
    if (mvu) {
        const value = await fields(mvu, ['version']);
        const initial = mvu.kind === 'object' ? await snapshot.field(mvu, 'initial') : null;
        const current = mvu.kind === 'object' ? await snapshot.field(mvu, 'current') : null;
        if (mvu.kind === 'scalar' && !(await fields(conversation, ['mvu'])).mvu) {
            // Legacy display does not initialize an absent/falsy MVU state.
        } else {
            if (value.version !== 1 || initial?.kind !== 'object' || current?.kind !== 'object') {
                throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU must be prepared before display');
            }
            hasMvu = true; if (includeMvuCurrent) mvuData = (await fields(mvu, ['current'])).current;
        }
    }
    const result = { conversationId: text(header.id) || 'chat', userName: text(config.userName) || 'User', persona: text(config.userDescription),
        charPrompt: customPrompt || text(card.system_prompt).trim(), charJailbreak: customJailbreak || text(card.post_history_instructions).trim(),
        authorsNote, defaultAuthorsNote, charAuthorsNote: text(characterNote.authorsNote), charDepthPrompt: await depthPrompt(character),
        localVars, hasMvu, mvuData, bytesRead, scanned };
    check(); return Object.freeze(result);
}

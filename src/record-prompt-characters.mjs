const fail = (code, message) => Object.assign(new Error(message), { code });

// Native character prompt inputs only. This projection is neither a complete
// conversation nor a card suitable for saving; unrelated card assets stay stored.
// includePostHistory reads card post-history text even when the main-stage
// setting overrides it (the second stage has its own override setting).
export async function readRecordPromptCharacters(snapshot, conversation, { maxBytes = 4 * 1024 * 1024, maxScan = 10000, includePostHistory = false, signal } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) throw new RangeError('Invalid character prompt budget');
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 1000000) throw new RangeError('Invalid speaker scan budget');
    let bytesRead = 0, scanned = 0;
    const check = () => { if (signal?.aborted) throw new DOMException('Character prompt read cancelled', 'AbortError'); };
    function scan() { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Speaker scan exceeds budget'); }
    async function field(handle, key) { check(); return handle?.kind === 'object' ? snapshot.field(handle, key) : undefined; }
    async function fields(handle, names) {
        check(); if (!handle) return {};
        if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Prompt metadata requires an object');
        if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Character prompt exceeds read budget');
        const result = await snapshot.readFields(handle, names, { maxBytes: maxBytes - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    async function speakerName(parent, key) {
        const value = await field(parent, key);
        if (!value) return '';
        // Temporary speakers can be full card objects. Only their name is used.
        if (value.kind === 'object') return { name: (await fields(value, ['name'])).name };
        if (value.kind !== 'scalar') return '';
        return (await fields(parent, [key]))[key];
    }
    const config = await fields(await field(snapshot.root, 'settings'),
        ['lang', 'userName', 'userDescription', 'systemPrompt', 'postHistoryInstructions']);
    const group = await field(conversation, 'group'), members = await field(group, 'members');
    const count = members?.kind === 'array' ? await snapshot.arrayLength(members) : 0, isGroup = count >= 2;
    const primary = await field(conversation, 'character');
    const primaryPresent = primary?.kind === 'object';
    if (primary && !primaryPresent && (await fields(conversation, ['character'])).character) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character requires normalization');
    const rows = []; let selected = null;
    const groupData = isGroup ? await fields(group, ['name', 'scenarioOverride', 'activeSpeakerName']) : {};
    if (isGroup) {
        for (let offset = 0; offset < count; offset += 200) {
            for (const member of (await snapshot.arrayPage(members, { offset, limit: Math.min(200, count - offset) })).items) {
                scan(); const meta = await fields(member, ['order', 'muted']), card = await field(member, 'character');
                if (card?.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group character requires normalization');
                const header = await fields(card, ['name']); rows.push({ handle: card, header, ...meta });
            }
        }
        rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        const available = rows.filter(row => !row.muted);
        const find = value => {
            const key = String((typeof value === 'string' ? value : value?.name) || '').trim().toLowerCase();
            return key ? available.find(row => String(row.header.name || '').trim().toLowerCase() === key) : undefined;
        };
        // speakerName projects object speakers to a name-only object.
        const next = await speakerName(conversation, '_nextGroupSpeaker');
        const stored = String(groupData.activeSpeakerName || '').trim();
        selected = find(next) || find(stored);
        if (!selected && !stored && available.length) {
            const history = await field(conversation, 'messages');
            if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Speaker history requires an array');
            let before = await snapshot.arrayLength(history);
            while (before && !selected) {
                const offset = Math.max(0, before - 200), page = await snapshot.arrayPage(history, { offset, limit: before - offset });
                for (let i = page.items.length - 1; i >= 0 && !selected; i--) {
                    scan(); const message = page.items[i]; if (message.kind !== 'object') continue;
                    const data = await fields(message, ['role', 'stage']);
                    if (data.role === 'assistant' && data.stage !== 'second') selected = find(await speakerName(message, 'speaker'));
                }
                before = offset;
            }
        }
        selected ||= available[0];
    } else if (primaryPresent) {
        selected = { handle: primary, header: await fields(primary, ['name']) }; rows.push(selected);
    }
    const customSystem = String(config.systemPrompt || '').trim();
    const customPost = String(config.postHistoryInstructions || '').trim();
    for (const row of rows) {
        const data = await fields(row.handle, ['personality', 'scenario', 'description', 'mes_example', ...(isGroup ? ['creator_notes'] : []),
            ...(!customSystem ? ['system_prompt'] : []), ...(!customPost || includePostHistory ? ['post_history_instructions'] : [])]);
        row.projection = Object.freeze({ data: Object.freeze({ ...row.header, ...data }), fields: Object.freeze([...Object.keys(row.header), ...Object.keys(data)]) });
    }
    const currentCharacter = selected?.projection ?? null;
    // buildMessagesForAPI falls back to conv.character.name only when no group
    // speaker exists; avoid reading that otherwise unused primary card.
    const fallback = isGroup && !selected && primaryPresent ? await fields(primary, ['name']) : {};
    const charName = currentCharacter ? currentCharacter.data.name : primaryPresent && isGroup ? fallback.name : 'Assistant';
    check(); return Object.freeze({ settings: Object.freeze(config), group: Object.freeze({ isGroup, name: groupData.name, scenarioOverride: groupData.scenarioOverride }),
        characters: Object.freeze(rows.map(row => row.projection)), currentCharacter, currentCharacterIndex: selected ? rows.indexOf(selected) : -1,
        charName, sharedCharName: isGroup ? groupData.name || 'Group' : charName,
        bytesRead, scanned });
}

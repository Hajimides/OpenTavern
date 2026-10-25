const fail = (code, message) => Object.assign(new Error(message), { code });
const safeId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/i.test(value);
function positive(value, maximum, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid ' + name);
}

// Inputs of getActivatedWorldInfo from one pinned conversation: effective books,
// the legacy conversation book, filter characters, scan character and timers.
// Entry containers are materialized because activation normalizes every entry.
export async function readRecordWorldInfoSources(snapshot, conversation, { maxBytes = 32 * 1024 * 1024, maxScan = 10000, signal } = {}) {
    positive(maxBytes, 256 * 1024 * 1024, 'world info source budget');
    positive(maxScan, 1000000, 'world info source scan limit');
    const check = () => { if (signal?.aborted) throw new DOMException('World info sources cancelled', 'AbortError'); };
    let bytesRead = 0, scanned = 0;
    const remaining = () => { if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'World info sources exceed read budget'); return maxBytes - bytesRead; };
    const scan = () => { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'World info source scan limit exceeded'); };
    async function fields(handle, names) {
        check(); if (handle?.kind !== 'object') return {};
        const value = await snapshot.readFields(handle, names, { maxBytes: remaining() });
        bytesRead += value.bytesRead; check(); return value.data;
    }
    async function value(handle) {
        check(); const result = await snapshot.readWithStats(handle, { maxBytes: remaining() });
        bytesRead += result.bytesRead; check(); return result.value;
    }
    async function child(handle, key) { check(); return handle && ['object', 'array'].includes(handle.kind) ? snapshot.field(handle, key) : undefined; }
    async function truthy(handle) { return !!handle && (handle.kind !== 'scalar' || !!await value(handle)); }
    const settingsHandle = await child(snapshot.root, 'settings');
    const settings = await fields(settingsHandle, ['userName', 'userDescription', 'worldInfoBudgetEnabled', 'worldInfoBudget', 'globalWorldBookIds']);
    const header = await fields(conversation, ['id', 'worldBookIds', 'worldInfoActivationOverride', '_wiTimedEffects']);
    // getEffectiveWorldBookIds: local then global ids, safe, unique and present.
    const books = [], seen = new Set(), store = await child(snapshot.root, 'worldBooks');
    const ids = (Array.isArray(header.worldBookIds) ? header.worldBookIds : []).concat(Array.isArray(settings.globalWorldBookIds) ? settings.globalWorldBookIds : []);
    for (const id of ids) {
        scan(); if (!safeId(id) || seen.has(id)) continue;
        const book = await child(store, id);
        if (!await truthy(book)) continue;
        seen.add(id);
        const entries = await child(book, 'entries');
        if (entries && ['object', 'array'].includes(entries.kind)) books.push(Object.freeze({ id, entries: await value(entries) }));
    }
    const local = await child(conversation, 'worldInfo'), localEntries = await child(local, 'entries');
    const legacyEntries = localEntries && ['object', 'array'].includes(localEntries.kind) ? await value(localEntries) : null;
    // getConversationCharacters: all group members by order, else the card.
    const group = await child(conversation, 'group'), members = await child(group, 'members');
    const count = members?.kind === 'array' ? await snapshot.arrayLength(members) : 0, isGroup = count >= 2;
    const characters = [];
    async function card(handle) {
        if (!await truthy(handle)) return null;
        if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'World info character requires normalization');
        return fields(handle, ['name', 'tags']);
    }
    if (isGroup) {
        const rows = [];
        for (let offset = 0; offset < count; offset += 200) {
            for (const member of (await snapshot.arrayPage(members, { offset, limit: Math.min(200, count - offset) })).items) {
                scan(); if (member.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group member requires normalization');
                rows.push({ order: (await fields(member, ['order'])).order, data: await card(await child(member, 'character')) });
            }
        }
        rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        rows.forEach(row => { if (row.data) characters.push(Object.freeze(row.data)); });
    }
    const primary = await child(conversation, 'character');
    let character = null;
    if (await truthy(primary)) {
        if (primary.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character requires normalization');
        // buildScanText only uses these fields; extensions keep only depth_prompt.
        character = await fields(primary, ['name', 'tags', 'description', 'personality', 'scenario', 'creator_notes', 'depth_prompt']);
        const extensions = await child(primary, 'extensions');
        if (extensions?.kind === 'array') character.extensions = [];
        else if (extensions?.kind === 'object') {
            const depth = await child(extensions, 'depth_prompt');
            character.extensions = depth ? { depth_prompt: await value(depth) } : {};
        }
        if (!isGroup) characters.push(Object.freeze({ name: character.name, tags: character.tags }));
    }
    check();
    return Object.freeze({ settings: Object.freeze({ userName: settings.userName, userDescription: settings.userDescription,
        worldInfoBudgetEnabled: settings.worldInfoBudgetEnabled, worldInfoBudget: settings.worldInfoBudget }),
    conversationId: header.id, override: header.worldInfoActivationOverride, timed: header._wiTimedEffects,
    books: Object.freeze(books), legacyEntries, isGroup, characters: Object.freeze(characters), character, bytesRead, scanned });
}

// Trailing non-system rows used by buildScanText. count=null reads them all.
export async function readRecordScanMessages(snapshot, conversation, { count = null, maxBytes = 32 * 1024 * 1024, maxScan = 100000, signal } = {}) {
    if (count !== null) positive(count, Number.MAX_SAFE_INTEGER, 'scan message count');
    positive(maxBytes, 256 * 1024 * 1024, 'scan message budget');
    positive(maxScan, 10000000, 'scan message limit');
    const check = () => { if (signal?.aborted) throw new DOMException('Scan messages cancelled', 'AbortError'); };
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    let before = await snapshot.arrayLength(history), bytesRead = 0, scanned = 0;
    const messages = [];
    async function read(handle, names) {
        check(); if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Scan messages exceed budget');
        const result = await snapshot.readFields(handle, names, { maxBytes: maxBytes - bytesRead });
        bytesRead += result.bytesRead; return result.data;
    }
    while (before > 0 && (count === null || messages.length < count)) {
        const offset = Math.max(0, before - 200), page = await snapshot.arrayPage(history, { offset, limit: before - offset });
        for (let i = page.items.length - 1; i >= 0 && (count === null || messages.length < count); i--) {
            check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Scan message limit exceeded');
            const item = page.items[i];
            if (item.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message requires normalization');
            const { role } = await read(item, ['role']);
            if (role === 'system') continue;
            messages.push(Object.freeze({ role, content: (await read(item, ['content'])).content }));
        }
        before = offset;
    }
    check(); return Object.freeze({ messages: Object.freeze(messages.reverse()), bytesRead, scanned });
}

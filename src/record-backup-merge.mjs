import { createJsonRecordTreeReader, createJsonRecordTreeWriter } from './json-record-tree.mjs';
const SCALAR_BYTES = 256 * 1024 * 1024;
const unsafe = key => ['__proto__', 'prototype', 'constructor'].includes(key);
const omitted = key => unsafe(key) || ['mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft'].includes(key);
const safeId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/i.test(id);
const fail = (code, policy) => Object.assign(new Error(code), { code, policy });
const abortCheck = signal => { if (signal?.aborted) throw new DOMException('Restore cancelled', 'AbortError'); };
async function source(reader) {
    if (!reader) return null;
    const tree = createJsonRecordTreeReader(reader), root = await tree.root();
    if (root.kind !== 'object') throw fail('BACKUP_NOT_FULL');
    const field = key => tree.get(root, key);
    const scalar = async ref => ref?.kind === 'scalar' ? tree.materialize(ref, { maxBytes: SCALAR_BYTES }) : undefined;
    const truthy = async ref => ref ? ref.kind !== 'scalar' || !!await scalar(ref) : false;
    async function* entries(ref) {
        if (!ref || ref.kind === 'scalar') return;
        if (ref.kind === 'object') yield* tree.properties(ref);
        else for await (const { key, child } of tree.members(ref)) yield { key: String(key), child };
    }
    async function strings(ref) {
        const values = [];
        if (ref?.kind === 'array') for await (const { child } of tree.members(ref)) {
            const value = await scalar(child); if (typeof value === 'string') values.push(value);
        }
        return values;
    }
    async function map(fieldName, { truthyOnly = false } = {}) {
        const result = new Map();
        for await (const entry of entries(await field(fieldName))) {
            if (!unsafe(entry.key) && (!truthyOnly || await truthy(entry.child))) result.set(entry.key, entry.child);
        }
        return result;
    }
    return { reader, tree, root, field, scalar, truthy, entries, strings, map };
}

/**
 * Plan using metadata/references, not a materialized backup. prepareConversation
 * is mandatory: the application must run its history/schema normalization before
 * returning {reader, ref}; return false only for an invalid conversation. Storage
 * errors must throw, not masquerade as skipped data. Prepared sources stay pinned
 * until projection finishes. This module never invents normalized histories.
 */
export async function planRecordBackupRestore({ incomingReader, localReader = null,
    prepareConversation, compareRegex, makeId = () => crypto.randomUUID(), signal } = {}) {
    abortCheck(signal);
    if (typeof prepareConversation !== 'function') throw fail('RECORD_POLICY_REQUIRED', 'prepareConversation');
    const incoming = await source(incomingReader), local = await source(localReader);
    if (!incoming) throw fail('BACKUP_NOT_FULL');
    const typeRef = await incoming.field('type');
    const type = await incoming.scalar(typeRef);
    const conversationsRef = await incoming.field('conversations');
    const settingsRef = await incoming.field('settings');
    const charactersRef = await incoming.field('characters');
    const booksRef = await incoming.field('worldBooks');
    const full = type === 'opentavern-full-export' ||
        !await incoming.truthy(typeRef) && conversationsRef?.kind === 'object' &&
        (await incoming.truthy(settingsRef) || await incoming.truthy(charactersRef) || await incoming.truthy(booksRef));
    if (!full) throw fail('BACKUP_NOT_FULL');
    const localConversations = local ? await local.map('conversations', { truthyOnly: true }) : new Map();
    const localCharacters = local ? await local.map('characters', { truthyOnly: true }) : new Map();
    const localBooks = local ? await local.map('worldBooks', { truthyOnly: true }) : new Map();
    const plan = { incoming, local, expectedHead: localReader?.head || null,
        conversations: [], existingConversations: 0, invalidConversations: 0,
        characters: [], existingCharacters: 0, worldBooks: [], existingWorldBooks: 0,
        worldBookOrder: [], settings: settingsRef?.kind === 'object' ? settingsRef : null,
        hasPresetLibrary: false, hasApiKeys: false, globalRegexNew: 0, globalRegexWasOn: false };
    const seen = new Set();
    async function consider(ref, mapKey) {
        abortCheck(signal);
        if (ref.kind !== 'object') { plan.invalidConversations++; return; }
        const idRef = await incoming.tree.get(ref, 'id');
        let id = await incoming.scalar(idRef);
        // Object/array ids were truthy in the old path and were rekeyed. Maps
        // supply their key only when the conversation has a falsey/missing id.
        if (idRef && idRef.kind !== 'scalar') id = {};
        if (!id && mapKey !== undefined) id = mapKey;
        const messages = await incoming.tree.get(ref, 'messages');
        if (!id || messages?.kind !== 'array') { plan.invalidConversations++; return; }
        if (!safeId(id)) { id = makeId(); if (!safeId(id)) throw fail('RECORD_INVALID_ID_FACTORY'); }
        if (localConversations.has(id) || seen.has(id)) { plan.existingConversations++; return; }
        const prepared = await prepareConversation({ id, reader: incoming.reader, tree: incoming.tree, ref, messages, signal });
        if (prepared === false) { plan.invalidConversations++; return; }
        if (!prepared?.reader || prepared.ref?.kind !== 'object') throw fail('RECORD_POLICY_RESULT', 'prepareConversation');
        seen.add(id); plan.conversations.push({ ...prepared, id });
    }
    if (conversationsRef?.kind === 'array') {
        for await (const { child } of incoming.tree.members(conversationsRef)) await consider(child);
    } else if (conversationsRef?.kind === 'object') {
        const map = await incoming.map('conversations'), listed = new Set();
        for (const key of await incoming.strings(await incoming.field('conversationOrder'))) {
            if (listed.has(key) || !map.has(key)) continue;
            listed.add(key); await consider(map.get(key), key);
        }
        for (const [key, ref] of map) if (!listed.has(key)) await consider(ref, key);
    }
    const plannedCharacters = new Set();
    function character(key, ref, reader) {
        if (!key || unsafe(key) || plannedCharacters.has(key)) return;
        plannedCharacters.add(key);
        if (localCharacters.has(key)) plan.existingCharacters++;
        else plan.characters.push({ key, ref, reader });
    }
    for await (const { key, child } of incoming.entries(charactersRef)) {
        abortCheck(signal);
        if (child.kind !== 'scalar') character(key, child, incoming.reader);
    }
    // Only normalized candidate conversations participate in legacy card recovery.
    // A modern explicit library never resurrects a card deleted from that library.
    if (!await incoming.truthy(await incoming.field('charactersMigrated'))) {
        for (const conv of plan.conversations) {
            const tree = createJsonRecordTreeReader(conv.reader);
            async function add(ref) {
                if (ref?.kind !== 'object') return;
                const nameRef = await tree.get(ref, 'name');
                const name = nameRef?.kind === 'scalar' ? await tree.materialize(nameRef, { maxBytes: SCALAR_BYTES }) : null;
                if (typeof name === 'string') character(name.trim().toLowerCase(), ref, conv.reader);
            }
            await add(await tree.get(conv.ref, 'character'));
            const group = await tree.get(conv.ref, 'group');
            const members = group?.kind === 'object' ? await tree.get(group, 'members') : null;
            if (members?.kind === 'array') for await (const { child } of tree.members(members)) {
                if (child.kind === 'object') await add(await tree.get(child, 'character'));
            }
        }
    }
    for await (const { key, child } of incoming.entries(booksRef)) {
        abortCheck(signal);
        if (!safeId(key) || child.kind === 'scalar') continue;
        if (localBooks.has(key)) plan.existingWorldBooks++;
        else plan.worldBooks.push({ id: key, ref: child, reader: incoming.reader });
    }
    const addedBooks = new Set(plan.worldBooks.map(book => book.id));
    const orderedBooks = new Set();
    for (const id of await incoming.strings(await incoming.field('worldBookOrder'))) {
        if (addedBooks.has(id) && !orderedBooks.has(id)) { plan.worldBookOrder.push(id); orderedBooks.add(id); }
    }
    for (const id of addedBooks) if (!orderedBooks.has(id)) plan.worldBookOrder.push(id);
    if (plan.settings) {
        const get = key => incoming.tree.get(plan.settings, key);
        plan.hasPresetLibrary = await incoming.truthy(await get('sillyTavernPresetLibrary')) || await incoming.truthy(await get('sillyTavernPreset'));
        for (const key of ['apiKey', 'summarizeApiKey', 'ttsApiKey']) if (await incoming.truthy(await get(key))) plan.hasApiKeys = true;
        const localSettings = local && await local.field('settings');
        const enabled = localSettings?.kind === 'object' ? await local.tree.get(localSettings, 'regexScriptsEnabled') : null;
        plan.globalRegexWasOn = local && await local.scalar(enabled) === true || false;
        const scripts = await get('regexScripts');
        if (scripts?.kind === 'array' && (await incoming.tree.metadata(scripts)).count) {
            if (typeof compareRegex !== 'function') throw fail('RECORD_POLICY_REQUIRED', 'compareRegex');
            const count = await compareRegex({ incoming, incomingScripts: scripts, local, localSettings, signal });
            if (!Number.isSafeInteger(count) || count < 0) throw fail('RECORD_POLICY_RESULT', 'compareRegex');
            plan.globalRegexNew = count;
        }
    }
    plan.hasContent = plan.conversations.length + plan.existingConversations + plan.characters.length +
        plan.existingCharacters + plan.worldBooks.length + plan.existingWorldBooks > 0 || !!plan.settings;
    plan.changesData = plan.conversations.length + plan.characters.length + plan.worldBooks.length > 0;
    abortCheck(signal); return plan;
}

// The application still owns settings/key/regex/preset confirmations. It must
// supply a resolver when settings were accepted; there is no unsafe raw overwrite.
// Result is sealed only. Caller publishes after final revision/semantic checks.
export async function stageRecordBackupMerge(store, plan, { settings = false, resolveSettings,
    signal, now = Date.now(), stateSchemaVersion = 5, messageHistoryVersion = 3 } = {}) {
    if (!plan.hasContent) throw fail('BACKUP_NOT_FULL');
    if (settings && (!plan.settings || typeof resolveSettings !== 'function')) throw fail('RECORD_POLICY_REQUIRED', 'resolveSettings');
    abortCheck(signal);
    const stage = await store.createStaging({ expectedHead: plan.expectedHead });
    const writer = createJsonRecordTreeWriter(stage, { signal });
    const local = plan.local;
    try {
        const root = new Map();
        if (local) for await (const { key, child } of local.tree.properties(local.root)) {
            if (omitted(key)) continue;
            if (['settings', 'conversations', 'conversationOrder', 'worldBooks', 'worldBookOrder', 'characters',
                'lastSaved', 'storageCommit', 'activeConvId', 'stateSchemaVersion', 'messageHistoryVersion'].includes(key)) continue;
            root.set(key, await writer.copy(local.reader, child));
        }
        async function collection(name, added, keyOf) {
            const entries = new Map(), localEntries = local ? await local.map(name) : new Map();
            for (const [key, ref] of localEntries) entries.set(key, await writer.copy(local.reader, ref));
            for (const entry of added) {
                abortCheck(signal);
                const key = keyOf(entry);
                // Plans are made against a pinned revision. Still keep a local
                // truthy collision if a caller supplies an inconsistent plan.
                if (localEntries.has(key) && await local.truthy(localEntries.get(key))) continue;
                let ref;
                if (name === 'conversations') {
                    const tree = createJsonRecordTreeReader(entry.reader), fields = [];
                    for await (const field of tree.properties(entry.ref)) {
                        if (field.key !== 'id' && !omitted(field.key)) fields.push({ key: field.key, child: await writer.copy(entry.reader, field.child) });
                    }
                    fields.push({ key: 'id', child: await writer.value(key) });
                    ref = await writer.object(fields);
                } else ref = await writer.copy(entry.reader, entry.ref);
                entries.set(key, ref);
            }
            return writer.object(Array.from(entries, ([key, child]) => ({ key, child })));
        }
        root.set('conversations', await collection('conversations', plan.conversations, item => item.id));
        root.set('characters', await collection('characters', plan.characters, item => item.key));
        root.set('worldBooks', await collection('worldBooks', plan.worldBooks, item => item.id));
        const localOrder = local ? await local.strings(await local.field('conversationOrder')) : [];
        const addedIds = plan.conversations.map(conv => conv.id), added = new Set(addedIds);
        const order = addedIds.concat(localOrder.filter(id => !added.has(id)));
        root.set('conversationOrder', await writer.value(order));
        const localBooks = local ? await local.strings(await local.field('worldBookOrder')) : [];
        const newBooks = new Set(plan.worldBookOrder);
        root.set('worldBookOrder', await writer.value(plan.worldBookOrder.concat(localBooks.filter(id => !newBooks.has(id)))));
        const active = local && await local.field('activeConvId');
        root.set('activeConvId', active && await local.truthy(active) ? await writer.copy(local.reader, active) : await writer.value(order[0] || null));
        const localSettings = local && await local.field('settings');
        root.set('settings', settings ? await resolveSettings({ writer, plan, signal })
            : localSettings ? await writer.copy(local.reader, localSettings) : await writer.value({}));
        if (!root.has('charactersMigrated')) root.set('charactersMigrated', await writer.value(false));
        root.set('stateSchemaVersion', await writer.value(stateSchemaVersion));
        root.set('messageHistoryVersion', await writer.value(messageHistoryVersion));
        root.set('lastSaved', await writer.value(now));
        const ref = await writer.object(Array.from(root, ([key, child]) => ({ key, child })));
        const result = await writer.finish(ref);
        return { stage, ...result };
    } catch (error) {
        try { await stage.discard(); } catch (cleanupError) { error.cleanupError = cleanupError; }
        throw error;
    }
}

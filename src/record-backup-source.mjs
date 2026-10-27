import { createJsonRecordTreeReader } from './json-record-tree.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
import { RecordValue, recordString, recordStringWindows } from './record-value.mjs';
import { RECORD_CONVERSATION_PLANNER_FIELDS } from './record-startup-state.mjs';

const omitted = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
const fail = (code, details) => Object.assign(new Error(code), { exportCode: code, exportDetails: details });
const checkAbort = signal => { if (signal?.aborted) throw new DOMException('Backup cancelled', 'AbortError'); };
const literal = value => ({ literal: value });
const record = ref => ref ? { ref } : literal(null);
const object = entries => ({ object: entries });
const array = items => ({ array: items });

// The application must first flush explicit edits and finish business migrations.
// head identifies that prepared publication, not a live or partially loaded state.
// The read-only preset policy must come from that same prepared application view.
export async function acquireRecordBackupSource(store, { head, stateSchemaVersion, messageHistoryVersion,
    includeApiKeys = false, presetLibraryReadOnly, exportedAt = new Date().toISOString(), memory, signal,
    yieldAfterMs = 8, yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0)) } = {}) {
    if (!head || !Number.isSafeInteger(stateSchemaVersion) || stateSchemaVersion < 1 || !Number.isSafeInteger(messageHistoryVersion)
        || messageHistoryVersion < 1 || typeof presetLibraryReadOnly !== 'boolean' || typeof includeApiKeys !== 'boolean'
        || typeof exportedAt !== 'string') throw new TypeError('A prepared head and explicit backup policies are required');
    if (!Number.isFinite(yieldAfterMs) || yieldAfterMs < 0 || typeof yieldToHost !== 'function') throw new RangeError('Invalid export scheduling budget');
    if (memory !== undefined && (!memory || typeof memory.settings !== 'object' || !Array.isArray(memory.conversationOrder)
        || !memory.conversations || typeof memory.conversations !== 'object')) throw new TypeError('Memory sections require settings, conversations and their order');
    checkAbort(signal);
    const reader = await store.openReader(head);
    const checkedReader = { ...reader, async *readRecord(key, options) {
        checkAbort(signal);
        for await (const chunk of reader.readRecord(key, { signal, ...options })) { checkAbort(signal); yield chunk; }
    } };
    const tree = createJsonRecordTreeReader(checkedReader);
    const value = ref => ref ? RecordValue.from(checkedReader, ref) : RecordValue.value(undefined);
    const truthy = async ref => !!ref && await value(ref).truthy();
    let released = false, active = false, started = false, completed = false;
    const ensureOpen = extraSignal => { checkAbort(signal); checkAbort(extraSignal); if (released) throw fail('EXPORT_SOURCE_UNAVAILABLE'); };
    let deadline = performance.now() + yieldAfterMs;
    async function checkpoint(extraSignal) {
        ensureOpen(extraSignal);
        if (performance.now() >= deadline) { await yieldToHost(); ensureOpen(extraSignal); deadline = performance.now() + yieldAfterMs; }
    }
    async function scalarId(ref) {
        if (ref?.kind !== 'scalar' || (await reader.recordInfo(ref.node)).bytes > 1024) return undefined;
        const id = await tree.materialize(ref, { maxBytes: 1024 });
        return typeof id === 'string' ? id : undefined;
    }
    async function placeholder(ref) {
        if (ref?.kind !== 'object') return true;
        const messages = await tree.get(ref, 'messages');
        if (messages?.kind === 'array' && (await tree.metadata(messages)).count) return false;
        if (await truthy(await tree.get(ref, 'character'))) return false;
        const group = await tree.get(ref, 'group'), members = group?.kind === 'object' && await tree.get(group, 'members');
        if (members?.kind === 'array' && (await tree.metadata(members)).count) return false;
        const title = await tree.get(ref, 'title');
        if (!await truthy(title)) return true;
        const titles = ['new chat', '新对话', '新對話']; let prefix = '', space = '';
        for await (const part of recordStringWindows(await recordString(value(title)))) {
            await checkpoint();
            for (const char of part.toLowerCase()) {
                if (!char.trim()) { if (prefix && space.length < 10) space += char; continue; }
                prefix += space + char; space = '';
                if (!titles.some(item => item.startsWith(prefix))) return false;
            }
        }
        return !prefix || titles.includes(prefix);
    }
    try {
        const root = await tree.root();
        if (root.kind !== 'object') throw fail('EXPORT_SOURCE_UNAVAILABLE');
        const settings = await tree.get(root, 'settings'), conversations = await tree.get(root, 'conversations');
        const order = await tree.get(root, 'conversationOrder');
        if (settings?.kind !== 'object' || conversations?.kind !== 'object' || order?.kind !== 'array') throw fail('EXPORT_SOURCE_UNAVAILABLE');
        const selected = [], conversationMap = new Map();
        for await (const { key, child } of tree.properties(conversations)) { ensureOpen(); conversationMap.set(key, child); }
        const header = [['version', literal(4)], ['stateSchemaVersion', literal(stateSchemaVersion)], ['type', literal('opentavern-full-export')],
            ['messageHistoryVersion', literal(messageHistoryVersion)], ['exported_at', literal(exportedAt)]];
        async function storedDescriptor() {
            // Preserve the prepared order's entries (including duplicates), matching
            // the existing v4 view rather than adding unlisted conversations.
            for await (const { child } of tree.members(order)) {
                ensureOpen(); const id = await scalarId(child), ref = conversationMap.get(id);
                if (ref && !await placeholder(ref)) selected.push({ ref, id: await tree.get(ref, 'id') });
            }
            const worldBooks = await tree.get(root, 'worldBooks'), books = new Map();
            if (worldBooks?.kind === 'object') for await (const { key, child } of tree.properties(worldBooks)) { ensureOpen(); books.set(key, child); }
            const bindings = await tree.get(settings, 'globalWorldBookIds'), globalIds = [], seen = new Set();
            if (bindings?.kind === 'array') for await (const { child } of tree.members(bindings)) {
                ensureOpen(); const id = await scalarId(child);
                if (!id || !/^[a-z0-9][a-z0-9-]{0,80}$/i.test(id) || seen.has(id) || !await truthy(books.get(id))) continue;
                seen.add(id); globalIds.push(literal(id));
            }
            const settingEntries = new Map();
            for await (const { key, child } of tree.properties(settings)) { ensureOpen(); settingEntries.set(key, record(child)); }
            settingEntries.set('globalWorldBookIds', array(globalIds));
            if (!presetLibraryReadOnly && await truthy(await tree.get(settings, 'sillyTavernPresetLibrary'))) settingEntries.delete('sillyTavernPreset');
            if (!includeApiKeys || !await truthy(await tree.get(settings, 'saveApiKey'))) {
                settingEntries.set('apiKey', literal('')); settingEntries.set('summarizeApiKey', literal(''));
            }
            if (!includeApiKeys || !await truthy(await tree.get(settings, 'saveTtsApiKey'))) settingEntries.set('ttsApiKey', literal(''));
            const fallback = async (key, empty) => { const ref = await tree.get(root, key); return await truthy(ref) ? record(ref) : literal(empty); };
            return object(new Map([
                ...header, ['settings', object(settingEntries)], ['conversations', array(selected.map(item => record(item.ref)))],
                ['conversationOrder', array(selected.map(item => record(item.id)))],
                ['worldBookOrder', await fallback('worldBookOrder', [])], ['characters', await fallback('characters', {})],
                ['worldBooks', await fallback('worldBooks', {})], ['charactersMigrated', literal(await truthy(await tree.get(root, 'charactersMigrated')) || await truthy(await tree.get(root, '_charactersMigrated')))]]));
        }
        // The host's in-memory sections, settings already filtered for export,
        // replace the stored ones (unsaved edits included); each conversation
        // shell takes its planner-owned fields from the stored conversation.
        // They are streamed as given: the host passes a copy nothing else
        // changes, taken together with the head.
        async function memoryDescriptor() {
            const planner = new Set(RECORD_CONVERSATION_PLANNER_FIELDS), ids = [], items = [];
            for (const id of memory.conversationOrder) {
                ensureOpen(); const shell = typeof id === 'string' && Object.hasOwn(memory.conversations, id) ? memory.conversations[id] : null;
                if (!shell || typeof shell !== 'object') continue;
                const stored = conversationMap.get(id), entries = new Map();
                for (const [field, value] of Object.entries(shell)) if (!planner.has(field)) entries.set(field, literal(value));
                if (stored?.kind === 'object') for (const field of planner) { const ref = await tree.get(stored, field); if (ref) entries.set(field, record(ref)); }
                ids.push(literal(id)); items.push(object(entries));
            }
            return object(new Map([...header, ['settings', literal(memory.settings)], ['conversations', array(items)], ['conversationOrder', array(ids)],
                ['worldBookOrder', literal(memory.worldBookOrder || [])], ['characters', literal(memory.characters || {})],
                ['worldBooks', literal(memory.worldBooks || {})], ['charactersMigrated', literal(!!memory.charactersMigrated)]]));
        }
        const descriptor = memory ? await memoryDescriptor() : await storedDescriptor();
        ensureOpen();
        async function* createByteStream({ chunkBytes = 240 * 1024, maxScalarBytes = 256 * 1024 * 1024,
            maxDepth = 256, signal: streamSignal } = {}) {
            ensureOpen(streamSignal);
            if (started) throw fail('EXPORT_SOURCE_UNAVAILABLE');
            if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 240 * 1024 || !Number.isSafeInteger(maxScalarBytes)
                || maxScalarBytes < 1 || !Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 512) throw new RangeError('Invalid record export budget');
            started = true; active = true;
            const encoder = new TextEncoder(), encode = text => encoder.encode(text);
            const options = { chunkBytes, maxScalarBytes, maxDepth, signal: streamSignal || signal, yieldAfterMs, yieldToHost };
            async function* walk(node, depth, path) {
                ensureOpen(streamSignal);
                if (node.ref?.kind === 'scalar') {
                    if ((await reader.recordInfo(node.ref.node)).bytes > maxScalarBytes) throw fail('EXPORT_ENTRY_TOO_LARGE', { path, limitBytes: maxScalarBytes });
                    // Stored scalar tokens are validated JSON. Copy their bytes;
                    // no body, attachment or full conversation is materialized.
                    for await (const bytes of tree.scalarChunks(node.ref, { signal: streamSignal || signal })) { await checkpoint(streamSignal); yield bytes; }
                    return;
                }
                if (Object.hasOwn(node, 'literal')) { yield* createFullBackupByteStream(node.literal, options); return; }
                if (depth >= maxDepth) throw new RangeError('Backup nesting limit exceeded');
                const isArray = !!node.array || node.ref?.kind === 'array';
                yield encode(isArray ? '[' : '{'); let first = true, index = 0;
                async function* entries() {
                    if (node.array) { for (const item of node.array) yield [index++, item]; }
                    else if (node.object) yield* node.object;
                    else if (isArray) { for await (const item of tree.members(node.ref)) yield [item.key, record(item.child)]; }
                    else { for await (const item of tree.properties(node.ref)) yield [item.key, record(item.child)]; }
                }
                for await (const [key, item] of entries()) {
                    ensureOpen(streamSignal); if (!isArray && omitted.has(key)) continue;
                    if (!first) yield encode(','); first = false;
                    if (!isArray) { yield* createFullBackupByteStream(key, options); yield encode(':'); }
                    yield* walk(item, depth + 1, isArray ? path + '[' + key + ']' : path + '.' + key.slice(0, 80));
                }
                yield encode(isArray ? ']' : '}');
            }
            try {
                let buffer = new Uint8Array(chunkBytes), used = 0;
                for await (const bytes of walk(descriptor, 0, '')) {
                    for (let offset = 0; offset < bytes.length;) {
                        ensureOpen(streamSignal);
                        const count = Math.min(bytes.length - offset, chunkBytes - used);
                        buffer.set(bytes.subarray(offset, offset + count), used); used += count; offset += count;
                        if (used === chunkBytes) { yield buffer; buffer = new Uint8Array(chunkBytes); used = 0; }
                    }
                }
                ensureOpen(streamSignal); if (used) yield buffer.slice(0, used);
                ensureOpen(streamSignal); completed = true;
            } finally { active = false; }
        }
        return Object.freeze({ head: reader.head, conversationCount: descriptor.object.get('conversations').array.length, createByteStream,
            async validate() { ensureOpen(); if (!completed) return false; await reader.recordInfo('json:root'); ensureOpen(); return true; },
            async release() { if (released) return; if (active) throw fail('EXPORT_SOURCE_BUSY'); await reader.close(); released = true; }
        });
    } catch (error) { await reader.close(); throw error; }
}

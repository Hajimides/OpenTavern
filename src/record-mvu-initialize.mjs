import { visitRecordWorldInfoEntries } from './record-world-info-lookup.mjs';
import { visitRecordCharacterScripts } from './record-message-tag-scripts.mjs';
import { replayRecordMvuInitialization } from './record-mvu-snapshots.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
const reserved = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
const marker = /<(?:UpdateVariable|JSONPatch|json_patch|initvar)\b/i;

// Explicit ensure/force transaction. Reads never seed variables or emit events.
// The host supplies its actual synchronous parser, merger and MVU interpreter.
export async function planRecordMvuInitialization(snapshot, { conversationKey, force = false, now = Date.now(),
    createData, normalizeData, applyContent, parseStructured, unwrap, extractBlocks, mergeInit, extractDefaults,
    maxReadBytes = 16 * 1024 * 1024, maxScanBytes = 256 * 1024 * 1024,
    maxStateBytes = 2 * 1024 * 1024, maxScan = 10000, worldInfo = {}, replay = {}, signal } = {}) {
    if (typeof conversationKey !== 'string' || !conversationKey || reserved.has(conversationKey) || typeof force !== 'boolean' || !Number.isFinite(now) ||
        [createData, normalizeData, applyContent, parseStructured, unwrap, extractBlocks, mergeInit, extractDefaults].some(fn => typeof fn !== 'function')) throw new TypeError('Invalid MVU initialization');
    for (const [n, max] of [[maxReadBytes, 64 * 1024 * 1024], [maxScanBytes, 64 * 1024 ** 3], [maxStateBytes, 64 * 1024 * 1024], [maxScan, 1000000]]) {
        if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new RangeError('Invalid MVU initialization budget');
    }
    worldInfo = { ...worldInfo }; replay = { ...replay };
    const check = () => { if (signal?.aborted) throw new DOMException('MVU initialization cancelled', 'AbortError'); };
    let bytesRead = 0, scanBytes = 0, scanned = 0;
    function scan() { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'MVU initialization scan budget exceeded'); }
    async function field(handle, key) { check(); return handle?.kind === 'object' ? snapshot.field(handle, key) : undefined; }
    async function fields(handle, keys) {
        check(); if (handle?.kind !== 'object') return {};
        if (bytesRead >= maxReadBytes) throw fail('RECORD_READ_BUDGET', 'MVU initialization read budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: maxReadBytes - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    async function scalar(handle) {
        check(); if (!handle) return undefined;
        if (handle.kind !== 'scalar') throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU text requires scalar data');
        const size = await snapshot.scalarBytes(handle);
        if (size > maxReadBytes - bytesRead) throw fail('RECORD_READ_BUDGET', 'MVU initialization scalar budget exceeded');
        const value = await snapshot.read(handle, { maxBytes: maxReadBytes - bytesRead }); bytesRead += size; check(); return value;
    }
    async function contains(handle, regex, fallback) {
        check(); if (!handle) return false;
        if (handle.kind !== 'scalar') return regex.test(String(await fallback() || ''));
        const size = await snapshot.scalarBytes(handle);
        if (size > maxScanBytes - scanBytes) throw fail('RECORD_READ_BUDGET', 'MVU source scan budget exceeded');
        scanBytes += size; let tail = '';
        for await (const part of snapshot.scalarTextWindows(handle, { maxBytes: size, signal })) {
            const text = tail + part, match = regex.exec(text);
            // Retain one following character before accepting a word boundary.
            if (match && match.index + match[0].length < text.length) return true;
            tail = text.slice(-128);
        }
        return regex.test(tail);
    }
    async function bounded(value) {
        if (!plain(value) || value.then) throw new TypeError('Synchronous MVU object required');
        let size = 0;
        for await (const chunk of createFullBackupByteStream(value, { signal, chunkBytes: 4096,
            replacer(key, item) {
                if (reserved.has(key)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Reserved MVU field cannot be persisted');
                return item;
            } })) {
            size += chunk.byteLength;
            if (size > maxStateBytes) throw fail('RECORD_READ_BUDGET', 'MVU initialization state budget exceeded');
        }
        check(); return value;
    }
    const noChange = (emptyMvu = false) => ({ changed: false, operations: [], effects: {}, emptyMvu });
    check();
    const conv = await field(await field(snapshot.root, 'conversations'), conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    const mvu = await field(conv, 'mvu'), initialHandle = await field(mvu, 'initial'), currentHandle = await field(mvu, 'current');
    if (!force && mvu?.kind === 'object' && initialHandle?.kind === 'object' && currentHandle?.kind === 'object' &&
        (await fields(mvu, ['version'])).version === 1) return noChange();
    if (!force && mvu && mvu.kind !== 'object' && (mvu.kind !== 'scalar' || await scalar(mvu))) throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU container requires normalization');
    const newly = force || initialHandle?.kind !== 'object';
    const base = ['conversations', conversationKey], operations = [];
    let data = newly ? await bounded(createData()) : null, hasMarker = false;
    async function merge(parsed, fingerprint, label) {
        const returned = mergeInit(data, parsed, fingerprint, label);
        if (returned?.then) throw new TypeError('Synchronous MVU merge required');
        await bounded(data);
    }
    const sources = await visitRecordWorldInfoEntries(snapshot, conv, { maxScan, ...worldInfo, charactersOnly: !newly, signal }, async row => {
        if (!newly) return;
        if (!/\[\s*initvar\s*\]|\binitvar\b/i.test(row.label) &&
            !await contains(row.content, /<initvar\b/i, () => row.inline)) return;
        hasMarker = true;
        const content = unwrap(await row.readContent()), blocks = extractBlocks(content, 'initvar');
        const payload = blocks.length ? blocks.map(unwrap).join('\n') : content;
        if (String(payload || '').trim()) await merge(parseStructured(payload), row.fingerprint, row.sourceName + ':' + row.label);
    });
    const characters = sources.characters, bags = [];
    let extensionIndex = 0;
    for (const character of characters) {
        scan(); const raw = await field(character, 'rawCard'), rawData = await field(raw, 'data');
        for (const bag of [await field(character, 'extensions'), await field(rawData?.kind === 'object' ? rawData : raw, 'extensions')]) {
            if (bag?.kind !== 'object') continue;
            if (newly) {
                const extension = await field(bag, 'mvu'), value = (await fields(extension, ['initvar'])).initvar;
                if (value != null && String(value).trim()) {
                    hasMarker = true;
                    await merge(parseStructured(unwrap(String(value))), 'extension-mvu-initvar-' + extensionIndex++, 'extensions.mvu.initvar');
                }
            }
            bags.push(bag);
        }
    }
    async function scripts(visit) {
        for (const character of characters) {
            if (scanned >= maxScan || bytesRead >= maxReadBytes || scanBytes >= maxScanBytes) throw fail('RECORD_READ_BUDGET', 'MVU script budget exceeded');
            const stats = await visitRecordCharacterScripts(snapshot, character, { maxScripts: Math.min(100000, maxScan - scanned),
                maxBytes: maxReadBytes - bytesRead, maxFingerprintBytes: maxScanBytes - scanBytes, signal }, visit);
            scanned += stats.scanned; bytesRead += stats.bytesRead; scanBytes += stats.fingerprintBytes;
            if (scanBytes > maxScanBytes) throw fail('RECORD_READ_BUDGET', 'MVU source scan budget exceeded');
        }
    }

    const history = await field(conv, 'messages');
    if (history && history.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU history requires normalization');
    const count = history ? await snapshot.arrayLength(history) : 0;
    async function* messages() {
        for (let offset = 0; offset < count; offset += 200) {
            for (const message of (await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) })).items) {
                scan();
                if (message.kind === 'scalar' && !await scalar(message)) continue;
                if (message.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU message requires normalization');
                yield message;
            }
        }
    }
    if (newly && !force && mvu?.kind !== 'object' && !hasMarker) {
        await scripts(async ({ field, readBody }) => {
            if (!hasMarker) hasMarker = await contains(await field('content'), /registerMvuSchema/i, async () => (await readBody()).content);
        });
        if (!hasMarker) for await (const message of messages()) {
            hasMarker = await contains(await field(message, 'content'), marker, async () => (await fields(message, ['content'])).content);
            const swipes = await field(message, 'swipes');
            if (!hasMarker && swipes?.kind === 'array') {
                const length = await snapshot.arrayLength(swipes);
                for (let offset = 0; offset < length && !hasMarker; offset += 200) {
                    for (const item of (await snapshot.arrayPage(swipes, { offset, limit: Math.min(200, length - offset) })).items) {
                        scan(); hasMarker = await contains(item, marker, () => { throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU swipe requires scalar data'); });
                        if (hasMarker) break;
                    }
                }
            }
            if (hasMarker) break;
        }
        if (!hasMarker) return noChange(true);
    }
    const seeds = {};
    for (const bag of bags) {
        const lower = await field(bag, 'tavern_helper'), helper = lower?.kind === 'object' ? lower : await field(bag, 'TavernHelper');
        const variables = (await fields(helper, ['variables'])).variables;
        if (plain(variables)) for (const key of Object.keys(variables)) {
            if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
            if (typeof seeds[key] === 'undefined') seeds[key] = variables[key];
        }
        await bounded(seeds);
    }
    if (Object.keys(seeds).length) {
        const old = (await fields(conv, ['stLocalVars'])).stLocalVars, local = plain(old) ? old : {};
        let changed = !plain(old);
        for (const key of Object.keys(seeds)) if (typeof local[key] === 'undefined') { local[key] = seeds[key]; changed = true; }
        if (changed) operations.push({ op: 'set', path: [...base, 'stLocalVars'], value: await bounded(local) });
    }
    let current, greetingIndex;
    if (newly) {
        let greetingBlocks = [];
        const blocks = value => extractBlocks(value, 'initvar').filter(block => String(block || '').trim());
        for await (const message of messages()) {
            const header = await fields(message, ['role', 'swipe_id']);
            if (String(header.role || '').toLowerCase() !== 'assistant') continue;
            const swipes = await field(message, 'swipes'), length = swipes?.kind === 'array' ? await snapshot.arrayLength(swipes) : 0;
            let content;
            if (length) {
                const rawIndex = Number(header.swipe_id), index = Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < length ? rawIndex : 0;
                content = await scalar((await snapshot.arrayPage(swipes, { offset: index, limit: 1 })).items[0]);
            } else content = (await fields(message, ['content'])).content;
            greetingBlocks = blocks(content);
            if (greetingBlocks.length) greetingIndex = header.swipe_id == null ? 0 : header.swipe_id;
            break;
        }
        if (!greetingBlocks.length) {
            const character = characters[0] || await field(conv, 'character');
            let index = 0;
            greetingBlocks = blocks((await fields(character, ['first_mes'])).first_mes);
            if (greetingBlocks.length) greetingIndex = index;
            for (const key of ['alternate_greetings', ...(sources.isGroup ? ['group_only_greetings'] : [])]) {
                if (greetingBlocks.length) break;
                const list = await field(character, key);
                if (list?.kind !== 'array') continue;
                const length = await snapshot.arrayLength(list);
                for (let offset = 0; offset < length && !greetingBlocks.length; offset += 200) {
                    for (const item of (await snapshot.arrayPage(list, { offset, limit: Math.min(200, length - offset) })).items) {
                        scan(); index++; greetingBlocks = blocks(await scalar(item));
                        if (greetingBlocks.length) { greetingIndex = index; break; }
                    }
                }
            }
        }
        for (let i = 0; i < greetingBlocks.length; i++) await merge(parseStructured(unwrap(greetingBlocks[i])), 'greeting-initvar-' + i, 'greeting:<initvar>');
        if (!Object.keys(data.stat_data).length) {
            let index = 0;
            await scripts(async ({ header, field, readBody }) => {
                if (header.enabled === false) return;
                // Any extractable Zod defaults necessarily contain z.object.
                if (!await contains(await field('content'), /z\.object/i, async () => (await readBody()).content)) return;
                const parsed = extractDefaults((await readBody()).content);
                if (plain(parsed) && Object.keys(parsed).length) await merge(parsed, 'zod-defaults-' + index++, 'zod.schema.default');
            });
        }
        data.display_data = structuredClone(data.stat_data); await bounded(data);
        current = count ? (await replayRecordMvuInitialization(snapshot, conv,
            { ...replay, maxStateBytes, indices: [count - 1], includeCurrent: false, normalizeData, applyContent, signal }, data)).states[0].data : structuredClone(data);
        await bounded(current);
        // buildMvuInitialData records the greeting index before conv.mvu is assigned.
        if (greetingIndex !== undefined) operations.push({ op: 'set', path: [...base, 'mvuInitVarGreetingIndex'], value: greetingIndex });
        operations.push({ op: 'set', path: [...base, 'mvu'], value: { version: 1, initial: data, current, initializedAt: now } });
    } else {
        const old = await fields(mvu, ['initial', 'current']);
        data = await bounded(normalizeData(old.initial)); current = await bounded(normalizeData(old.current || old.initial));
        operations.push(...['version', 'initial', 'current'].map(key => ({ op: 'set', path: [...base, 'mvu', key], value: { version: 1, initial: data, current }[key] })));
    }
    check();
    return { changed: true, operations, effects: { conversationKey,
        ...(newly ? { mvuInitialized: { chatId: (await fields(conv, ['id'])).id || '', variables: current } } : {}) } };
}

// seedConversationTavernHelperVariables for an already initialized MVU state:
// first-wins TavernHelper variables of getConversationCharacters, added to
// stLocalVars only where undefined. Returns the set operation, if any.
export async function planRecordTavernHelperSeed(snapshot, conversation, base, { maxScan = 10000, maxReadBytes = 16 * 1024 * 1024,
    maxStateBytes = 2 * 1024 * 1024, worldInfo = {}, signal } = {}) {
    const check = () => { if (signal?.aborted) throw new DOMException('MVU seeding cancelled', 'AbortError'); };
    let bytesRead = 0;
    async function field(handle, key) { check(); return handle?.kind === 'object' ? snapshot.field(handle, key) : undefined; }
    async function fields(handle, keys) {
        check(); if (handle?.kind !== 'object') return {};
        if (bytesRead >= maxReadBytes) throw fail('RECORD_READ_BUDGET', 'MVU seed read budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: maxReadBytes - bytesRead });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    const size = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    const sources = await visitRecordWorldInfoEntries(snapshot, conversation, { maxScan, ...worldInfo, charactersOnly: true, signal }, async () => {});
    const seeds = {};
    for (const character of sources.characters) {
        const raw = await field(character, 'rawCard'), rawData = await field(raw, 'data');
        for (const bag of [await field(character, 'extensions'), await field(rawData?.kind === 'object' ? rawData : raw, 'extensions')]) {
            if (bag?.kind !== 'object') continue;
            const lower = await field(bag, 'tavern_helper'), helper = lower?.kind === 'object' ? lower : await field(bag, 'TavernHelper');
            const variables = (await fields(helper, ['variables'])).variables;
            if (plain(variables)) for (const key of Object.keys(variables)) {
                if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
                if (typeof seeds[key] === 'undefined') seeds[key] = variables[key];
            }
            if (size(seeds) > maxStateBytes) throw fail('RECORD_READ_BUDGET', 'MVU seed state budget exceeded');
        }
    }
    if (!Object.keys(seeds).length) return null;
    const old = (await fields(conversation, ['stLocalVars'])).stLocalVars, local = plain(old) ? old : {};
    let changed = !plain(old);
    for (const key of Object.keys(seeds)) if (typeof local[key] === 'undefined') { local[key] = seeds[key]; changed = true; }
    if (size(local) > maxStateBytes) throw fail('RECORD_READ_BUDGET', 'MVU seed state budget exceeded');
    check(); return changed ? { op: 'set', path: [...base, 'stLocalVars'], value: local } : null;
}

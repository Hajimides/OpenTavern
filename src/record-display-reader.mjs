import { readRecordFrontendScripts } from './record-frontend-scripts.mjs';
import { readRecordMessageTagScripts } from './record-message-tag-scripts.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Display context read cancelled', 'AbortError'); };
const switches = ['lang', 'userName', 'showReplyAvatar', 'showCotEnabled', 'showMsgTokenUsage', 'regexScriptsEnabled'];
const ruleHeaders = ['disabled', 'enabled', 'placement', 'markdownOnly', 'promptOnly', 'runOnEdit', 'minDepth', 'maxDepth'];
const ruleFields = ['id', 'scriptName', 'name', 'findRegex', 'regex', 'find', 'replaceString', 'replacement', 'replace', 'flags', 'trimStrings', ...ruleHeaders];
function budget(snapshot, maximum, signal) {
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 64 * 1024 * 1024) throw new RangeError('Invalid display read budget');
    let remaining = maximum;
    return { async fields(handle, names) {
        check(signal);
        if (!handle || handle.kind !== 'object') return { data: {}, present: [], bytesRead: 0 };
        if (remaining < 1) throw fail('RECORD_READ_BUDGET', 'Display context exceeds read budget');
        const result = await snapshot.readFields(handle, names, { maxBytes: remaining }); remaining -= result.bytesRead; check(signal); return result;
    }, get bytesRead() { return maximum - remaining; } };
}

// Uses the enclosing conversation view's pinned snapshot and lifetime. Contexts
// are explicit read projections; no settings/card/conversation object is made
// to masquerade as a complete entity that could be saved by the old UI.
export function createRecordDisplayReader(snapshot) {
    const contexts = new WeakMap();
    async function settingsHandle() {
        const value = await snapshot.field(snapshot.root, 'settings');
        if (value && value.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Settings require normalization');
        return value;
    }
    async function registered(name) {
        if (typeof name !== 'string' || !name.trim()) return undefined;
        const cards = await snapshot.field(snapshot.root, 'characters');
        return cards?.kind === 'object' ? snapshot.field(cards, name.trim().toLowerCase()) : undefined;
    }
    async function context(conversation, message, { maxBytes = 128 * 1024, signal, labels = {} } = {}) {
        check(signal); const read = budget(snapshot, maxBytes, signal), settings = await settingsHandle();
        const settingsProjection = await read.fields(settings, switches);
        const { data: messageHeader } = await read.fields(message, ['role', 'speaker', 'editedAt']);
        const group = await snapshot.field(conversation, 'group');
        const members = group?.kind === 'object' ? await snapshot.field(group, 'members') : null;
        const count = members?.kind === 'array' ? await snapshot.arrayLength(members) : 0, isGroup = count >= 2;
        let character, name, displayName, memberHeaders = [];
        if (isGroup) {
            for (let offset = 0; offset < count; offset += 200) {
                for (const member of (await snapshot.arrayPage(members, { offset, limit: 200 })).items) {
                    check(signal);
                    if (member.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group member requires normalization');
                    const { data } = await read.fields(member, ['order']);
                    const card = await snapshot.field(member, 'character');
                    if (card?.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group character requires normalization');
                    const header = await read.fields(card, ['name']);
                    if (typeof header.data.name !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character name requires normalization');
                    memberHeaders.push({ order: data.order, name: header.data.name, handle: card });
                }
            }
            memberHeaders.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            const speaker = messageHeader.speaker ? String(messageHeader.speaker).trim() : '';
            const match = speaker && memberHeaders.find(item => item.name && (item.name === speaker || item.name.toLowerCase() === speaker.toLowerCase()));
            character = match ? match.handle : speaker ? await registered(speaker) : null;
            if (!character || character.kind !== 'object') character = memberHeaders[0]?.handle;
            displayName = messageHeader.speaker || memberHeaders[0]?.name;
        } else {
            const value = await snapshot.field(conversation, 'character');
            character = value?.kind === 'object' ? value : undefined;
        }
        const characterHeader = await read.fields(character, ['name', 'regexScriptsEnabled', 'regexScriptsPromptEnabled']);
        name = characterHeader.data.name;
        if (name !== undefined && typeof name !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character name requires normalization');
        if (!isGroup) displayName = messageHeader.speaker || (character ? name : labels.assistant ?? 'Assistant');
        if (messageHeader.role === 'user') displayName = settingsProjection.data.userName || labels.you || 'You';
        const registry = await registered(name);
        const result = Object.freeze({ settings: settingsProjection, message: Object.freeze(messageHeader),
            speakerName: displayName, character: Object.freeze({ header: characterHeader, handle: character, registryHandle: registry }),
            group: Object.freeze({ isGroup, members: Object.freeze(memberHeaders.map(item => Object.freeze(item))) }), bytesRead: read.bytesRead });
        contexts.set(result, { settings, character, registry, characterName: name,
            showReplyAvatar: settingsProjection.data.showReplyAvatar,
            globalRegexEnabled: settingsProjection.data.regexScriptsEnabled === true,
            characterRegexEnabled: characterHeader.data.regexScriptsEnabled === true,
            characterPromptRegexEnabled: characterHeader.data.regexScriptsPromptEnabled === true });
        check(signal); return result;
    }
    // The formatting RPC uses conv.character, with the legacy current group
    // speaker fallback only when that card is absent. Historical speaker cards
    // and their avatars are deliberately not part of this projection.
    async function frontendContext(conversation, { maxBytes = 128 * 1024, maxScan = 10000, signal } = {}) {
        check(signal);
        if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 1000000) throw new RangeError('Invalid format context scan limit');
        const read = budget(snapshot, maxBytes, signal), settings = await settingsHandle();
        const settingsProjection = await read.fields(settings, ['userName', 'regexScriptsEnabled']);
        let character = await snapshot.field(conversation, 'character'), scanned = 0;
        if (character?.kind === 'scalar' && !(await read.fields(conversation, ['character'])).data.character) character = null;
        if (!character) {
            const speaker = await currentSpeaker(conversation, read, signal, maxScan);
            character = speaker.handle; scanned = speaker.scanned;
        }
        const header = await read.fields(character, ['name', 'regexScriptsEnabled']);
        if (header.data.name !== undefined && typeof header.data.name !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character name requires normalization');
        const result = Object.freeze({ settings: settingsProjection, character: Object.freeze({ header }), bytesRead: read.bytesRead, scanned });
        contexts.set(result, { settings, character, globalRegexEnabled: settingsProjection.data.regexScriptsEnabled === true,
            characterRegexEnabled: header.data.regexScriptsEnabled === true });
        check(signal); return result;
    }
    // getCurrentSpeakerCharacter for a group: temporary, stored, last assistant
    // speaker, then the first unmuted member. handle is undefined otherwise.
    async function currentSpeaker(conversation, read, signal, maxScan) {
        let character, scanned = 0;
        const group = await snapshot.field(conversation, 'group');
        const members = group?.kind === 'object' ? await snapshot.field(group, 'members') : null;
        const count = members?.kind === 'array' ? await snapshot.arrayLength(members) : 0;
        const available = [];
        function scan() { check(signal); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Format speaker scan limit exceeded'); }
        if (count >= 2) {
            for (let offset = 0; offset < count; offset += 200) {
                for (const member of (await snapshot.arrayPage(members, { offset, limit: 200 })).items) {
                    scan(); const { data } = await read.fields(member, ['muted', 'order']);
                    const card = member.kind === 'object' ? await snapshot.field(member, 'character') : null;
                    if (data.muted || !card) continue;
                    if (card.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Group card requires normalization');
                    available.push({ handle: card, order: data.order, name: (await read.fields(card, ['name'])).data.name });
                }
            }
            available.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            const find = value => {
                const key = String((typeof value === 'string' ? value : value?.name) || '').trim().toLowerCase();
                return key ? available.find(item => String(item.name || '').trim().toLowerCase() === key)?.handle : null;
            };
            const nextHandle = await snapshot.field(conversation, '_nextGroupSpeaker');
            const next = nextHandle?.kind === 'object' ? (await read.fields(nextHandle, ['name'])).data
                : (await read.fields(conversation, ['_nextGroupSpeaker'])).data._nextGroupSpeaker;
            const stored = String((await read.fields(group, ['activeSpeakerName'])).data.activeSpeakerName || '').trim();
            character = find(next) || find(stored);
            if (!character && !stored && available.length) {
                const history = await snapshot.field(conversation, 'messages');
                let before = history?.kind === 'array' ? await snapshot.arrayLength(history) : 0;
                while (before && !character) {
                    const start = Math.max(0, before - 200), page = await snapshot.arrayPage(history, { offset: start, limit: before - start });
                    for (let i = page.items.length - 1; i >= 0 && !character; i--) {
                        scan(); const { data } = await read.fields(page.items[i], ['role', 'stage', 'speaker']);
                        if (data.role === 'assistant' && data.stage !== 'second' && data.speaker) character = find(data.speaker);
                    }
                    before = start;
                }
            }
            character ||= available[0]?.handle;
        }
        return { handle: character, scanned, isGroup: count >= 2 };
    }
    // Prompt-phase formatting uses the current speaker in a group, otherwise
    // conv.character; character regex follows regexScriptsPromptEnabled.
    async function promptContext(conversation, { maxBytes = 128 * 1024, maxScan = 10000, signal } = {}) {
        check(signal);
        if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 1000000) throw new RangeError('Invalid format context scan limit');
        const read = budget(snapshot, maxBytes, signal), settings = await settingsHandle();
        const settingsProjection = await read.fields(settings, ['userName', 'regexScriptsEnabled']);
        const speaker = await currentSpeaker(conversation, read, signal, maxScan);
        let character = speaker.handle;
        if (!speaker.isGroup) {
            character = await snapshot.field(conversation, 'character');
            if (character?.kind === 'scalar' && !(await read.fields(conversation, ['character'])).data.character) character = null;
            if (character && character.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character requires normalization');
        }
        const header = await read.fields(character, ['name', 'regexScriptsPromptEnabled']);
        if (header.data.name !== undefined && typeof header.data.name !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Character name requires normalization');
        const result = Object.freeze({ settings: settingsProjection, character: Object.freeze({ header }), bytesRead: read.bytesRead, scanned: speaker.scanned });
        contexts.set(result, { settings, character, globalRegexEnabled: settingsProjection.data.regexScriptsEnabled === true,
            characterPromptRegexEnabled: header.data.regexScriptsPromptEnabled === true });
        check(signal); return result;
    }
    function owned(value) {
        const entry = contexts.get(value); if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Display context belongs to another view'); return entry;
    }
    async function avatar(value, { maxBytes = 8 * 1024 * 1024, signal } = {}) {
        const entry = owned(value), read = budget(snapshot, maxBytes, signal); check(signal);
        if (!entry.showReplyAvatar) return Object.freeze({ enabled: false, bytesRead: 0 });
        for (const [scope, handle] of [['registered', entry.registry], ['conversation', entry.character]]) {
            for (const field of ['avatar', 'previewImage']) {
                const result = await read.fields(handle, [field]);
                if (result.data[field]) {
                    if (typeof result.data[field] !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Avatar requires normalized text');
                    return Object.freeze({ enabled: true, value: result.data[field], scope, field, bytesRead: read.bytesRead });
                }
            }
        }
        // PUBLIC_CARDS and URL resolution are host-owned static assets. Their
        // fallback is requested only after all stored image fields are empty.
        return Object.freeze({ enabled: true, value: '', needsPublicFallback: true,
            characterName: entry.characterName || '', bytesRead: read.bytesRead });
    }
    async function activePreset(settings, read, signal) {
        if (!settings) return { status: 'default', handle: null };
        const library = await snapshot.field(settings, 'sillyTavernPresetLibrary');
        const absentLibrary = !library || (library.kind === 'scalar' && !(await read.fields(settings, ['sillyTavernPresetLibrary'])).data.sillyTavernPresetLibrary);
        if (absentLibrary) {
            const legacy = await snapshot.field(settings, 'sillyTavernPreset');
            return { status: legacy?.kind === 'object' ? 'legacy' : 'default', handle: legacy?.kind === 'object' ? legacy : null };
        }
        if (library.kind !== 'object') return { status: 'unsupported', handle: null };
        const { data } = await read.fields(library, ['version', 'activeId']);
        const items = await snapshot.field(library, 'items');
        if (data.version !== 1 || items?.kind !== 'array') return { status: 'unsupported', handle: null };
        const count = await snapshot.arrayLength(items); let selected, builtin;
        for (let offset = 0; offset < count; offset += 200) {
            for (const item of (await snapshot.arrayPage(items, { offset, limit: 200 })).items) {
                check(signal);
                if (item.kind !== 'object') return { status: 'unsupported', handle: null };
                const preset = await snapshot.field(item, 'preset');
                if (preset?.kind !== 'object') return { status: 'unsupported', handle: null };
                const { data: header } = await read.fields(item, ['id']);
                if (typeof header.id !== 'string' || !header.id) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Preset ID requires normalization');
                if (header.id === data.activeId && !selected) selected = preset;
                if (header.id === 'builtin' && !builtin) builtin = preset;
            }
        }
        return { status: selected ? 'active' : 'default', handle: selected || builtin || null };
    }
    async function regex(value, { maxBytes = 1024 * 1024, maxScripts = 10000, includeScript, forPrompt = false, signal } = {}) {
        const entry = owned(value), read = budget(snapshot, maxBytes, signal), scripts = [], sources = [];
        if (typeof includeScript !== 'function') throw new TypeError('Explicit regex applicability predicate required');
        if (!Number.isSafeInteger(maxScripts) || maxScripts < 1 || maxScripts > 100000) throw new RangeError('Invalid script scan limit');
        let scanned = 0;
        async function append(handle, scope) {
            if (handle?.kind !== 'array') return;
            const count = await snapshot.arrayLength(handle);
            if (scanned + count > maxScripts) throw fail('RECORD_READ_BUDGET', 'Regex scan limit exceeded');
            scanned += count;
            for (let offset = 0; offset < count; offset += 200) {
                for (const rule of (await snapshot.arrayPage(handle, { offset, limit: 200 })).items) {
                    check(signal); if (rule.kind !== 'object') continue;
                    const { data: header } = await read.fields(rule, ruleHeaders);
                    if (header.disabled === true || header.enabled === false || !includeScript(header)) continue;
                    const result = await read.fields(rule, ruleFields);
                    scripts.push(result.data); sources.push(scope);
                }
            }
        }
        if (entry.globalRegexEnabled) await append(await snapshot.field(entry.settings, 'regexScripts'), 'global');
        const preset = await activePreset(entry.settings, read, signal);
        const presetFlags = await read.fields(preset.handle, ['regexScriptsEnabled']);
        if (presetFlags.data.regexScriptsEnabled) await append(await snapshot.field(preset.handle, 'regexScripts'), 'preset');
        const enabled = forPrompt ? entry.characterPromptRegexEnabled : entry.characterRegexEnabled;
        if (enabled) {
            const extensions = await snapshot.field(entry.character, 'extensions');
            if (extensions?.kind === 'object') await append(await snapshot.field(extensions, 'regex_scripts'), 'character');
        }
        check(signal);
        return Object.freeze({ scripts: Object.freeze(scripts), sources: Object.freeze(sources), presetStatus: preset.status, scanned, bytesRead: read.bytesRead });
    }
    async function frontendUrls(value, { maxBytes = 4 * 1024 * 1024, maxScripts = 10000, extractUrl, signal } = {}) {
        const entry = owned(value), read = budget(snapshot, maxBytes, signal);
        if (typeof extractUrl !== 'function') throw new TypeError('Explicit remote HTML URL extractor required');
        if (!Number.isSafeInteger(maxScripts) || maxScripts < 1 || maxScripts > 100000) throw new RangeError('Invalid frontend regex scan limit');
        check(signal);
        const extensions = entry.character && await snapshot.field(entry.character, 'extensions');
        const list = extensions?.kind === 'object' ? await snapshot.field(extensions, 'regex_scripts') : null;
        const count = list?.kind === 'array' ? await snapshot.arrayLength(list) : 0;
        if (count > maxScripts) throw fail('RECORD_READ_BUDGET', 'Frontend regex scan limit exceeded');
        const urls = new Set();
        for (let offset = 0; offset < count; offset += 200) {
            for (const script of (await snapshot.arrayPage(list, { offset, limit: 200 })).items) {
                check(signal); if (script.kind !== 'object') continue;
                const { data: header } = await read.fields(script, ['disabled', 'enabled']);
                if (header.disabled === true || header.enabled === false) continue;
                let replacement = '';
                for (const key of ['replaceString', 'replacement', 'replace']) {
                    const { data } = await read.fields(script, [key]);
                    if (data[key] != null) { replacement = String(data[key]); break; }
                }
                const url = extractUrl(replacement);
                if (typeof url !== 'string') throw new TypeError('Remote HTML URL extractor must return text synchronously');
                if (url) urls.add(url);
                check(signal);
            }
        }
        return Object.freeze({ urls: Object.freeze(Array.from(urls)), scanned: count, bytesRead: read.bytesRead });
    }
    const messageTagScripts = (value, options) => readRecordMessageTagScripts(snapshot, owned(value).character, options);
    const frontendScripts = (value, options) => readRecordFrontendScripts(snapshot, owned(value).character, options);
    return Object.freeze({ context, frontendContext, promptContext, avatar, regex, messageTagScripts, frontendScripts, frontendUrls });
}

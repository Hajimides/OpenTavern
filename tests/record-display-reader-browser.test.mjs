import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
const predicates = ['normalizeRegexSourcePlacement', 'getRegexScriptPlacements', 'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase', 'regexScriptNumericBound', 'regexScriptMatchesDepth'].map(extract).join('\n');
const formatting = ['getRegexScriptFindSource', 'getRegexScriptReplacement', 'buildRegexScriptPattern', 'expandRegexReplacement', 'replaceTextWithDisplayBudget', 'removeDisplayTextOccurrences',
    'canonicalizeCommunityCardNewlines', 'canonicalizeStatusPlaceholders', 'unwrapCommunityCardMarkup', 'stripMvuControlBlocks',
    'applyRegexScripts', 'formatMessage'].map(extract).join('\n');
const placements = 'var REGEX_SOURCE_PLACEMENTS = Object.freeze({ MD_DISPLAY: 0, USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 });';
const legacy = ['isGroupChat', 'getGroupMembers', 'getCharacterRegistryKey', 'getMessageSenderName', 'getMessageSpeakerCharacter',
    'getLatestCharacterPreviewImage', 'getCharacterRegexScripts', 'characterHasRegexScripts', 'getEnabledRegexScripts',
    'defaultSillyTavernPreset', 'countSubstantialSnapshotParts', 'presetHasContent', 'makeBuiltinPresetLibrary',
    'makePresetLibraryFromLegacy', 'normalizePresetLibrary', 'ensureSillyTavernPresetLibrary', 'getPresetById', 'getActiveSillyTavernPreset'].map(extract).join('\n');
const applicable = (script, context) => regexScriptHasPlacement(script, context.sourcePlacement) &&
    regexScriptMatchesProcessingPhase(script, context.processingPhase) &&
    (context.isEdit !== true || script.runOnEdit === true) && regexScriptMatchesDepth(script, context.depth);
const applicableSource = 'var applicable = ' + applicable.toString() + ';';
function expected(input, processing) {
    const runtime = { state: structuredClone(input), processing, console: { warn() {} },
        makeId: () => 'generated', t: key => ({ sender_you: '你', sender_assistant: '助手' })[key],
        isPlainObject: value => value && typeof value === 'object' && !Array.isArray(value),
        findPublicCardMetaByCharacter: () => null, resolvePublicCardAssetUrl: value => value };
    vm.createContext(runtime); vm.runInContext(legacy + '\n' + placements + predicates + applicableSource, runtime);
    return JSON.parse(vm.runInContext(`JSON.stringify((function() {
        var conv = state.conversations.chat, msg = conv.messages[0], character = getMessageSpeakerCharacter(msg, conv);
        return { speakerName: getMessageSenderName(msg, conv), characterName: character && character.name,
            avatar: state.settings.showReplyAvatar ? getLatestCharacterPreviewImage(character) : null,
            scripts: getEnabledRegexScripts(character, processing).filter(function(script) {
                return script.disabled !== true && script.enabled !== false && applicable(script, processing);
            }).map(function(script) { return script.id; }) };
    })())`, runtime));
}
const rule = (id, extra = {}) => ({ id, findRegex: 'hello', replaceString: id, placement: [2], ...extra });
function fixture() {
    return { conversations: { chat: { id: 'chat', title: 'Test', character: { name: 'Alpha', avatar: 'local-avatar',
        regexScriptsEnabled: true, regexScriptsPromptEnabled: false, extensions: { regex_scripts: [rule('card')] } },
        messages: [{ id: 'm0', role: 'assistant', content: 'hello' }] } }, conversationOrder: ['chat'],
        characters: { alpha: { name: 'Alpha', avatar: 'registry-avatar' }, gone: { name: 'Gone', previewImage: 'removed-cover' } },
        worldBooks: {}, worldBookOrder: [], activeConvId: 'chat', settings: { userName: 'Reader', showReplyAvatar: true,
            regexScriptsEnabled: true, regexScripts: [rule('global'), rule('disabled', { disabled: true }), rule('off', { enabled: false }),
                rule('user-only', { placement: ['user'] }), rule('prompt', { promptOnly: true }), rule('display', { markdownOnly: true }),
                rule('both', { markdownOnly: true, promptOnly: true, runOnEdit: true }), rule('depth', { minDepth: 2, maxDepth: 4, runOnEdit: true })],
            sillyTavernPresetLibrary: { version: 1, activeId: 'active', items: [
                { id: 'builtin', preset: { regexScriptsEnabled: true, regexScripts: [rule('builtin')] } },
                { id: 'inactive', preset: { regexScriptsEnabled: true, regexScripts: [rule('inactive')] } },
                { id: 'active', preset: { regexScriptsEnabled: true, regexScripts: [rule('preset', { runOnEdit: true })] } }] } } };
}
const cases = [];
function add(name, change = () => {}, processing = {}) {
    const input = fixture(); change(input);
    processing = { sourcePlacement: 2, processingPhase: 'display', depth: 0, ...processing };
    cases.push({ name, input, processing, expected: expected(input, processing) });
}
add('single');
add('registry-cover-before-local-avatar', s => { delete s.characters.alpha.avatar; s.characters.alpha.previewImage = 'registry-cover'; });
add('local-avatar', s => { s.characters = {}; });
add('local-cover', s => { s.characters = {}; delete s.conversations.chat.character.avatar; s.conversations.chat.character.previewImage = 'local-cover'; });
add('no-character', s => { s.conversations.chat.character = null; });
add('avatar-disabled', s => { s.settings.showReplyAvatar = false; });
add('user-label', s => { s.conversations.chat.messages[0].role = 'user'; s.settings.userName = ''; });
function group(s) {
    s.conversations.chat.group = { members: [{ order: 3, character: s.conversations.chat.character },
        { order: 0, muted: true, character: { name: 'Beta', avatar: 'beta-avatar' } }] };
}
add('group-ordered-fallback', group);
add('group-explicit-speaker', s => { group(s); s.conversations.chat.messages[0].speaker = ' aLPHa '; });
add('removed-speaker', s => { group(s); s.conversations.chat.messages[0].speaker = 'GoNE'; });
add('unknown-speaker', s => { group(s); s.conversations.chat.messages[0].speaker = 'Unknown'; });
add('group-empty-name', s => { group(s); s.conversations.chat.group.members[1].character.name = ''; });
add('prompt-gating', s => { s.conversations.chat.character.regexScriptsPromptEnabled = true; }, { processingPhase: 'prompt', depth: 3 });
add('edit-depth-gating', () => {}, { isEdit: true, depth: 3 });
add('user-placement', () => {}, { sourcePlacement: 'user' });
add('strict-global-flag', s => { s.settings.regexScriptsEnabled = 1; });
add('builtin-fallback', s => { s.settings.sillyTavernPresetLibrary.activeId = 'missing'; });
add('unsupported-library', s => { s.settings.sillyTavernPresetLibrary.version = 2; });
add('malformed-inactive-item', s => { s.settings.sillyTavernPresetLibrary.items[1].preset = []; });
add('legacy-preset', s => { s.settings.sillyTavernPreset = s.settings.sillyTavernPresetLibrary.items[2].preset; delete s.settings.sillyTavernPresetLibrary; });
add('null-library-legacy', s => { s.settings.sillyTavernPreset = s.settings.sillyTavernPresetLibrary.items[2].preset; s.settings.sillyTavernPresetLibrary = null; });
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + placements + predicates + applicableSource + formatting + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async cases => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name)); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-display', confirmedEmpty: true,
            createInitialSnapshot: () => ({ conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null, settings: {} }) });
        for (const key of ['state', 'getEnabledRegexScripts', 'replacePlaceholders', 'getMessageRegexDepth',
            'rewriteRegexRemoteHtmlReplacement', 'getMessageTagWidgetHtml']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit display global: ' + key); } });
        }
        async function install(input) {
            app.enqueue(Object.entries(input).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        const compare = [];
        for (const item of cases) {
            await install(item.input);
            const view = await app.acquireConversationView();
            const row = (await view.messagePage({ conversationKey: 'chat' })).items[0];
            const context = await view.displayContext(row, { labels: { you: '你', assistant: '助手' } });
            const avatar = await view.readAvatar(context);
            const regex = await view.readRegex(context, { forPrompt: item.processing.processingPhase === 'prompt', includeScript: header => applicable(header, item.processing) });
            const actual = { speakerName: context.speakerName, characterName: context.character.header.data.name ?? null,
                avatar: avatar.enabled ? avatar.value : null, scripts: regex.scripts.map(s => s.id) };
            check(JSON.stringify(actual) === JSON.stringify(item.expected), item.name + ': ' + JSON.stringify({ actual, expected: item.expected }));
            const formatted = formatMessage('hello', { ...item.processing, regexEnvironment: {
                scripts: regex.scripts, characterName: context.character.header.data.name || '', userName: context.settings.data.userName || '',
                rewriteReplacement: text => text, replacePlaceholders: text => text, renderEmptyMatch: () => ''
            } });
            check(formatted === (item.expected.scripts[0] || 'hello'), item.name + ': record rules did not reach actual formatter');
            compare.push(item.name); await view.release();
        }
        const input = cases[0].input, large = '大字段😀'.repeat(50000);
        input.conversations.chat.character.description = large;
        input.conversations.chat.messages[0].content = large;
        input.characters.alpha.avatar = large;
        input.settings.sillyTavernPresetLibrary.items[1].preset.prompts = [{ content: large }];
        input.settings.regexScripts.find(s => s.id === 'disabled').replaceString = large;
        input.settings.regexScripts.find(s => s.id === 'user-only').findRegex = large;
        input.conversations.chat.character.extensions.rawUnknown = large;
        input.settings.regexScripts[0].unknown = large;
        await install(input);
        const raw = await request(indexedDB.open('record-display'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const largeIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let largeReads = 0, allowLarge = false;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && largeIds.has(key[0])) { largeReads++; if (!allowLarge) throw Error('Unexpected large display payload read'); }
            return get.call(this, key);
        };
        let view;
        try {
            view = await app.acquireConversationView();
            const row = (await view.messagePage({ conversationKey: 'chat', maxBodyBytes: 64 })).items[0];
            const pending = view.displayContext(row);
            await rejects(() => view.release(), 'RECORD_BUSY');
            const context = await pending;
            const options = { includeScript: header => applicable(header, cases[0].processing) };
            const regex = await view.readRegex(context, options);
            const depth = await view.readRegexDepth(row);
            check(formatMessage('hello', { depth: depth.depth, regexEnvironment: {
                scripts: regex.scripts, characterName: context.character.header.data.name, userName: context.settings.data.userName,
                rewriteReplacement: text => text, replacePlaceholders: text => text, renderEmptyMatch: () => ''
            } }) === 'global', 'Pinned display projection/depth did not format through the page function');
            check(JSON.stringify(regex.sources) === JSON.stringify(['global', 'global', 'global', 'preset', 'character']), 'Regex source order changed');
            check(!('unknown' in regex.scripts[0]), 'Unknown rule payload materialized');
            await rejects(() => view.readAvatar(context, { maxBytes: 1024 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.displayContext(row, { maxBytes: 1 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readRegex(context, { ...options, maxBytes: 16 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readRegex(context, { ...options, maxScripts: 1 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readRegex(context), 'TypeError');
            const abort = new AbortController(); abort.abort();
            for (const work of [() => view.displayContext(row, { signal: abort.signal }),
                () => view.readAvatar(context, { signal: abort.signal }), () => view.readRegex(context, { ...options, signal: abort.signal })]) await rejects(work, 'AbortError');
            const cancelled = new AbortController(); let count = 0;
            await rejects(() => view.readRegex(context, { ...options, signal: cancelled.signal, includeScript: header => {
                if (++count === 1) cancelled.abort(); return options.includeScript(header);
            } }), 'AbortError');
            const other = await app.acquireConversationView();
            await rejects(() => other.displayContext(row), 'RECORD_FOREIGN_HANDLE');
            await rejects(() => other.readAvatar(context), 'RECORD_FOREIGN_HANDLE');
            await rejects(() => other.readRegex(context, options), 'RECORD_FOREIGN_HANDLE'); await other.release();
            check(largeReads === 0, 'Bounded display calls read a large field');
            // A caller changing a display projection cannot change the pinned read policy.
            context.settings.data.regexScriptsEnabled = false;
            context.character.header.data.regexScriptsEnabled = false;
            check((await view.readRegex(context, options)).scripts.length === regex.scripts.length, 'Projection mutated private flags');
            app.enqueue([{ op: 'set', path: ['settings', 'showReplyAvatar'], value: false },
                { op: 'set', path: ['settings', 'regexScriptsEnabled'], value: false }], { expectedRevision: app.status().revision });
            await app.flush();
            const fresh = await app.acquireConversationView();
            const freshRow = (await fresh.messagePage({ conversationKey: 'chat', maxBodyBytes: 64 })).items[0];
            const freshContext = await fresh.displayContext(freshRow);
            check(!(await fresh.readAvatar(freshContext)).enabled, 'Disabled avatar was read');
            check(!(await fresh.readRegex(freshContext, options)).sources.includes('global'), 'Fresh settings not applied');
            check(largeReads === 0, 'Avatar-off or fixed metadata call read large fields');
            await fresh.release();
            app.enqueue([{ op: 'set', path: ['characters', 'alpha', 'avatar'], value: 'updated-avatar' }], { expectedRevision: app.status().revision });
            await app.flush();
            allowLarge = true;
            const oldAvatar = await view.readAvatar(context);
            check(oldAvatar.value === large && oldAvatar.scope === 'registered', 'Old view did not keep original avatar');
            check(largeReads > 0, 'Explicit avatar read never reached stored data');
            await view.release();
            await rejects(() => view.readRegex(context, options), 'RECORD_CLOSED');
        } finally { IDBObjectStore.prototype.get = get; }
        raw.close();
        // No stored image requests a host-owned public-card fallback, never a fake URL.
        input.characters = {}; input.conversations.chat.character.avatar = ''; input.settings.showReplyAvatar = true;
        await install(input); view = await app.acquireConversationView();
        const row = (await view.messagePage({ conversationKey: 'chat', maxBodyBytes: 64 })).items[0];
        const avatar = await view.readAvatar(await view.displayContext(row));
        check(avatar.needsPublicFallback && avatar.characterName === 'Alpha', 'Public fallback not explicit');
        await view.release(); check(app.status().activeLeases === 0, 'Display reads leaked a view'); await app.close();
        return { differentialCases: compare.length, unrequestedLargeReads: 0, explicitAvatarChunkReads: largeReads };
    }, cases);
    assert.equal(result.differentialCases, cases.length);
    console.log('Record display reader: legacy speaker/avatar/regex parity, bounded reads, cancellation and pinned revisions passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

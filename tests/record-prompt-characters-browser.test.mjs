import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(html.slice(start));
    assert.ok(end, name); return html.slice(start, start + end.index + end[0].length);
}
const functions = ['isGroupChat', 'getGroupMembers', 'findAvailableGroupSpeaker', 'getActiveGroupSpeaker', 'getCurrentSpeakerCharacter',
    'getCharacterCardText', 'joinGroupCharacterCardFields', 'getEffectiveSystemPrompt', 'getEffectiveSystemPromptForConversation',
    'getEffectivePostHistoryInstructionsForConversation', 'buildSystemPrompt', 'buildGroupSystemPrompt', 'buildPostHistoryInstructionsMessage', 'getRecordCharacterPromptText', 'validateRecordCharacterPromptOptions', 'prepareRecordCharacterPrompt', 'buildRecordCharacterPrompt'].map(extract).join('\n');
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '\n' + functions + '</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 1800) + '\n' + String(JSON.stringify(b)).slice(0, 1800));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        let app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-characters', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(conv, settings) { app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: conv }, { op: 'set', path: ['settings'], value: settings }], { expectedRevision: app.status().revision }); await app.flush(); }
        const card = name => ({ name, system_prompt: ' Card system {{char}} ', post_history_instructions: ' Card post {{char}} ',
            personality: 'personality {{char}}', scenario: 'scenario {{user}}', description: 'description😀', mes_example: '{{char}}: example', creator_notes: 'notes' });
        const fixture = () => ({ id: 'chat', character: card('Primary'), group: { name: 'Group name', scenarioOverride: 'group scenario {{char}}', activeSpeakerName: 'Beta', members: [
            { order: 2, character: card('Alpha') }, { order: 0, character: card('Beta') }, { order: 1, muted: true, character: card('Quiet') }] },
            messages: [{ id: 'a', role: 'assistant', speaker: 'Alpha', content: 'answer' }, { id: 's', role: 'assistant', stage: 'second', speaker: 'Beta', content: 'second' }] });
        const settings = lang => ({ lang, userName: 'Reader', userDescription: 'persona {{char}} {{user}}', systemPrompt: '', postHistoryInstructions: '' });
        const positions = { 0: [{ content: 'before' }], 1: [{ content: 'after' }] };
        let calls = [];
        function replace(text, charName, userName, owner) {
            const ownerName = owner?.character?.name ?? (owner?.characterIndex === undefined ? undefined : owner.context.characters[owner.characterIndex].data.name);
            calls.push({ text, charName, userName, ownerName });
            return String(text).replaceAll('{{char}}', String(charName)).replaceAll('{{user}}', String(userName));
        }
        function inject(parts, wi, charName, userName) {
            calls.push({ injection: true, charName, userName });
            return ['before:' + wi[0][0].content, ...parts, 'after:' + wi[1][0].content];
        }
        window.replacePlaceholders = replace; window.injectWorldInfoIntoSystem = inject;
        function oracle(conv, config, wi = positions) {
            window.state = { settings: config }; calls = [];
            const systemPrompt = buildGroupSystemPrompt(conv, wi), postHistoryMessage = buildPostHistoryInstructionsMessage(conv);
            const current = getCurrentSpeakerCharacter(conv), charName = current ? current.name : conv.character ? conv.character.name : 'Assistant';
            const result = { systemPrompt, postHistoryMessage, calls: [...calls], charName, current: current?.name ?? null };
            window.state = new Proxy({}, { get() { throw Error('Legacy state read'); } });
            return result;
        }
        const scenarios = [
            ['single', conv => { delete conv.group; }], ['no-card', conv => { delete conv.group; conv.character = null; }],
            ['one-member-is-single', conv => { conv.group.members.length = 1; }], ['group-active', () => {}],
            ['temporary-object', conv => { conv._nextGroupSpeaker = { name: ' ALpHa ', avatar: 'unused' }; }],
            ['temporary-string', conv => { conv._nextGroupSpeaker = 'alpha'; }],
            ['history-fallback', conv => { conv.group.activeSpeakerName = ''; }],
            ['unavailable-stored-skips-history', conv => { conv.group.activeSpeakerName = 'Missing'; }],
            ['muted-stored', conv => { conv.group.activeSpeakerName = 'Quiet'; }],
            ['all-muted', conv => { conv.group.members.forEach(m => m.muted = true); }],
            ['all-muted-no-primary', conv => { conv.group.members.forEach(m => m.muted = true); conv.character = null; }],
            ['settings-overrides', (conv, config) => { config.systemPrompt = ' override {{char}} '; config.postHistoryInstructions = ' post override {{char}} '; }],
            ['missing-labels-and-fields', conv => { delete conv.group.name; conv.group.members[0].character = { name: '' }; conv.group.members[1].character = {}; }]
        ];
        let cases = 0;
        for (const lang of ['en', 'zh-TW', 'zh-CN']) for (const [name, configure] of scenarios) {
            const conv = fixture(), config = settings(lang); configure(conv, config); const expected = oracle(conv, config);
            await install(conv, config); const view = await app.acquireConversationView(); calls = [];
            const actual = await prepareRecordCharacterPrompt(view, 'chat', { worldInfoByPos: positions, replacePlaceholders: replace, injectWorldInfo: inject });
            equal(actual.systemPrompt, expected.systemPrompt, 'System mismatch ' + name + '/' + lang);
            equal(actual.postHistoryMessage, expected.postHistoryMessage, 'Post-history mismatch ' + name);
            equal(calls, expected.calls, 'Replacement/injection sequence changed ' + name);
            equal(actual.context.charName, expected.charName, 'Speaker fallback mismatch ' + name);
            equal(actual.context.currentCharacter?.data.name ?? null, expected.current, 'Current speaker mismatch ' + name);
            if (isGroupChat(conv)) check(actual.context.characters.length === 3, 'Muted character was omitted');
            check(actual.outputBytes === new TextEncoder().encode(actual.systemPrompt + (actual.postHistoryMessage?.content || '')).length, 'Output bytes mismatch');
            await view.release(); cases++;
        }
        // The fallback speaker scan crosses a page and ignores system/second rows.
        const paged = fixture(); paged.group.activeSpeakerName = ''; paged.messages = Array.from({ length: 205 }, (_, i) => ({ id: 'm-' + i, role: 'system', speaker: 'Beta', content: 'hidden' }));
        paged.messages[0] = { id: 'first', role: 'assistant', speaker: { name: 'Alpha' }, content: 'answer' };
        await install(paged, settings('en')); let view = await app.acquireConversationView();
        check((await view.readPromptCharacters('chat')).currentCharacter.data.name === 'Alpha', 'Paged speaker search failed');
        const revision = app.status().revision.revision;
        for (const opts of [{ maxScan: 1 }, { maxBytes: 1 }]) await rejects(() => view.readPromptCharacters('chat', opts), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: replace, maxOutputBytes: 8 }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: () => 'x'.repeat(1000), maxOutputBytes: 100 }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: replace, worldInfoByPos: positions }), 'TypeError');
        await rejects(() => prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: async () => 'text' }), 'TypeError');
        const abort = new AbortController(); abort.abort(); await rejects(() => view.readPromptCharacters('chat', { signal: abort.signal }), 'AbortError');
        const during = new AbortController(), pending = view.readPromptCharacters('chat', { signal: during.signal });
        await rejects(() => view.release(), 'RECORD_BUSY'); during.abort(); await rejects(() => pending, 'AbortError');
        check(app.status().revision.revision === revision && !app.status().pendingBatches, 'Prompt read changed storage');
        const mutated = fixture(); mutated.group.activeSpeakerName = 'Beta'; mutated.group.members[1].character.description = 'new description';
        await install(mutated, settings('zh-TW'));
        check((await view.readPromptCharacters('chat')).currentCharacter.data.name === 'Alpha', 'Pinned selection moved'); await view.release();
        view = await app.acquireConversationView(); check((await view.readPromptCharacters('chat')).currentCharacter.data.description === 'new description', 'Fresh selection stale'); await view.release();
        const huge = 'unused😀'.repeat(50000), large = fixture(), overridden = settings('en');
        overridden.systemPrompt = 'override'; overridden.postHistoryInstructions = 'override post'; overridden.twoStagePostHistoryInstructions = huge;
        overridden.sillyTavernPresetLibrary = { huge }; overridden.apiKey = huge;
        large.character = { name: 'Primary', description: huge };
        large._nextGroupSpeaker = { name: 'Alpha', avatar: huge, description: huge };
        large.messages[0].content = huge; large.messages[0].responseVersions = [{ content: huge }];
        for (const member of large.group.members) Object.assign(member.character, { system_prompt: huge, post_history_instructions: huge,
            avatar: huge, previewImage: huge, character_book: { text: huge }, extensions: { regex_scripts: [{ text: huge }] } });
        await install(large, overridden);
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const db = await request(indexedDB.open('record-prompt-characters'));
        const payloads = await request(db.transaction('payloads').objectStore('payloads').getAll()), keys = await request(db.transaction('payloads').objectStore('payloads').getAllKeys());
        const blocked = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let unusedReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && blocked.has(key[0])) { unusedReads++; throw Error('Unused large prompt field read'); } return get.call(this, key); };
        try {
            const expected = oracle(large, overridden); view = await app.acquireConversationView();
            const actual = await prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: replace, injectWorldInfo: inject, worldInfoByPos: positions });
            equal(actual.systemPrompt, expected.systemPrompt, 'Overridden large fields changed system'); equal(actual.postHistoryMessage, expected.postHistoryMessage, 'Large post mismatch');
            check(!Object.hasOwn(actual.context.characters[0].data, 'system_prompt'), 'Overridden card field was loaded');
            await view.release();
        } finally { IDBObjectStore.prototype.get = get; db.close(); }
        check(!unusedReads && app.status().activeLeases === 0, 'Large read or lease leak'); await app.close();
        app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-characters' }); view = await app.acquireConversationView();
        check((await view.readPromptCharacters('chat')).currentCharacter.data.name === 'Alpha', 'Reopen speaker mismatch'); await view.release(); await app.close();
        return { differentialCases: cases, languages: 3, mutedProfilesIncluded: true, speakerPageBoundary: true, callbackOrder: true, budgetsAndCancellation: true,
            pinnedSnapshot: true, unusedLargeReads: unusedReads, reopened: true, leases: 0 };
    });
    console.log('record prompt characters:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

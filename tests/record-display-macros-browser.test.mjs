import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { displayMacroFunctions } from './helpers/display-macro-functions.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
const templates = [
    '{{char}}|{{user}}|{{persona}}|{{original}}|{{charPrompt}}|{{charJailbreak}}|{{charInstruction}}',
    '{{authorsNote}}|{{defaultAuthorsNote}}|{{charAuthorsNote}}|{{charDepthPrompt}}',
    '{{getvar::score}}|{{getvar::stat_data.score}}|{{getvar::missing}}|{{getvar::object}}',
    '{{setvar::score::999}}{{addvar::score::2}}{{incvar::score}}|{{decvar::score}}|{{getvar::score}}',
    '{{lastUserMessage}}|{{lastCharMessage}}|{{lastMessage}}|{{lastMessageId}}',
    '{{pick::red::blue::green}}|{{pick::red::blue::green}}|{{random::red::blue::green}}',
    '{{// ignored}}a{{newline::2}}b{{noop}}{{trim}}|{{unknown::value}}|{{{{getvar::macroName}}}}',
    '<%= getvar("stat_data.score") %>|{{format_message_variable::stat_data}}',
    '<% if (getvar("stat_data.score") >= 7) { %>high<% } else { %>low<% } %>',
    '<%- await getwi(null, "Example") %>',
    '{{getvar::nested.name}}|<%= getvar("stat_data.title", { defaults: "fallback" }) %>'
];
function fixture() {
    const mvuData = { stat_data: { score: 7, title: 'MVU title' }, display_data: { score: 6 }, schema: {}, initialized_lorebooks: {} };
    return { settings: { userName: 'Reader', userDescription: 'Persona', systemPrompt: '', postHistoryInstructions: '', authorsNote: { text: 'Default note' } },
        conversations: { chat: { id: 'chat', title: 'Chat', character: { name: 'Alpha', system_prompt: '  Card prompt  ',
            post_history_instructions: ' Card jailbreak ', authorsNote: 'Card note', depth_prompt: { prompt: ' Depth prompt ' } },
            authorsNote: { text: 'Chat note' }, stLocalVars: { score: 3, 'stat_data.score': 99, object: { x: 2 }, macroName: 'persona' },
            messages: [{ id: 'm0', role: 'user', content: 'Actual last user' }, { id: 'm1', role: 'assistant', speaker: 'Alpha', content: 'Actual last reply' }],
            mvu: { version: 1, initial: mvuData, current: mvuData } } },
        activeConvId: 'chat', conversationOrder: ['chat'], characters: {}, worldBooks: {}, worldBookOrder: [] };
}
const cases = [];
function add(name, change = () => {}, seed = '') {
    const input = fixture(); change(input);
    const runtime = { state: structuredClone(input), structuredClone, console, activePromptAssemblySeed: seed,
        getActiveConv: () => runtime.state.conversations.chat, lookupWorldInfoEntryContent: (_, name) => name === 'Example' ? 'World info' : '',
        Math: Object.assign(Object.create(Math), { random: () => 0.75 }) };
    vm.createContext(runtime); vm.runInContext(displayMacroFunctions({ legacy: true }), runtime);
    const expected = templates.map(text => runtime.replacePlaceholders(text, 'Message speaker', 'Reader'));
    cases.push({ name, input, seed, expected });
}
add('single');
add('seeded-random', () => {}, 'request-seed');
add('settings-overrides', s => { s.settings.systemPrompt = ' Global prompt '; s.settings.postHistoryInstructions = ' Global jailbreak '; });
add('note-fallback', s => { delete s.conversations.chat.authorsNote; s.settings.authorsNote = { note_prompt: 'Legacy note' }; });
add('disabled-notes', s => { s.settings.authorsNote.enabled = false; s.conversations.chat.authorsNote.enabled = false; });
add('array-note', s => { s.conversations.chat.authorsNote = []; });
add('extension-depth', s => { s.conversations.chat.character.depth_prompt = { prompt: '  ' }; s.conversations.chat.character.extensions = { depth_prompt: { content: ' Extension depth ' } }; });
add('no-character-no-mvu', s => { s.conversations.chat.character = null; delete s.conversations.chat.mvu; delete s.conversations.chat.stLocalVars; });
add('null-mvu', s => { s.conversations.chat.mvu = null; });
function group(s) {
    s.conversations.chat.group = { activeSpeakerName: 'Beta', members: [
        { order: 2, character: s.conversations.chat.character },
        { order: 0, character: { name: 'Beta', system_prompt: 'Beta prompt', post_history_instructions: 'Beta jailbreak' } }
    ] }; s.conversations.chat.character = null;
}
add('group-current-differs-from-message', group);
add('group-transient-speaker', s => { group(s); s.conversations.chat._nextGroupSpeaker = { name: ' aLPHa ' }; });
add('group-history-fallback', s => { group(s); s.conversations.chat.group.activeSpeakerName = ''; });
add('group-muted-skip', s => { group(s); s.conversations.chat.group.activeSpeakerName = ''; s.conversations.chat.group.members[0].muted = true; });
add('group-second-stage-skip', s => { group(s); s.conversations.chat.group.activeSpeakerName = ''; s.conversations.chat.messages[1].stage = 'second'; });
add('group-all-muted-character-fallback', s => { group(s); s.conversations.chat.group.members.forEach(m => m.muted = true); s.conversations.chat.character = { system_prompt: 'Fallback owner' }; });
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + displayMacroFunctions({ regex: true }).replace(/<\/script/gi, '<\\/script') + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async ({ cases, templates }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message === code, 'Expected ' + code + ', got ' + (error?.code || error?.message)); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const seed = () => ({ settings: {}, conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null });
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-display-macros', confirmedEmpty: true, createInitialSnapshot: seed,
            // Cancellation is triggered from IndexedDB requests, which cached reads skip.
            readCache: { lookupEntries: 0, chunkBytes: 0 } });
        async function install(value) { app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); }
        for (const key of ['state', 'getActiveConv', 'getMvuDataForMessage', 'getEffectiveAuthorsNote', 'ensureAuthorsNoteSettings',
            'resolveSillyTavernCharacterPromptText', 'getCharacterDepthPrompt', 'lookupWorldInfoEntryContent', 'activePromptAssemblySeed']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit macro dependency: ' + key); } });
        }
        Math.random = () => 0.75;
        function environment(sources, seed = '', lookup = name => name === 'Example' ? 'World info' : '') {
            return createExplicitDisplayMacroEnv(sources, { charName: 'Message speaker', userName: 'Reader', promptSeed: seed, lookupWorldInfo: lookup });
        }
        const render = (text, env) => replacePlaceholders(text, 'Message speaker', 'Reader', { displayEnvironment: env });
        for (const item of cases) {
            await install(item.input);
            const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat', limit: 1 })).items[0];
            const sources = await view.readMacroContext(row);
            const actual = templates.map(text => render(text, environment(sources, item.seed)));
            check(JSON.stringify(actual) === JSON.stringify(item.expected), item.name + ': ' + JSON.stringify({ actual, expected: item.expected }));
            check(sources.localVars.score !== 999, 'Display changed stored variable projection');
            await view.release();
        }
        const input = cases[10].input, large = 'unchanged😀'.repeat(30000);
        input.settings.systemPrompt = 'Settings prompt'; input.settings.postHistoryInstructions = 'Settings jailbreak';
        input.conversations.chat.group.members[0].character.system_prompt = large;
        input.conversations.chat.group.members[0].character.post_history_instructions = large;
        input.conversations.chat.group.members[0].character.description = large;
        input.conversations.chat.group.members[0].character.avatar = large;
        input.conversations.chat.messages[1].content = large;
        input.conversations.chat.messages[1].attachments = [{ dataUrl: large }];
        input.conversations.chat.mvu.initial = { stat_data: { unused: large } };
        input.conversations.chat.mvu.checkpoints = [{ unused: large }];
        await install(input);
        const raw = await request(indexedDB.open('record-display-macros'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const largeIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && largeIds.has(key[0])) { largeReads++; throw Error('Macro display read an unrelated large field'); }
            return get.call(this, key);
        };
        let view;
        try {
            view = await app.acquireConversationView();
            const row = (await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 64 })).items[0];
            const pending = view.readMacroContext(row); await rejects(() => view.release(), 'RECORD_BUSY');
            const sources = await pending;
            check(sources.charPrompt === 'Settings prompt' && sources.charJailbreak === 'Settings jailbreak', 'Overrides read old card fields');
            check(render('{{getvar::score}}|{{getvar::stat_data.score}}|<%= getvar("stat_data.score") %>', environment(sources)) === '3|99|7', 'Local/MVU precedence changed');
            const replacer = createExplicitDisplayPlaceholderReplacer(sources, { lookupWorldInfo: name => name === 'Example' ? 'World info' : '' });
            sources.localVars.score = 555;
            check(replacer('{{getvar::score}}', 'A', 'U') === '3', 'Prepared adapter retained mutable caller variables');
            sources.localVars.score = 3;
            const pick = '{{pick::red::green::blue}}';
            check(replacer(pick, 'A', 'U') === replacer(pick, 'A', 'U'), 'Pick state leaked across regex replacements');
            check(formatMessage('hello', { depth: 0, regexEnvironment: {
                scripts: [{ placement: [2], findRegex: 'hello', replaceString: '{{char}}|{{user}}|{{getvar::score}}|<%= getvar("stat_data.score") %>' }],
                characterName: 'A', userName: 'U', replacePlaceholders: replacer, rewriteReplacement: text => text, renderEmptyMatch: () => ''
            } }) === 'A|U|3|7', 'Actual regex formatter did not execute the prepared ST/MVU adapter');
            await rejects(() => view.readMacroContext(row, { maxBytes: 16 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readMacroContext(row, { maxScan: 1 }), 'RECORD_READ_BUDGET');
            const cancel = new AbortController(); cancel.abort();
            await rejects(() => view.readMacroContext(row, { signal: cancel.signal }), 'AbortError');
            const midCancel = new AbortController();
            const cachedRead = view.readMacroContext(row, { signal: midCancel.signal });
            queueMicrotask(() => midCancel.abort());
            await rejects(() => cachedRead, 'AbortError');
            // A warm projection need not hit IndexedDB. Keep a separate cold
            // view to verify cancellation during actual storage IO as well.
            const cold = await app.acquireConversationView(), coldRow = (await cold.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 64 })).items[0];
            const coldCancel = new AbortController();
            IDBObjectStore.prototype.get = function(key) { const result = get.call(this, key); if (this.name === 'entries') coldCancel.abort(); return result; };
            await rejects(() => cold.readMacroContext(coldRow, { signal: coldCancel.signal }), 'AbortError');
            IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && largeIds.has(key[0])) { largeReads++; throw Error('Unexpected large field'); } return get.call(this, key); };
            await cold.release();
            const other = await app.acquireConversationView(); await rejects(() => other.readMacroContext(row), 'RECORD_FOREIGN_HANDLE'); await other.release();
            await rejects(() => render('x', null), 'TypeError');
            await rejects(() => createExplicitDisplayMacroEnv(sources, { charName: 'X' }), 'TypeError');
            await rejects(() => replacePlaceholders('{{setvar::x::1}}', 'X', 'U', { displayEnvironment: environment(sources), allowStVarMutations: true }), 'TypeError');
            await rejects(() => render('<%- await getwi(null, "Example") %>', environment(sources, '', () => Promise.resolve('late'))), 'TypeError');
            await rejects(() => render('<%- await getwi(null, "Example") %>', environment(sources, '', () => { throw Error('Lookup failed'); })), 'Lookup failed');
            app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'stLocalVars', 'score'], value: 8 },
                { op: 'set', path: ['settings', 'systemPrompt'], value: 'New prompt' },
                { op: 'set', path: ['conversations', 'chat', 'mvu', 'current', 'stat_data', 'score'], value: 9 }], { expectedRevision: app.status().revision });
            await app.flush();
            check((await view.readMacroContext(row)).charPrompt === 'Settings prompt', 'Old view changed after save');
            const fresh = await app.acquireConversationView(), freshRow = (await fresh.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 64 })).items[0];
            const updated = await fresh.readMacroContext(freshRow);
            check(updated.charPrompt === 'New prompt' && render('{{getvar::score}}|<%= getvar("stat_data.score") %>', environment(updated)) === '8|9', 'New view missed persisted macro data');
            await fresh.release(); check(largeReads === 0, 'Large payload was read');
        } finally { IDBObjectStore.prototype.get = get; }
        await view.release(); raw.close();
        // Unprepared MVU must not trigger old initializer/history scans while displaying.
        input.conversations.chat.mvu = { version: 0, current: {} }; await install(input);
        view = await app.acquireConversationView();
        const row = (await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 64 })).items[0];
        await rejects(() => view.readMacroContext(row), 'RECORD_NORMALIZATION_REQUIRED'); await view.release();
        check(app.status().activeLeases === 0, 'Macro view leaked lease'); await app.close();
        return { cases: cases.length, templates: templates.length, largeReads };
    }, { cases, templates });
    assert.equal(result.cases, cases.length); assert.equal(result.largeReads, 0);
    console.log('Record display macros: pinned sources, legacy ST/MVU parity, global-access guards, budgets and cancellation passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

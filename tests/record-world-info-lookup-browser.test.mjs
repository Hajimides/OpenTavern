import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { displayMacroFunctions } from './helpers/display-macro-functions.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) { const a = html.indexOf('function ' + name + '('); assert.ok(a >= 0, name); return html.slice(a, html.indexOf('\nfunction ', a + 1)); }
const legacy = ['collectMvuWorldBookEntries', 'lookupWorldInfoEntryContent', 'getConversationCharacters', 'passesConversationCharacterFilter',
    'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds',
    'getEffectiveWorldBookIds', 'getGroupMembers', 'isGroupChat', 'isPlainObject'].map(extract).join('\n');
function fixture() {
    const alpha = { name: 'Alpha', tags: ['hero'], character_book: { entries: [{ comment: 'Target', content: 'Alpha embedded' }] },
        rawCard: { data: { character_book: { entries: [{ comment: 'Target', content: 'Alpha raw' }] } } } };
    return { settings: { globalWorldBookIds: ['global', 'shared', 'missing', 'unsafe_id'] }, characters: {}, activeConvId: 'chat', conversationOrder: ['chat'], worldBookOrder: [],
        conversations: { chat: { id: 'chat', title: 'Chat', worldBookIds: ['local', 'shared', 'local', 'missing', 'unsafe_id'], character: alpha,
            messages: [{ id: 'm0', role: 'assistant', content: 'hello' }], worldInfo: { entries: [{ comment: 'Target', content: 'Conversation' }] } } },
        worldBooks: {
            local: { entries: [{ comment: 'Target nearby', content: 'first partial' }, { comment: 'Target', content: 'Local' },
                { comment: 'duplicate', keys: ['original-key'], content: 'same' },
                { comment: 'Unicode😀\ud800', content: 'line\n"quote"\\tab\t😀\ud800' }] },
            shared: { entries: [{ comment: 'Shared', content: 'Local bypass', characterFilter: { names: ['Other'] } },
                { comment: 'duplicate', keys: ['second-key'], content: 'same' }] },
            global: { entries: [{ comment: 'Global hero', content: 'Hero', characterFilter: { tags: ['HERO'] } },
                { comment: 'Global beta', content: 'Beta', characterFilter: { names: ['bETA'] } },
                { comment: 'Global exclude', content: 'Excluded', characterFilter: { names: ['Alpha'], isExclude: true } },
                { comment: 'Target', content: 'Global' }] },
            unsafe_id: { entries: [{ comment: 'Unsafe', content: 'Must not bind' }] }
        } };
}
const queries = ['Target', 'Target nearby', 'Shared', 'Global hero', 'Global beta', 'Global exclude', 'original-key', 'second-key',
    'Unicode😀\ud800', 'Ordered', 'keys\njoined', 'entry-135926', 'Array', 'Object', 'Zero', 'True', 'Missing', 'Unsafe', ''];
const cases = [];
function add(name, change = () => {}) {
    const input = fixture(); change(input);
    const runtime = { state: input }; vm.createContext(runtime); vm.runInContext(legacy, runtime);
    const expected = queries.map(query => runtime.lookupWorldInfoEntryContent(input.conversations.chat, query));
    cases.push({ name, input, expected });
}
add('all-source-order');
add('no-raw-data-fallback', s => { s.conversations.chat.character.rawCard = { character_book: { entries: [{ comment: 'Target', content: 'Outer ignored' }] }, data: {} }; });
add('outer-raw-book', s => { s.conversations.chat.character.rawCard = { character_book: { entries: [{ comment: 'Target', content: 'Outer used' }] }, data: [] }; });
add('local-and-global-only', s => { delete s.conversations.chat.worldInfo; s.conversations.chat.character.character_book = {}; s.conversations.chat.character.rawCard = {}; });
add('no-character', s => { s.conversations.chat.character = null; delete s.conversations.chat.worldInfo; });
function group(s) {
    s.conversations.chat.group = { members: [{ order: 2, character: s.conversations.chat.character },
        { order: 0, muted: true, character: { name: 'Beta', tags: ['guest'], character_book: { entries: [{ comment: 'Target', content: 'Beta embedded' }] } } }] };
    s.conversations.chat.character = null;
}
add('muted-group-members-still-filter', group);
add('group-sorted-embedded-order', s => { group(s); s.conversations.chat.group.members[0].order = -1; });
add('exclusion-against-entire-group', s => { group(s); s.worldBooks.global.entries[2].characterFilter.names = ['Beta']; });
add('local-filter-bypass', s => { s.worldBooks.local.entries[1].characterFilter = { names: ['Nobody'] }; });
add('dictionary-property-order', s => { s.worldBooks.local.entries = { '10': { title: 'Ordered', content: 'ten' }, '2': { name: 'Ordered', content: 'two' } }; });
add('key-text-and-label-aliases', s => { s.worldBooks.local.entries = [{ keys: ['keys', 'joined'], content: 'Joined keys' }, { key: ['Target'], content: 'Key alias' }]; });
add('nonstring-content-compatibility', s => { s.worldBooks.local.entries = [
    { comment: 'Array', content: ['a', null, ['b', 'c']] }, { comment: 'Object', content: { x: 1 } },
    { comment: 'Zero', content: 0 }, { comment: 'True', content: true }, null, 'primitive', [] ]; });
add('fingerprint-collision', s => { s.worldBooks.local.entries = [
    { comment: 'entry-64735', content: 'body-ujwenj' }, { comment: 'entry-135926', content: 'body--7z76y2' } ]; });
add('disabled-entries-retain-legacy-lookup', s => { s.conversations.chat.character.rawCard.data.character_book.entries[0].disable = true; });
add('first-partial', s => { s.conversations.chat.worldBookIds = ['local']; s.settings.globalWorldBookIds = []; s.conversations.chat.character = null; delete s.conversations.chat.worldInfo;
    s.worldBooks.local.entries = [{ comment: 'Target one', content: 'First' }, { comment: 'Target two', content: 'Second' }]; });
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + displayMacroFunctions({ regex: true }).replace(/<\/script/gi, '<\\/script') + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async ({ cases, queries }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(fn, code) { let error; try { await fn(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.message)); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-world-info', confirmedEmpty: true,
            createInitialSnapshot: () => ({ settings: {}, conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null }) });
        const install = async input => { app.enqueue(Object.entries(input).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); };
        Object.defineProperty(window, 'state', { get() { throw Error('Implicit global state'); } });
        Object.defineProperty(window, 'lookupWorldInfoEntryContent', { get() { throw Error('Implicit legacy world info'); } });
        for (const item of cases) {
            await install(item.input);
            const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat' })).items[0];
            const prepared = await view.prepareWorldInfoLookup(row, { names: queries });
            const actual = queries.map(name => prepared.lookup(name));
            check(JSON.stringify(actual) === JSON.stringify(item.expected), item.name + ': ' + JSON.stringify({ actual, expected: item.expected }));
            await rejects(() => prepared.lookup('unprepared-name'), 'RECORD_LOOKUP_NOT_PREPARED');
            check(prepared.lookup(' Target ') === prepared.lookup('Target'), 'Lookup trimming changed');
            const sources = await view.readMacroContext(row);
            const replacer = createExplicitDisplayPlaceholderReplacer(sources, { lookupWorldInfo: prepared.lookup });
            const rendered = formatMessage('hello', { depth: 0, regexEnvironment: {
                scripts: [{ placement: [2], findRegex: 'hello', replaceString: '<%- await getwi(null, "Target") %>' }],
                characterName: 'Character', userName: 'Reader', rewriteReplacement: text => text, renderEmptyMatch: () => '', replacePlaceholders: replacer
            } });
            check(rendered === item.expected[0], item.name + ': actual regex/macro pipeline did not use record lookup');
            await view.release(); check(prepared.lookup('Target') === item.expected[0], 'Prepared lookup retained a live storage dependency');
        }
        const input = cases[4].input, large = 'World body😀\ud800\n'.repeat(30000), unrelated = 'Never load messages or card descriptions'.repeat(17000);
        input.settings.globalWorldBookIds = []; input.conversations.chat.worldBookIds = ['local'];
        input.worldBooks.local.entries = [{ comment: 'Big', content: large }, { comment: 'Target', keys: ['Alias'], content: 'small result' }];
        input.conversations.chat.messages[0].content = unrelated;
        input.conversations.chat.messages[0].attachments = [{ dataUrl: unrelated }];
        input.conversations.chat.character = { name: 'Alpha', description: unrelated, rawCard: { data: { description: unrelated } } };
        await install(input);
        const raw = await request(indexedDB.open('record-world-info'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const worldSize = new TextEncoder().encode(JSON.stringify(large)).byteLength;
        const worldIds = new Set(keys.filter((_, i) => payloads[i].bytes === worldSize));
        const otherLarge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536 && !worldIds.has(keys[i])));
        const get = IDBObjectStore.prototype.get, parse = JSON.parse;
        let streamedWorldChunks = 0, unrelatedChunks = 0, cancelDuringHash;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && worldIds.has(key[0])) { streamedWorldChunks++; cancelDuringHash?.abort(); }
            if (this.name === 'chunks' && otherLarge.has(key[0])) { unrelatedChunks++; throw Error('Lookup loaded unrelated large field'); }
            return get.call(this, key);
        };
        JSON.parse = function(value, ...args) { if (typeof value === 'string' && value.length > 65536) throw Error('Large world body was materialized'); return parse.call(this, value, ...args); };
        let view;
        try {
            view = await app.acquireConversationView(); const row = (await view.messagePage({ conversationKey: 'chat', maxBodyBytes: 64 })).items[0];
            const pending = view.prepareWorldInfoLookup(row, { names: ['Target', 'Alias'], maxContentBytes: 16 });
            await rejects(() => view.release(), 'RECORD_BUSY');
            const prepared = await pending;
            check(prepared.lookup('Target') === 'small result' && prepared.lookup('Alias') === 'small result' && prepared.contentBytes <= 16, 'Shared selected content charged/read twice');
            check(streamedWorldChunks > 0 && prepared.fingerprintBytes >= worldSize, 'Did not stream nonmatching body for fingerprints');
            const before = streamedWorldChunks;
            await rejects(() => view.prepareWorldInfoLookup(row, { names: ['Target'], maxFingerprintBytes: 64 }), 'RECORD_READ_BUDGET');
            check(streamedWorldChunks === before, 'Fingerprint budget checked after loading oversized scalar');
            await rejects(() => view.prepareWorldInfoLookup(row, { names: ['Big'], maxContentBytes: 64 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.prepareWorldInfoLookup(row, { names: ['Target'], maxScan: 1 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.prepareWorldInfoLookup(row, { names: ['Target'], maxMetadataBytes: 1 }), 'RECORD_READ_BUDGET');
            const abort = new AbortController(); abort.abort();
            await rejects(() => view.prepareWorldInfoLookup(row, { names: ['Target'], signal: abort.signal }), 'AbortError');
            cancelDuringHash = new AbortController();
            await rejects(() => view.prepareWorldInfoLookup(row, { names: ['Target'], signal: cancelDuringHash.signal }), 'AbortError'); cancelDuringHash = null;
            const empty = await view.prepareWorldInfoLookup(row, { names: [' ', ''] }); check(empty.scanned === 0 && empty.lookup('') === '', 'Empty request scanned books');
            const other = await app.acquireConversationView(); await rejects(() => other.prepareWorldInfoLookup(row, { names: ['Target'] }), 'RECORD_FOREIGN_HANDLE'); await other.release();
            app.enqueue([{ op: 'set', path: ['worldBooks', 'local', 'entries', 1, 'content'], value: 'new result' }], { expectedRevision: app.status().revision }); await app.flush();
            check((await view.prepareWorldInfoLookup(row, { names: ['Target'] })).lookup('Target') === 'small result', 'Pinned query moved to a new head');
            const fresh = await app.acquireConversationView(), freshRow = (await fresh.messagePage({ conversationKey: 'chat', maxBodyBytes: 64 })).items[0];
            check((await fresh.prepareWorldInfoLookup(freshRow, { names: ['Target'] })).lookup('Target') === 'new result', 'New view missed changed book'); await fresh.release();
        } finally { JSON.parse = parse; IDBObjectStore.prototype.get = get; }
        await view.release(); raw.close(); check(app.status().activeLeases === 0, 'Lookup leaked a read lease'); await app.close();
        return { cases: cases.length, queries: queries.length, streamedWorldChunks, unrelatedChunks };
    }, { cases, queries });
    assert.equal(result.unrelatedChunks, 0);
    console.log('Record world info: legacy sources/filters/fingerprints/matches, streaming budgets, actual macro pipeline and pinned revisions passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

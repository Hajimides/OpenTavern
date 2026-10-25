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
    const end = /\n(?:async )?function /.exec(html.slice(start + 10));
    return html.slice(start, start + 10 + end.index);
}
const functions = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines',
    'getMvuRuntimeState', 'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'getMvuDataForMessage', 'ensureMvuConversation',
    'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendRpcVariableData', 'getMessageDomId', 'readRecordFrontendRpcVariables', 'getFrontendRpcMessages', 'handleFrontendRpc', 'handleRecordFrontendReadRpc',
    'formatRecordFrontendMessage', 'includeRecordFrontendFormatScript', 'substituteRecordFrontendMacros', 'getFrontendRpcCapabilities', 'hasFrontendCapability', 'assertFrontendRpcCapability'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents('));
const capabilities = html.slice(html.indexOf('var frontendRpcCapabilityMap ='), html.indexOf('var frontendBaseCapabilityNames ='));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\n' + capabilities + '\nvar MVU_CHECKPOINT_INTERVAL = 100;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message?.includes(code), 'Expected ' + code + ', got ' + error?.message); }
        window.backupAccessCoordinator = { write: callback => callback() };
        document.body.className = 'dark'; document.documentElement.lang = 'en';
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-read-rpc', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        function conversation() { return { id: 'stored-chat-id', character: { name: 'Current card', avatar: 'avatar.png', description: 'Description' },
            mvu: { version: 1, initial: { stat_data: { score: 1 }, display_data: {}, schema: {}, initialized_lorebooks: {} }, current: { stat_data: { score: 999 } } },
            stLocalVars: { local: 7 }, messages: [{ id: 'system', role: 'system', content: 'hidden' }, { id: 'a', role: 'assistant', content: delta(2) },
                { id: 'u', role: 'user', content: 'hello' }, { id: 'frame:id', role: 'assistant', speaker: 'Historical speaker', content: delta(3) }] }; }
        const allowed = () => Object.fromEntries(Object.values(frontendRpcCapabilityMap).flat().map(key => [key, true]));
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } },
            { op: 'set', path: ['conversationOrder'], value: ['chat'] }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function open() {
            const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 1 })).items[0];
            const identity = await view.readFrontendIdentity(row);
            return { view, row, entry: { token: 'frame-token', recordIdentity: identity, messageId: identity.messageDomId, capabilities: allowed() } };
        }
        const requests = [ { method: 'getChatMessages' }, { method: 'getChatMessages', args: [{ limit: 1 }] },
            { method: 'getCurrentMessageId' }, { method: 'getLastMessageId' }, { method: 'getLastMessageIndex' },
            { method: 'getCharacter' }, { method: 'getTheme' }, { method: 'getVariables' }, { method: 'getVariables', args: ['a'] }, { method: 'getContext' } ];
        const cases = [];
        function add(name, edit = () => {}) { const conv = conversation(); edit(conv); cases.push({ name, conv }); }
        add('base'); add('no-character', c => c.character = null); add('empty-character', c => c.character = {});
        add('legacy-falsy-fields', c => c.character = { name: 0, avatar: false, description: null });
        add('array-character', c => c.character = []); add('scalar-character', c => c.character = 'legacy');
        add('group-current-owner', c => c.group = { members: [{ character: { name: 'Historical speaker', avatar: 'other.png' } }, { character: c.character }] });
        add('no-message-id', c => delete c.messages[3].id);
        add('long-history', c => c.messages = Array.from({ length: 85 }, (_, i) => ({ id: 'm' + i, role: i % 4 === 0 ? 'system' : 'user', content: String(i) })));
        let comparisons = 0;
        for (const { name, conv } of cases) {
            await install(conv); const { view, entry } = await open(); window.state = { conversations: { chat: structuredClone(conv) } };
            const old = { convId: 'chat', messageId: entry.messageId, capabilities: allowed(), eventSubscriptions: {}, eventOnce: {} };
            for (const request of requests) {
                const expected = await handleFrontendRpc(null, old, request), actual = await handleRecordFrontendReadRpc(view, entry, request);
                check(JSON.stringify(actual) === JSON.stringify(expected), 'Read RPC mismatch ' + name + ':' + request.method + '\n' + JSON.stringify({ actual, expected })); comparisons++;
            }
            await view.release();
        }
        await install(conversation()); const { view, row, entry } = await open();
        window.state = new Proxy({}, { get() { throw Error('Implicit state'); } });
        for (const name of ['ensureMvuConversation', 'initializeMvuConversation', 'persistState', 'emitMvuUpdateEvents']) window[name] = () => { throw Error('Implicit MVU write'); };
        const poisonedView = new Proxy({}, { get() { throw Error('Unauthorized storage access'); } });
        for (const method of ['getChatMessages', 'getCharacter', 'getTheme', 'getVariables', 'getCurrentMessageId', 'getContext']) {
            const denied = { ...entry, capabilities: {} };
            await rejects(() => handleRecordFrontendReadRpc(poisonedView, denied, { method }), 'capability denied');
        }
        await rejects(() => handleRecordFrontendReadRpc(poisonedView, { ...entry, runtimeStopped: true }, requests[0]), 'stopped');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, { method: 'replaceVariables', args: [{}] }), 'RECORD_RPC_UNSUPPORTED');
        await rejects(() => handleRecordFrontendReadRpc(view, { ...entry, recordIdentity: { ...entry.recordIdentity } }, requests[0]), 'RECORD_FOREIGN_HANDLE');
        const deniedContext = { ...entry, capabilities: { 'chat.read': true } };
        await rejects(() => handleRecordFrontendReadRpc(poisonedView, deniedContext, { method: 'getContext' }), 'character.read');
        const pending = handleRecordFrontendReadRpc(view, entry, requests[0]); entry.capabilities['chat.read'] = false;
        await rejects(() => pending, 'capability denied'); entry.capabilities['chat.read'] = true;
        const stopped = handleRecordFrontendReadRpc(view, entry, requests[0]); entry.runtimeStopped = true;
        await rejects(() => stopped, 'stopped'); entry.runtimeStopped = false;
        const changed = handleRecordFrontendReadRpc(view, entry, requests[0]); entry.token = 'replaced';
        await rejects(() => changed, 'RECORD_STALE_VIEW'); entry.token = 'frame-token';
        const request = { method: 'getChatMessages', args: [{ limit: 1 }] }, options = { messages: { maxBodyBytes: 10000 } };
        const captured = handleRecordFrontendReadRpc(view, entry, request, options); request.method = 'replaceVariables'; request.args[0].limit = 100; options.messages.maxBodyBytes = 1;
        await rejects(() => view.release(), 'RECORD_BUSY'); check((await captured).length === 1, 'Request capture changed');
        const character = await handleRecordFrontendReadRpc(view, entry, { method: 'getCharacter' });
        const bytes = new TextEncoder().encode(JSON.stringify(character)).length;
        check(JSON.stringify(await handleRecordFrontendReadRpc(view, entry, { method: 'getCharacter' }, { maxOutputBytes: bytes })) === JSON.stringify(character), 'Exact output budget');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, { method: 'getCharacter' }, { maxOutputBytes: bytes - 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => handleRecordFrontendReadRpc(view, entry, { method: 'getCharacter' }, { maxContextBytes: 1 }), 'RECORD_READ_BUDGET');
        const abort = new AbortController(); abort.abort(); await rejects(() => handleRecordFrontendReadRpc(view, entry, requests[0], { signal: abort.signal }), 'AbortError');
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'character', 'name'], value: 'Changed' }], { expectedRevision: app.status().revision }); await app.flush();
        const fresh = await open(); await rejects(() => handleRecordFrontendReadRpc(fresh.view, entry, requests[0]), 'RECORD_STALE_VIEW');
        check((await handleRecordFrontendReadRpc(view, entry, { method: 'getCharacter' })).name === 'Current card', 'Pinned context changed');
        await fresh.view.release(); await view.release(); await rejects(() => handleRecordFrontendReadRpc(view, entry, requests[0]), 'RECORD_CLOSED');
        const giant = 'unrequested'.repeat(60000), large = conversation();
        large.character = { name: 'Small name', avatar: giant, description: giant };
        large.messages.forEach(m => { m.cot = giant; m.attachments = [{ data: giant }]; });
        large.mvu.current = { stat_data: { giant } };
        await install(large);
        const requestIdb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await requestIdb(indexedDB.open('record-read-rpc'));
        const payloads = await requestIdb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await requestIdb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const bigIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && bigIds.has(key[0])) { largeReads++; throw Error('Unrequested read RPC payload'); } return get.call(this, key); };
        try {
            const opened = await open(), context = await handleRecordFrontendReadRpc(opened.view, opened.entry, { method: 'getContext' });
            check(context.character.name === 'Small name' && context.chat.length === 3, 'Context projection incorrect');
            await rejects(() => handleRecordFrontendReadRpc(opened.view, opened.entry, { method: 'getCharacter' }, { maxContextBytes: 65536 }), 'RECORD_READ_BUDGET');
            await opened.view.release();
        } finally { IDBObjectStore.prototype.get = get; raw.close(); }
        // Header-only calls must work without materializing MVU or message bodies.
        large.messages.forEach(m => m.content = giant); delete large.mvu; await install(large);
        const rawHeaders = await requestIdb(indexedDB.open('record-read-rpc'));
        const headerPayloads = await requestIdb(rawHeaders.transaction('payloads').objectStore('payloads').getAll());
        const headerKeys = await requestIdb(rawHeaders.transaction('payloads').objectStore('payloads').getAllKeys());
        const headerBigIds = new Set(headerKeys.filter((_, i) => headerPayloads[i].bytes > 65536));
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && headerBigIds.has(key[0])) { largeReads++; throw Error('Header RPC read body'); } return get.call(this, key); };
        try {
            const headers = await open();
            check(await handleRecordFrontendReadRpc(headers.view, headers.entry, { method: 'getLastMessageId' }) === 'frame:id', 'Last ID required MVU');
            check(await handleRecordFrontendReadRpc(headers.view, headers.entry, { method: 'getLastMessageIndex' }) === 2, 'Last index required bodies');
            check(await handleRecordFrontendReadRpc(headers.view, headers.entry, { method: 'getCurrentMessageId' }) === 'frame_id', 'Current ID mismatch');
            await headers.view.release();
        } finally { IDBObjectStore.prototype.get = get; rawHeaders.close(); }
        check(largeReads === 0 && app.status().activeLeases === 0, 'Read payload or lease leak'); await app.close();
        return { cases: cases.length, methods: 8, comparisons, largeReads, authorizationBeforeAndAfter: true };
    });
    console.log('Record read RPC: real legacy dispatcher parity, minimal context, authorization/revocation, identities and output budgets passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

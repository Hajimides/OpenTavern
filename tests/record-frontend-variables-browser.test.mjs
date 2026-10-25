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
const functions = ['initializeMvuConversation','enqueueRecordMvuInitialization','getConversationCharacters','getGroupMembers','isGroupChat','normalizeWorldBookBindingIds','getEffectiveWorldBookIds','getGlobalWorldBookIds','isSafeStorageId','seedConversationTavernHelperVariables','getCharacterTavernHelperVariables','getCharacterTavernHelperScriptRecords','tavernHelperScriptDedupeKey','isHostProtocolTavernHelperScript','tavernHelperScriptHasRemoteImport', 'isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines',
    'getMvuRuntimeState', 'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'getMvuDataForMessage', 'ensureMvuConversation',
    'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendRpcVariableData', 'getMessageDomId', 'readRecordFrontendRpcVariables'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' + html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL ='));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name) + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-rpc-variables', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        function conversation() { return { id: 'chat', mvu: { version: 1,
            initial: { stat_data: { score: 1 }, display_data: {}, schema: {}, initialized_lorebooks: {}, existing: 'mvu', nil: null },
            current: { stat_data: { score: 999 }, existing: 'current' } },
            stLocalVars: { local: { x: 7 }, score: 88, existing: 'ignored', nil: 'ignored', stat_data: { score: 100 },
                display_data: {}, schema: {}, initialized_lorebooks: {}, constructor: 'unsafe', toString: 'inherited', '2': 'numeric key' },
            messages: [ { id: 'system', role: 'system', content: 'hidden' },
                { id: 'a', role: 'assistant', content: delta(2) }, { id: 'u', messageId: 'legacy-u', role: 'user', content: 'hello' },
                { id: 'b', role: 'assistant', content: delta(3) }, { id: 'frame:id', role: 'assistant', content: delta(4) } ] }; }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } },
            { op: 'set', path: ['conversationOrder'], value: ['chat'] }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function open() { const view = await app.acquireConversationView();
            const row = (await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 1 })).items[0];
            return { view, row, identity: await view.readFrontendIdentity(row) }; }
        const cases = [];
        function add(name, edit = () => {}) { const conv = conversation(); edit(conv); cases.push({ name, conv }); }
        add('base'); add('legacy-id-only', c => { delete c.messages[4].id; c.messages[4].messageId = 'legacy-frame'; });
        add('no-id', c => { delete c.messages[4].id; }); add('zero-id', c => c.messages[4].id = 0);
        add('duplicate-dom-id', c => { c.messages[1].id = 'frame-id'; c.messages[4].id = 'frame-id'; });
        add('sanitized-collision', c => { c.messages[1].id = 'frame:id'; c.messages[4].id = 'frame/id'; });
        add('numeric-id', c => c.messages[4].id = 1); add('invalid-numeric-position', c => c.messages[4].id = 99);
        add('index-before-string-id', c => c.messages[4].id = '1');
        add('nonobject-local-vars', c => c.stLocalVars = ['ignored']);
        function unmarked(c) { delete c.mvu; c.messages.forEach(m => m.content = 'plain'); }
        add('unmarked', unmarked);
        add('unmarked-false-mvu', c => { unmarked(c); c.mvu = false; });
        add('unmarked-manual-ignored', c => { unmarked(c); c.messages[4].mvuManualData = { stat_data: { score: 123 } }; });
        const refs = [undefined, null, 'a', 'legacy-u', '1', 0, 2, 99, 1.5, false, true, '', 'missing', { id: 'a' }, { id: 0 }, {}, ['1'], []];
        let comparisons = 0, bootstrapComparisons = 0;
        for (const { name, conv } of cases) {
            await install(conv); await enqueueRecordMvuInitialization(app, { conversationKey: 'chat', expectedRevision: app.status().revision });
            const { view, row, identity } = await open(); window.state = { conversations: { chat: structuredClone(conv) } };
            const entry = { convId: 'chat', messageId: getMessageDomId(conv.messages[4], 4) };
            for (const ref of refs) {
                const expected = getFrontendRpcVariableData(entry, ref);
                const actual = await readRecordFrontendRpcVariables(view, identity, ref);
                check(JSON.stringify(actual.data) === JSON.stringify(expected), 'Variable parity: ' + name + ' ' + JSON.stringify(ref) + '\n' + JSON.stringify({ actual, expected }));
                check(actual.revision === view.revision && actual.conversationKey === 'chat', 'Missing identity'); comparisons++;
            }
            const legacyMessage = getFrontendRpcMessage(entry, state.conversations.chat);
            const expectedBootstrap = getMvuDataForMessage(state.conversations.chat, legacyMessage && (legacyMessage.id || legacyMessage.messageId));
            const bootstrap = await view.readFrontendBootstrapVariables(identity, { normalizeData: normalizeMvuData, applyContent: applyMvuContent });
            check(JSON.stringify(bootstrap.data) === JSON.stringify(expectedBootstrap), 'Bootstrap parity: ' + name);
            check(!Object.hasOwn(bootstrap.data, 'local'), 'Bootstrap merged local vars'); bootstrapComparisons++;
            const next = await app.acquireConversationView(), restored = await next.resolveFrontendIdentity(identity);
            check(restored.index === 4 && restored.body.deferred.includes('content'), 'Frame identity lost exact original position or read body');
            await next.release(); await view.release();
            const afterRelease = await app.acquireConversationView(); await afterRelease.resolveFrontendIdentity(identity); await afterRelease.release();
        }
        await install(conversation()); const { view, row, identity } = await open();
        window.state = new Proxy({}, { get() { throw Error('Implicit legacy state'); } });
        for (const name of ['ensureMvuConversation', 'initializeMvuConversation', 'persistState', 'emitMvuUpdateEvents']) window[name] = () => { throw Error('Implicit MVU write'); };
        const baseline = await readRecordFrontendRpcVariables(view, identity);
        const exact = await readRecordFrontendRpcVariables(view, identity, undefined, { maxMetadataBytes: baseline.metadataBytes,
            maxLocalBytes: baseline.localBytes + baseline.localKeyBytes, maxOutputBytes: baseline.outputBytes });
        check(JSON.stringify(exact.data) === JSON.stringify(baseline.data), 'Exact budget rejected');
        for (const opts of [{ maxScan: 4 }, { maxMetadataBytes: baseline.metadataBytes - 1 }, { maxLocalBytes: baseline.localBytes + baseline.localKeyBytes - 1 },
            { maxLocalEntries: 1 }, { maxOutputBytes: baseline.outputBytes - 1 }, { mvu: { maxScan: 1 } }]) {
            await rejects(() => readRecordFrontendRpcVariables(view, identity, undefined, opts), 'RECORD_READ_BUDGET');
        }
        await rejects(() => readRecordFrontendRpcVariables(view, identity, 'x'.repeat(4097)), 'RangeError');
        await rejects(() => readRecordFrontendRpcVariables(view, identity, [{}]), 'TypeError');
        await rejects(() => readRecordFrontendRpcVariables(view, identity, ['x'.repeat(3000), 'y'.repeat(3000)]), 'RangeError');
        await rejects(() => view.resolveFrontendIdentity({ ...identity }), 'RECORD_FOREIGN_HANDLE');
        const refsMutable = { id: 'a' }, options = { mvu: { maxScan: 100 } };
        const pending = readRecordFrontendRpcVariables(view, identity, refsMutable, options);
        refsMutable.id = 'b'; options.mvu.maxScan = 1;
        await rejects(() => view.release(), 'RECORD_BUSY'); check((await pending).data.stat_data.score === 3, 'Request changed during identity resolve');
        const cancel = new AbortController(); cancel.abort(); await rejects(() => readRecordFrontendRpcVariables(view, identity, null, { signal: cancel.signal }), 'AbortError');
        const during = new AbortController(); await rejects(() => view.readFrontendVariablesForIdentity(identity, { signal: during.signal,
            normalizeData: normalizeMvuData, applyContent: (data, text) => { during.abort(); return applyMvuContent(data, text); } }), 'AbortError');
        baseline.data.local.x = 100; row.metadata.data.id = 'tampered';
        check((await readRecordFrontendRpcVariables(view, identity)).data.local.x === 7, 'Returned variable mutated stored value');
        app.enqueue([{ op: 'splice', path: ['conversations', 'chat', 'messages'], index: 0, deleteCount: 1, items: [] }], { expectedRevision: app.status().revision }); await app.flush();
        const fresh = await open(); await rejects(() => fresh.view.resolveFrontendIdentity(identity), 'RECORD_STALE_VIEW');
        check((await view.resolveFrontendIdentity(identity)).index === 4, 'Pinned original view lost identity after commit');
        await rejects(() => fresh.view.readFrontendVariables(row, { normalizeData: normalizeMvuData, applyContent: applyMvuContent }), 'RECORD_FOREIGN_HANDLE');
        const other = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-rpc-variables-other', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const otherView = await other.acquireConversationView(); await rejects(() => otherView.resolveFrontendIdentity(identity), 'RECORD_STALE_VIEW'); await otherView.release(); await other.close();
        await fresh.view.release(); await view.release(); await rejects(() => view.resolveFrontendIdentity(identity), 'RECORD_CLOSED');
        const giant = 'unrequested'.repeat(60000), large = conversation();
        large.messages[0].content = giant; large.messages[2].content = giant; large.messages[4].content = giant;
        large.messages[1].cot = giant; large.messages[1].attachments = [{ data: giant }]; large.messages[1].responseVersions = [{ content: giant }];
        large.mvu.current = { stat_data: { giant } }; large.character = { description: giant };
        large.stLocalVars.stat_data = { giant }; large.stLocalVars.existing = giant; large.stLocalVars.toString = giant;
        await install(large);
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await request(indexedDB.open('record-rpc-variables'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const bigIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && bigIds.has(key[0])) { largeReads++; throw Error('Unrequested variables payload'); } return get.call(this, key); };
        try {
            const opened = await open(), result = await readRecordFrontendRpcVariables(opened.view, opened.identity, 'a');
            check(result.data.stat_data.score === 3 && result.data.local.x === 7, 'Selective variable result incorrect');
            await opened.view.release();
        } finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0, 'Read excluded local variables or unrelated payloads'); check(app.status().activeLeases === 0, 'Leaked view');
        await app.close(); return { cases: cases.length, refs: refs.length, comparisons, bootstrapComparisons, largeReads, staleFramesRejected: true };
    });
    console.log('Record frontend variables: real RPC parity, exact frame identity, pinned state, local merging and budgets passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

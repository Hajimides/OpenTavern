import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
import { captureRecordFrontendMvuWrite } from '../src/record-frontend-mvu-write.mjs';
const exactValue = { x: 'x'.repeat(1024 * 1024 - 8) };
assert.equal(JSON.stringify(exactValue).length, 1024 * 1024);
assert.doesNotThrow(() => captureRecordFrontendMvuWrite({ method: 'replaceVariables', value: exactValue }));
assert.throws(() => captureRecordFrontendMvuWrite({ method: 'replaceVariables', value: { x: exactValue.x + 'x' } }), { code: 'RECORD_READ_BUDGET' });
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
    'calculateMvuSnapshotAt', 'prepareRecordMvuSnapshots', 'ensureMvuConversation', 'replaceMvuDataForMessage', 'rebuildMvuSnapshots', 'invalidateMvuRuntime', 'emitMvuUpdateEvents', 'handleFrontendRpc', 'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendVariableWriteTarget', 'replaceFrontendCurrentMessageVariables', 'getFrontendRpcVariableData', 'getMvuDataForMessage', 'getMessageDomId', 'assertFrontendRpcCapability', 'getFrontendRpcCapabilities', 'hasFrontendCapability'].map(extract).join('\n');
const capabilities = html.slice(html.indexOf('var frontendRpcCapabilityMap ='), html.indexOf('var frontendBaseCapabilityNames ='));
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' + html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL ='));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + capabilities + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code || error?.message?.includes(code), 'Expected ' + code + ', got ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-frontend-mvu-write', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        function fixture() { return { id: 'chat', mvu: { version: 1, initial: { stat_data: { score: 1, nested: { a: 1 } } }, current: { stat_data: { score: 99 } } },
            stLocalVars: { local: 'kept' }, messages: [{ id: 'a', role: 'assistant', content: delta(1) }, { id: 'b', role: 'assistant', content: delta(2) }, { id: 'c', role: 'assistant', content: delta(3) }] }; }
        async function install(conv) { app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: conv } }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function identity(index) { const view = await app.acquireConversationView(); try {
            const row = (await view.messagePage({ conversationKey: 'chat', before: index + 1, limit: 1 })).items[0];
            return await view.readFrontendIdentity(row);
        } finally { await view.release(); } }
        async function saved() { const lease = await app.acquireRead(); try { return (await lease.snapshot.readFields(lease.snapshot.root, ['conversations'], { maxBytes: 65536 })).data.conversations.chat; } finally { await lease.release(); } }
        const options = (signed, method, value) => ({ identity: signed, method, value, expectedRevision: app.status().revision,
            normalizeData: normalizeMvuData, applyContent: applyMvuContent, mergeData: deepMergeMvuObject, applyPatch: applyMvuJsonPatchToMvuData, authorize: () => true });
        window.backupAccessCoordinator = { write: work => Promise.resolve().then(work) };
        window.persistState = () => {}; window.emitTavernEvent = () => {}; window.frontendVariableWriters = {};
        const variants = [];
        function add(name, edit = () => {}, index = 1) { const conv = fixture(); edit(conv); variants.push({ name, conv, index }); }
        add('ordinary'); add('duplicate-id', c => c.messages[1].id = 'a');
        add('cleaned-id-collision', c => { c.messages[0].id = 'a_b'; c.messages[1].id = 'a:b'; });
        add('numeric-id-redirect', c => c.messages[1].id = 0);
        add('messageId-only', c => { delete c.messages[1].id; c.messages[1].messageId = 'legacy'; });
        add('missing-id', c => delete c.messages[1].id);
        add('empty-id', c => c.messages[1].id = '');
        add('system-collision', c => { c.messages[0].id = 'b'; c.messages[0].role = 'system'; });
        function unmarked(c) { delete c.mvu; c.messages.forEach(m => m.content = 'plain'); }
        add('unmarked', unmarked);
        add('unmarked-false-mvu', c => { unmarked(c); c.mvu = false; });
        add('unmarked-manual', c => { unmarked(c); c.messages[1].mvuManualData = { stat_data: { score: 80 } }; });
        add('unmarked-swipe', c => { unmarked(c); c.messages[1].swipes = ['one', 'two']; c.messages[1].swipe_id = '1'; });
        const requests = [
            ['replaceMvuData', { stat_data: { score: 10 }, custom: true }], ['replaceVariables', { stat_data: { score: 20 } }],
            ['updateVariablesWith', { score: 30 }], ['updateVariablesWith', { stat_data: { nested: { b: 2 } }, display_data: { label: 'new' } }],
            ['patchMvuData', [{ op: 'delta', path: '/score', value: 5 }]],
            ['patchMvuData', [{ op: 'remove', path: '/missing' }, { op: 'delta', path: '/score', value: 2 }]],
            ['patchMvuData', [{ op: 'remove', path: '/missing' }]], ['patchMvuData', []]
        ];
        let comparisons = 0;
        for (const { name, conv, index } of variants) for (const [method, value] of requests) {
            const expected = structuredClone(conv); window.state = { conversations: { chat: expected } }; window.frontendVariableWriters = {};
            const entry = { convId: 'chat', messageId: getMessageDomId(expected.messages[index], index), trustKey: 'card', capabilities: { 'variables.read': true, 'variables.write.current': true } };
            let oldResult, oldError;
            try { oldResult = await handleFrontendRpc(null, entry, { method, args: [structuredClone(value)] }); } catch (error) { oldError = error; }
            window.state = new Proxy({}, { get() { throw Error('Old state accessed by record writer'); } });
            await install(conv); await enqueueRecordMvuInitialization(app, { conversationKey: 'chat', expectedRevision: app.status().revision });
            const signed = await identity(index), revision = app.status().revision;
            let change, error;
            try { change = await app.enqueueFrontendMvu(options(signed, method, value)); } catch (caught) { error = caught; }
            check(!!error === !!oldError, 'Error mismatch ' + name + '/' + method + ': ' + error?.message + ' vs ' + oldError?.message);
            if (!error) {
                await app.flush(); const actual = await saved();
                check(JSON.stringify(change.result) === JSON.stringify(oldResult), 'Result mismatch ' + name + '/' + method);
                check(JSON.stringify(actual.messages) === JSON.stringify(expected.messages) && JSON.stringify(actual.mvu) === JSON.stringify(expected.mvu), 'Stored state mismatch ' + name + '/' + method);
                if (change.changed) check(frontendVariableWriters[change.target.writerKey] === 'card', 'Writer arbitration key differs');
            } else check(app.status().revision.revision === revision.revision, 'Rejected request enqueued writes');
            comparisons++;
        }
        await install(fixture()); let signed = await identity(1);
        const mutable = { score: 123 }, pending = app.enqueueFrontendMvu(options(signed, 'updateVariablesWith', mutable)); mutable.score = 456;
        await pending; await app.flush(); check((await saved()).mvu.current.stat_data.score === 126, 'Argument changed after admission');
        await rejects(() => app.enqueueFrontendMvu(options(signed, 'replaceVariables', {})), 'RECORD_STALE_VIEW');
        signed = await identity(1);
        await rejects(() => app.enqueueFrontendMvu(options({ ...signed }, 'replaceVariables', {})), 'RECORD_FOREIGN_HANDLE');
        const before = app.status().revision;
        await rejects(() => app.enqueueFrontendMvu({ ...options(signed, 'replaceVariables', {}), target: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => app.enqueueFrontendMvu({ ...options(signed, 'replaceVariables', {}), authorize: () => false }), 'authorization denied');
        let checks = 0;
        await rejects(() => app.enqueueFrontendMvu({ ...options(signed, 'replaceVariables', {}), authorize: () => ++checks < 5 }), 'authorization denied');
        check(checks === 5 && app.status().revision.revision === before.revision, 'Late revocation accepted a write');
        const abort = new AbortController();
        await rejects(() => app.enqueueFrontendMvu({ ...options(signed, 'replaceVariables', {}), signal: abort.signal, authorize: target => { if (target) abort.abort(); return true; } }), 'AbortError');
        check(app.status().activeLeases === 0, 'Failed request leaked lease');
        const large = fixture(); large.messages[1].content = 'x'.repeat(700000); large.messages[1].attachments = [{ type: 'image', dataUrl: 'y'.repeat(700000) }];
        large.mvu.current = { giant: 'z'.repeat(700000) }; await install(large); signed = await identity(1);
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const db = await idb(indexedDB.open('record-frontend-mvu-write'));
        const payloads = await idb(db.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(db.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) { largeReads++; throw Error('Unneeded write target payload'); } return get.call(this, key); };
        try { await app.enqueueFrontendMvu(options(signed, 'replaceVariables', { stat_data: { score: 5 } })); await app.flush(); }
        finally { IDBObjectStore.prototype.get = get; db.close(); }
        check(largeReads === 0, 'Replacement read old body or state');
        // A numeric legacy ID must not turn an assistant-only grant into a user-message write.
        const unsafe = fixture(); unsafe.messages[0].role = 'user'; unsafe.messages[1].id = 0;
        await install(unsafe); signed = await identity(1);
        await rejects(() => app.enqueueFrontendMvu(options(signed, 'replaceVariables', {})), 'RECORD_NORMALIZATION_REQUIRED');
        await app.close(); return { comparisons, largeReads, authorizationChecks: checks, aliases: true, captured: true };
    });
    console.log('Record frontend MVU writes: actual legacy four-method and two-stage target parity, capture, revocation and identity checks passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

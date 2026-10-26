/** Empty MVU evidence moves to later revisions only through edits that cannot add a marker, so reopening a long conversation without MVU does not scan it again. */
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
const functions = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState',
    'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex', 'calculateMvuSnapshotAt',
    'invalidateMvuRuntime', 'initializeMvuConversation', 'ensureMvuConversation', 'enqueueRecordMvuInitialization',
    'collectMvuWorldBookEntries', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter',
    'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds',
    'getEffectiveWorldBookIds', 'getGroupMembers', 'isGroupChat', 'getCharacterTavernHelperScriptRecords',
    'getCharacterTavernHelperVariables', 'seedConversationTavernHelperVariables', 'isHostProtocolTavernHelperScript',
    'tavernHelperScriptHasRemoteImport', 'tavernHelperScriptDedupeKey'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' +
    html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL =')); 
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var state;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-mvu-carry', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const history = [{ id: 'a', role: 'assistant', content: 'body'.repeat(180000), responseVersions: [{ id: 'v', message: { content: 'old reply' } }] }];
        app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: { id: 'chat', messages: history }, other: { id: 'other', messages: [{ id: 'a', role: 'assistant', content: 'hello' }] } } }],
            { expectedRevision: app.status().revision }); await app.flush();
        const interpreter = { normalizeData: normalizeMvuData, applyContent: applyMvuContent };
        const raw = await idb(indexedDB.open('record-mvu-carry'));
        const payloads = await idb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) largeReads++; return get.call(this, key); };
        // Each initialization reports whether it had to read the long reply again.
        async function prepare(key = 'chat') {
            const before = largeReads;
            const change = await enqueueRecordMvuInitialization(app, { conversationKey: key, expectedRevision: app.status().revision }); await app.flush();
            return { change, scanned: largeReads > before };
        }
        const edit = operations => app.enqueue(operations, { expectedRevision: app.status().revision });
        async function emptyRead(key = 'chat') {
            const view = await app.acquireConversationView();
            try {
                const row = await view.messageAt({ conversationKey: key, index: 0, maxBodyBytes: 0 });
                await view.readFrontendVariables(row, interpreter); return true;
            } catch (error) { if (error.code === 'RECORD_NORMALIZATION_REQUIRED') return false; throw error; }
            finally { await view.release(); }
        }
        const steps = {};
        try {
            let run = await prepare(); check(run.change.emptyMvu && run.scanned, 'First initialization did not scan');
            run = await prepare(); steps.repeat = run.scanned; check(run.change.emptyMvu && !run.scanned, 'Unchanged history scanned again');
            // Marker-free messages, unscanned fields and other conversations keep the evidence.
            edit([{ op: 'splice', path: ['conversations', 'chat', 'messages'], index: 1, deleteCount: 0, items: [{ id: 'b', role: 'user', content: 'plain question' }] },
                { op: 'set', path: ['conversations', 'chat', 'updated'], value: 2 }, { op: 'set', path: ['conversations', 'chat', 'messages', 0, 'incomplete'], value: true },
                // The per-turn shell save writes these.
                { op: 'set', path: ['conversations', 'chat', '_wiBudgetWarning'], value: false }, { op: 'set', path: ['conversations', 'chat', 'title'], value: 'Chat' },
                { op: 'set', path: ['conversations', 'chat', '_historyScrollHandler'], value: null },
                { op: 'set', path: ['conversations', 'other', 'messages', 0, 'content'], value: '<UpdateVariable>' },
                // Switching or reordering chats, other settings and the character library are not scanned.
                { op: 'set', path: ['activeConvId'], value: 'other' }, { op: 'set', path: ['conversationOrder'], value: ['other', 'chat'] },
                { op: 'set', path: ['settings', 'lang'], value: 'en' }, { op: 'set', path: ['characters', 'plain'], value: { name: 'Plain' } }]);
            check(await emptyRead(), 'Carried evidence not visible to views');
            run = await prepare(); steps.append = run.scanned; check(run.change.emptyMvu && !run.scanned, 'Marker-free append scanned again');
            edit([{ op: 'copy', from: ['conversations', 'chat', 'messages', 0, 'content'], path: ['conversations', 'chat', 'messages', 1, 'content'] },
                { op: 'set', path: ['conversations', 'chat', 'messages', 0, 'responseVersions', 0, 'id'], value: 'w' }]);
            run = await prepare(); steps.historyCopy = run.scanned; check(!run.scanned, 'Copy within the history scanned again');
            // Text from outside the scanned history, a marker, settings or a card drop it.
            const unsafe = [
                ['versionCopy', [{ op: 'copy', from: ['conversations', 'chat', 'messages', 0, 'responseVersions', 0, 'message', 'content'], path: ['conversations', 'chat', 'messages', 1, 'content'] }]],
                ['settings', [{ op: 'set', path: ['settings', 'globalWorldBookIds'], value: [] }]],
                ['worldBooks', [{ op: 'set', path: ['worldBooks', 'book'], value: { entries: [] } }]],
                ['card', [{ op: 'set', path: ['conversations', 'chat', 'character'], value: { name: 'Plain' } }]],
                ['pendingCopy', [{ op: 'set', path: ['conversations', 'chat', '_pendingResponseRegeneration'], value: { messages: [{ id: 'c', role: 'assistant', content: 'kept' }] } },
                    { op: 'splice', path: ['conversations', 'chat', 'messages'], index: 2, deleteCount: 0, items: [{}] },
                    { op: 'copy', from: ['conversations', 'chat', '_pendingResponseRegeneration', 'messages', 0], path: ['conversations', 'chat', 'messages', 2] }]],
                ['worldBookIds', [{ op: 'set', path: ['conversations', 'chat', 'worldBookIds'], value: [] }]]
            ];
            for (const [name, operations] of unsafe) {
                edit([{ op: 'set', path: ['conversations', 'chat', 'messages', 1, 'content'], value: 'plain again' }, ...operations]);
                check(!await emptyRead(), name + ' kept the evidence');
                run = await prepare(); steps[name] = run.scanned; check(run.scanned && run.change.emptyMvu, name + ' did not scan again');
            }
            // A marker in new text initializes MVU.
            edit([{ op: 'splice', path: ['conversations', 'chat', 'messages'], index: 3, deleteCount: 0, items: [{ id: 'd', role: 'assistant', content: '<UpdateVariable>_.set("score", 0, 3);</UpdateVariable>' }] }]);
            run = await prepare(); steps.marker = run.scanned; check(run.change.changed && !run.change.emptyMvu, 'New marker did not initialize MVU');
            // Evidence never outlives a reload or a forced initialization request.
            run = await prepare('other'); check(run.change.changed, 'Other conversation marker ignored');
            edit([{ op: 'set', path: ['conversations', 'third'], value: { id: 'third', messages: [{ id: 'a', role: 'assistant', content: 'plain' }] } }]); await app.flush();
            check((await prepare('third')).change.emptyMvu, 'Third conversation not empty');
            await app.reload({ expectedRevision: app.status().revision });
            check(!await emptyRead('third'), 'Reload kept the evidence');
        } finally { IDBObjectStore.prototype.get = get; raw.close(); await app.close(); }
        return steps;
    });
    assert.deepEqual(result, { repeat: false, append: false, historyCopy: false, versionCopy: true, settings: true, worldBooks: true, card: true, pendingCopy: true, worldBookIds: true, marker: true });
    console.log('record MVU empty evidence carry:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

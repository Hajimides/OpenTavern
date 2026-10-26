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
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-empty-mvu', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const conv = { id: 'chat', character: { name: 'Plain', extensions: { tavern_helper: { variables: { seed: 'must not appear' } } } }, stLocalVars: { local: 'kept' },
            messages: [{ id: 'a', role: 'assistant', content: 'body'.repeat(180000), mvuManualData: { stat_data: { secret: 'manual'.repeat(120000) } } }] };
        const conversations = { chat: conv, other: { id: 'other', messages: [{ id: 'a', role: 'assistant', content: 'hello' }] } };
        app.enqueue([{ op: 'set', path: ['conversations'], value: conversations }], { expectedRevision: app.status().revision }); await app.flush();
        const interpreter = { normalizeData: normalizeMvuData, applyContent: applyMvuContent };
        const prepare = (key = 'chat', options) => enqueueRecordMvuInitialization(app, { ...options, conversationKey: key, expectedRevision: app.status().revision });
        async function open(key = 'chat', application = app) {
            const view = await application.acquireConversationView();
            const row = await view.messageAt({ conversationKey: key, index: 0, maxBodyBytes: 0 });
            return { view, row, identity: await view.readFrontendIdentity(row) };
        }
        const unprepared = await open(), initialRevision = app.status().revision.revision;
        await rejects(() => unprepared.view.readFrontendVariables(unprepared.row, { ...interpreter, mvu: { allowEmpty: true } }), 'RECORD_NORMALIZATION_REQUIRED');
        await rejects(() => app.enqueueMvuReplace({ ...interpreter, conversationKey: 'chat', messageIndex: 0, value: { score: 12 }, allowEmpty: true,
            expectedRevision: app.status().revision }), 'RECORD_NORMALIZATION_REQUIRED');
        const preparation = await prepare();
        check(preparation.emptyMvu && !preparation.changed && app.status().revision.revision === initialRevision, 'Empty preparation persisted data');
        await rejects(() => unprepared.view.readMvuSnapshots(unprepared.row, { ...interpreter, indices: [0], allowEmpty: true }), 'RECORD_NORMALIZATION_REQUIRED');
        await unprepared.view.release();
        const ready = await open(), other = await open('other');
        await rejects(() => other.view.readMvuSnapshots(other.row, { ...interpreter, indices: [0], allowEmpty: true }), 'RECORD_NORMALIZATION_REQUIRED'); await other.view.release();
        const raw = await idb(indexedDB.open('record-empty-mvu'));
        const payloads = await idb(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await idb(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && huge.has(key[0])) { largeReads++; throw Error('Empty MVU read loaded history/manual payload'); } return get.call(this, key); };
        try {
            const variables = await ready.view.readFrontendVariables(ready.row, interpreter);
            check(!Object.keys(variables.data.stat_data).length && variables.data.local === 'kept' && !variables.data.seed && variables.mvuScanned === 0, 'Empty read included manual data or helper seeds');
            const bootstrap = await ready.view.readFrontendBootstrapVariables(ready.identity, interpreter);
            check(!Object.keys(bootstrap.data.stat_data).length && !bootstrap.data.local, 'Empty bootstrap merged ST local');
            const current = await ready.view.readMvuSnapshots(ready.row, { ...interpreter, indices: [0], includeCurrent: true });
            check(!Object.keys(current.states[0].data.stat_data).length && !Object.keys(current.current.stat_data).length && current.scanned === 0, 'Empty snapshots replayed manual data');
            await rejects(() => ready.view.readMvuSnapshots(ready.row, { ...interpreter, indices: [0], maxOutputBytes: 1 }), 'RECORD_READ_BUDGET');
            const change = await app.enqueueMvuReplace({ ...interpreter, conversationKey: 'chat', messageIndex: 0,
                value: { stat_data: { score: 12 } }, expectedRevision: ready.view.revision });
            check(change.emptyMvu && !change.effects.mvuInitialized && change.effects.mvuUpdate.variables.stat_data.score === 12, 'First manual write forced initialization');
            const headBefore = await idb(raw.transaction('control').objectStore('control').get('active'));
            const add = IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return add.apply(this, args); };
            try { await rejects(() => app.flush(), 'QuotaExceededError'); } finally { IDBObjectStore.prototype.add = add; }
            check(JSON.stringify(headBefore) === JSON.stringify(await idb(raw.transaction('control').objectStore('control').get('active'))) && app.status().pendingBatches === 1, 'Manual-only save published a partial write');
            await app.flush();
            const fresh = await open();
            check(!(await fresh.view.readFrontendVariables(fresh.row, interpreter)).data.stat_data.score, 'Manual write changed empty read behavior');
            await fresh.view.release();
        } finally { IDBObjectStore.prototype.get = get; }
        check(largeReads === 0, 'Empty MVU path read large payloads');
        // A setting the marker scan reads ends the evidence.
        app.enqueue([{ op: 'set', path: ['settings', 'globalWorldBookIds'], value: [] }], { expectedRevision: app.status().revision }); await app.flush();
        const invalidated = await open();
        await rejects(() => invalidated.view.readFrontendVariables(invalidated.row, interpreter), 'RECORD_NORMALIZATION_REQUIRED');
        check(!Object.keys((await ready.view.readFrontendVariables(ready.row, interpreter)).data.stat_data).length, 'Pinned empty read lost preparation after later revision');
        await invalidated.view.release(); await ready.view.release();
        await prepare();
        await app.reload({ expectedRevision: app.status().revision });
        const reloaded = await open(); await rejects(() => reloaded.view.readMvuSnapshots(reloaded.row, { ...interpreter, indices: [0] }), 'RECORD_NORMALIZATION_REQUIRED'); await reloaded.view.release();
        // A failed or cancelled preparation does not grant an empty-state view.
        await rejects(() => prepare('chat', { maxScanBytes: 1 }), 'RECORD_READ_BUDGET');
        const aborted = new AbortController(); aborted.abort(); await rejects(() => prepare('chat', { signal: aborted.signal }), 'AbortError');
        const failed = await open(); await rejects(() => failed.view.readFrontendVariables(failed.row, interpreter), 'RECORD_NORMALIZATION_REQUIRED'); await failed.view.release();
        // Empty-marker evidence cannot mask a later real marker.
        app.enqueue([{ op: 'set', path: ['conversations', 'other', 'character'], value: { extensions: { mvu: { initvar: '{"score":5}' } } } }], { expectedRevision: app.status().revision }); await app.flush();
        await prepare('other'); await app.flush();
        const marked = await open('other'); check((await marked.view.readFrontendVariables(marked.row, interpreter)).data.stat_data.score === 5, 'Real MVU marker masked by empty evidence'); await marked.view.release();
        await prepare(); raw.close(); await app.close();
        const reopened = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-empty-mvu' });
        const restart = await open('chat', reopened); await rejects(() => restart.view.readFrontendVariables(restart.row, interpreter), 'RECORD_NORMALIZATION_REQUIRED'); await restart.view.release();
        await enqueueRecordMvuInitialization(reopened, { conversationKey: 'chat', expectedRevision: reopened.status().revision });
        const restarted = await open('chat', reopened); check((await restarted.view.readFrontendVariables(restarted.row, interpreter)).data.local === 'kept', 'Restart preparation lost ST local'); await restarted.view.release();
        const stored = await reopened.acquireRead(), collection = await stored.snapshot.field(stored.snapshot.root, 'conversations'), storedConv = await stored.snapshot.field(collection, 'chat');
        check(!await stored.snapshot.field(storedConv, 'mvu'), 'Manual-only write created mvu');
        const history = await stored.snapshot.field(storedConv, 'messages'), message = (await stored.snapshot.arrayPage(history, { offset: 0, limit: 1 })).items[0];
        check((await stored.snapshot.readFields(message, ['mvuManualData'], { maxBytes: 4096 })).data.mvuManualData.stat_data.score === 12, 'Restart lost manual checkpoint');
        await stored.release();
        reopened.enqueue([{ op: 'set', path: ['conversations', 'chat', 'character', 'extensions', 'mvu'], value: { initvar: '{"score":5}' } }], { expectedRevision: reopened.status().revision }); await reopened.flush();
        await enqueueRecordMvuInitialization(reopened, { conversationKey: 'chat', expectedRevision: reopened.status().revision }); await reopened.flush();
        const activated = await open('chat', reopened);
        check((await activated.view.readFrontendVariables(activated.row, interpreter)).data.stat_data.score === 12, 'Later real initialization ignored preserved manual checkpoint');
        await activated.view.release(); check(reopened.status().activeLeases === 0, 'Empty-state readers leaked'); await reopened.close();
        return { scopedPreparation: true, forgedOptionsRejected: true, revisionInvalidation: true, pinnedReads: true, restart: true, manualOnlyWrite: true, saveRetry: true, laterInitialization: true, largeReads };
    });
    console.log('record empty MVU state:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

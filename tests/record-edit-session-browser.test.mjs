import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-value',
    'record-backup-source', 'record-startup-state', 'record-summary', 'record-snapshot-reader', 'record-snapshot-patch', 'record-array-draft', 'record-edit-session'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Explicit edit queue</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { createJsonRecordTreeWriter } = await import('/json-record-tree.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const { stageRecordSnapshotPatch } = await import('/record-snapshot-patch.mjs');
        const { openRecordEditSession } = await import('/record-edit-session.mjs');
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(fn, code) { let result; try { await fn(); } catch (e) { result = typeof e.code === 'string' ? e.code : e.name; } check(result === code, 'Expected ' + code + ', got ' + result); }
        const store = await openRecordGenerationStore({ databaseName: 'record-edit-queue' });
        const base = await store.createStaging({ expectedHead: null }), writer = createJsonRecordTreeWriter(base);
        const body = '保留正文😀'.repeat(20000);
        await writer.finish(await writer.value({ conversations: { a: { id: 'a', messages: [{ id: 'original', content: body }] } },
            conversationOrder: ['a'], settings: { userName: 'before' } }));
        const firstHead = await base.publish();
        let gate = null, failWrite = false, failClose = false, forbidLarge = true, largeReads = 0, stages = 0;
        function pauseNextStage() {
            let entered, resume;
            const arrival = new Promise(resolve => { entered = resolve; }), wait = new Promise(resolve => { resume = resolve; });
            gate = { entered, wait }; return { arrival, resume };
        }
        const managed = { ...store,
            async openReader(head) {
                const reader = await store.openReader(head);
                return { ...reader,
                    async *readRecord(key, options) {
                        if ((await reader.recordInfo(key)).bytes > 65536) { largeReads++; if (forbidLarge) throw Error('Queue decoded unchanged history'); }
                        yield* reader.readRecord(key, options);
                    },
                    async close() { if (failClose) { failClose = false; throw Error('injected close failure'); } return reader.close(); }
                };
            },
            async createStaging(options) {
                const stage = await store.createStaging(options); stages++;
                if (gate) { const current = gate; gate = null; current.entered(); await current.wait; }
                return { ...stage, async putRecord(...args) { if (failWrite) throw new DOMException('disk full', 'QuotaExceededError'); return stage.putRecord(...args); } };
            }
        };
        const session = await openRecordEditSession(managed, { writerId: 'queue-test' });
        const initialToken = session.status().revision, data = { nested: { value: 'captured' } };
        let token = session.enqueue([{ op: 'set', path: ['settings', 'profile'], value: data }], { expectedRevision: initialToken });
        data.nested.value = 'mutated later';
        const pause = pauseNextStage(), firstFlush = session.flush(); await pause.arrival;
        token = session.enqueue([{ op: 'splice', path: ['conversations', 'a', 'messages'], index: 1, deleteCount: 0, items: [{ id: 'queued', content: 'queued' }] }], { expectedRevision: token });
        const secondFlush = session.flush();
        await rejects(() => session.enqueue([{ op: 'set', path: ['settings', 'wrong'], value: true }], { expectedRevision: initialToken }), 'RECORD_STALE_VIEW');
        pause.resume(); const first = await firstFlush, second = await secondFlush;
        check(first.head.revision === firstHead.revision + 1 && second.head.revision === firstHead.revision + 2 && stages === 2, 'flush watermark merged or lost an in-flight edit');
        check(second.head.writerId === 'queue-test' && session.status().pendingOperations === 0, 'queue identity or acknowledgement missing');
        const old = await session.acquireRead(), oldSettings = await old.snapshot.field(old.snapshot.root, 'settings');
        check((await old.snapshot.read(await old.snapshot.field(oldSettings, 'profile'))).nested.value === 'captured', 'enqueue did not capture caller data');
        const oldA = (await old.snapshot.collection('conversations')).items[0].handle;
        check(await old.snapshot.arrayLength(await old.snapshot.field(oldA, 'messages')) === 2, 'queued append missing');
        const other = await openRecordEditSession(store);
        await rejects(() => session.enqueue([], { expectedRevision: other.status().revision }), 'RECORD_STALE_VIEW'); other.close();
        // Failed saves retain the exact queued splice. Retrying applies it once.
        token = session.enqueue([{ op: 'splice', path: ['conversations', 'a', 'messages'], index: 2, deleteCount: 0, items: [{ id: 'retry', content: 'retry' }] }], { expectedRevision: old.revision });
        failWrite = true;
        await rejects(() => session.flush(), 'QuotaExceededError');
        check(session.status().pendingOperations === 1 && session.status().head.generationId === second.head.generationId, 'failed save discarded dirty edits or changed its head');
        await rejects(() => session.acquireRead(), 'QuotaExceededError');
        failWrite = false; await session.flush();
        check(await old.snapshot.arrayLength(await old.snapshot.field(oldA, 'messages')) === 2, 'old read lease changed after a commit');
        await old.release();
        const retried = await session.acquireRead(), retriedA = (await retried.snapshot.collection('conversations')).items[0].handle;
        check(await retried.snapshot.arrayLength(await retried.snapshot.field(retriedA, 'messages')) === 3, 'failed splice was duplicated');
        await retried.release();
        // Another writer wins after staging was created, before publication.
        token = session.enqueue([{ op: 'set', path: ['settings', 'localPending'], value: true }], { expectedRevision: token });
        const conflictPause = pauseNextStage(), conflicted = session.flush(); await conflictPause.arrival;
        const externalView = await openRecordSnapshot(store);
        const external = await stageRecordSnapshotPatch(store, externalView, [{ op: 'set', path: ['settings', 'external'], value: true }]);
        const externalHead = await external.stage.publish(); await externalView.close(); conflictPause.resume();
        await rejects(() => conflicted, 'STORAGE_CONFLICT');
        check(session.status().pendingOperations === 1, 'conflict lost local pending edits');
        await rejects(() => session.reload({ expectedRevision: token }), 'RECORD_BUSY');
        await rejects(() => session.close(), 'RECORD_BUSY');
        failClose = true;
        await rejects(() => session.reload({ expectedRevision: token, discardPending: true }), 'Error');
        check(session.status().pendingOperations === 1 && session.status().pendingReleases === 1, 'failed reload discarded edits or lost its cleanup capability');
        check(await session.retryCleanup(), 'reload pin release retry failed');
        token = await session.reload({ expectedRevision: token, discardPending: true });
        check(session.status().head.generationId === externalHead.generationId && session.status().pendingOperations === 0, 'explicit conflict resolution failed');
        // Cancellation stops waiting, not the already accepted autosave.
        token = session.enqueue([{ op: 'set', path: ['settings', 'waited'], value: true }], { expectedRevision: token });
        const waitPause = pauseNextStage(), controller = new AbortController(), waiting = session.flush({ signal: controller.signal });
        await waitPause.arrival; controller.abort(); await rejects(() => waiting, 'AbortError');
        check(session.status().saving && session.status().pendingOperations === 1, 'cancelled waiter cancelled the save');
        const exportController = new AbortController();
        const cancelledExport = session.acquireBackup({ stateSchemaVersion: 5, messageHistoryVersion: 3, presetLibraryReadOnly: false, signal: exportController.signal });
        exportController.abort(); await rejects(() => cancelledExport, 'AbortError');
        waitPause.resume(); await session.flush();
        // After a successful publish, cleanup failure is a separate retryable
        // resource condition. It must not cause an acknowledged splice to replay.
        token = session.enqueue([{ op: 'splice', path: ['conversations', 'a', 'messages'], index: 3, deleteCount: 0, items: [{ id: 'cleanup', content: 'cleanup' }] }], { expectedRevision: token });
        failClose = true; const saved = await session.flush(), beforeNoop = stages;
        check(session.status().pendingOperations === 0 && session.status().pendingReleases === 1 && session.status().cleanupError, 'cleanup error changed commit acknowledgement');
        check((await session.flush()).head.generationId === saved.head.generationId && stages === beforeNoop, 'cleanup retry replayed a committed splice');
        await rejects(() => session.close(), 'RECORD_BUSY'); check(await session.retryCleanup(), 'owned pin cleanup retry failed');
        // Export acquisition must first flush pending edits and pin that result.
        token = session.enqueue([{ op: 'set', path: ['settings', 'userName'], value: 'saved-before-export' }], { expectedRevision: token });
        forbidLarge = false;
        const backup = await session.acquireBackup({ stateSchemaVersion: 5, messageHistoryVersion: 3, presetLibraryReadOnly: false, exportedAt: 'fixed' });
        check(backup.head.generationId === session.status().head.generationId && session.status().pendingOperations === 0, 'export did not flush dirty edits');
        const bytes = []; for await (const chunk of backup.createByteStream()) bytes.push(chunk);
        const exported = JSON.parse(await new Blob(bytes).text());
        check(exported.settings.userName === 'saved-before-export' && exported.conversations[0].messages.length === 4
            && exported.conversations[0].messages[0].content === body && !('localPending' in exported.settings), 'export differs from committed queue result');
        check(await backup.validate(), 'queued export not complete'); await backup.release();
        const raw = await new Promise(resolve => { const r = indexedDB.open('record-edit-queue'); r.onsuccess = () => resolve(r.result); });
        const all = table => new Promise(resolve => { const r = raw.transaction(table).objectStore(table).getAll(); r.onsuccess = () => resolve(r.result); });
        check((await all('readers')).length === 0 && (await all('generations')).every(g => g.status === 'published'), 'queue left owned readers or failed staging'); raw.close();
        // A preserving edit (state sync) leaves the older view token valid; a
        // regular edit or a discard makes both tokens stale.
        const viewToken = token;
        const synced = session.enqueue([{ op: 'set', path: ['settings', 'synced'], value: 1 }], { expectedRevision: token, preserveViews: true });
        token = session.enqueue([{ op: 'set', path: ['settings', 'afterSync'], value: 2 }], { expectedRevision: viewToken });
        await rejects(() => session.enqueue([], { expectedRevision: viewToken }), 'RECORD_STALE_VIEW');
        await rejects(() => session.enqueue([], { expectedRevision: synced }), 'RECORD_STALE_VIEW');
        await rejects(() => session.enqueue([], { expectedRevision: token, preserveViews: 'yes' }), 'TypeError');
        const beforeDiscard = session.enqueue([{ op: 'set', path: ['settings', 'synced2'], value: 3 }], { expectedRevision: token, preserveViews: true });
        await session.flush();
        session.enqueue([{ op: 'set', path: ['settings', 'discarded'], value: true }], { expectedRevision: beforeDiscard, preserveViews: true });
        token = session.discardPending({ expectedRevision: beforeDiscard });
        await rejects(() => session.enqueue([], { expectedRevision: beforeDiscard }), 'RECORD_STALE_VIEW');
        check(session.status().pendingOperations === 0, 'explicit discard failed'); session.close();
        await rejects(() => session.flush(), 'RECORD_CLOSED');
        store.close();
        const reopenedStore = await openRecordGenerationStore({ databaseName: 'record-edit-queue' });
        const reopened = await openRecordEditSession(reopenedStore), read = await reopened.acquireRead();
        const persistedSettings = await read.snapshot.read(await read.snapshot.field(read.snapshot.root, 'settings'));
        check(persistedSettings.userName === 'saved-before-export' && !('discarded' in persistedSettings) && persistedSettings.synced === 1 && persistedSettings.afterSync === 2 && persistedSettings.synced2 === 3, 'reopen lost acknowledged edits or saved discarded edits');
        await read.release(); reopened.close(); reopenedStore.close();
        return { captured: true, messages: exported.conversations[0].messages.length, largeReads, stages };
    });
    assert.equal(result.captured, true); assert.equal(result.messages, 4); assert.equal(result.largeReads, 1, 'only the final export may read the original body');
    console.log('Record edit queue: capture, flush watermarks, stale views, quota retry, CAS conflict, cancelled waiters, committed cleanup retry and flushed export passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

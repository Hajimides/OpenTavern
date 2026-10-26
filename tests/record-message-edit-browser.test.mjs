import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { normalizeLegacyMessageHistory, legacyMessageHistorySource } from './helpers/legacy-message-history.mjs';
import { summaryMessageRevision, validSummaryCoverage } from '../src/prompt-phase2.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
const legacySource = legacyMessageHistorySource(['selectOrCreateUserVersion', 'syncActiveResponseVersion',
    'linkActiveRepliesToUserVersion', 'prepareUserEditRegeneration', 'invalidateSummariesForMessage', 'markStaleSummaries']);
function fixture() {
    const conv = normalizeLegacyMessageHistory({ id: 'chat', created: 1, updated: 2, custom: { untouched: true },
        _wiCache: { old: true }, _wiBudgetWarning: true, _wiTimedEffects: { old: true }, _lastRenderedVisibleCount: 8,
        messages: [
            { id: 'before-user', role: 'user', content: 'before' },
            { id: 'before-reply', role: 'assistant', content: 'before reply' },
            { id: 'user', role: 'user', content: 'original', userVersions: [{ id: 'u0', content: 'original', createdAt: 1 }, { id: 'u1', content: 'prior', createdAt: 2 }], activeUserVersion: 0 },
            { id: 'main', role: 'assistant', content: 'main reply', _temporary: 'omit from history', cot: 'thought', usage: { tokens: 3 } },
            { id: 'sys', role: 'system', content: 'system' },
            { id: 'second', role: 'assistant', stage: 'second', parentId: 'main', content: 'second reply', _temporary: true },
            { id: 'later-user', role: 'user', content: 'later' },
            { id: 'later-main', role: 'assistant', content: 'later reply' }
        ] }).result;
    conv.summaries = [0, 2, 3, 6].map(index => ({ id: 's-' + index, status: 'valid', text: 'summary', summaryVersion: 2,
        sourceMessages: [{ id: conv.messages[index].id, revision: summaryMessageRevision(conv.messages[index]) }] }));
    return conv;
}
function expected(input, options) {
    let sequence = 0;
    const runtime = { input: structuredClone(input), options, makeId: () => 'edit-' + ++sequence,
        Date: class extends Date { static now() { return 987654; } }, structuredClone,
        getValidSummaryCoverage: validSummaryCoverage };
    vm.createContext(runtime); vm.runInContext(legacySource, runtime);
    vm.runInContext(`
        var conv = input, msg = conv.messages[options.messageIndex], text = options.content.trim();
        if (msg.content !== text) {
            if (msg.role === 'user') {
                var userVersion = selectOrCreateUserVersion(conv, msg, text);
                if (options.mode !== 'regenerate') linkActiveRepliesToUserVersion(conv, msg, userVersion);
            } else { msg.content = text; msg.editedAt = Date.now(); }
            msg.summaryRevision = (Number(msg.summaryRevision) || 0) + 1;
            invalidateSummariesForMessage(conv, msg); conv.updated = Date.now();
            delete conv._wiCache; delete conv._wiBudgetWarning; delete conv._lastRenderedVisibleCount;
            if (options.mode === 'regenerate') {
                prepareUserEditRegeneration(conv, msg, options.messageIndex);
                markStaleSummaries(conv); delete conv._wiTimedEffects;
            } else if (msg.role === 'assistant') syncActiveResponseVersion(conv, msg);
        }
    `, runtime);
    return JSON.parse(JSON.stringify(runtime.input));
}
const cases = [];
function add(name, options, input = fixture()) { cases.push({ name, input, options, expected: expected(input, options) }); }
add('user-new', { messageIndex: 2, content: '  new user 😀\n"quoted"  ' });
add('user-existing', { messageIndex: 2, content: ' prior ' });
add('assistant-main', { messageIndex: 3, content: 'edited main' });
add('assistant-second', { messageIndex: 5, content: 'edited child' });
add('regenerate-later-turn', { messageIndex: 2, content: 'edited question', mode: 'regenerate', confirmTruncate: true });
const lastTurn = fixture(); lastTurn.messages.splice(6); lastTurn.summaries.pop();
add('regenerate-final-turn', { messageIndex: 2, content: 'final question', mode: 'regenerate' }, lastTurn);
const noReply = fixture(); noReply.messages.splice(3); noReply.summaries.splice(2);
add('regenerate-no-reply', { messageIndex: 2, content: 'question only', mode: 'regenerate' }, noReply);
add('unchanged-trimmed', { messageIndex: 2, content: ' original ' });
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
try {
    let page = await context.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const results = await page.evaluate(async cases => {
        const check = (value, message) => { if (!value) throw Error(message); };
        const rejects = async (fn, code) => {
            let error; try { await fn(); } catch (e) { error = e; }
            check(error && (error.code === code || error.name === code), 'Expected ' + code + ', got ' + (error?.code || error?.name)); return error;
        };
        const seed = () => ({ conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null, settings: {} });
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'message-edit', confirmedEmpty: true, createInitialSnapshot: seed,
            // Cancellation is triggered from IndexedDB requests, which cached reads skip.
            readCache: { lookupEntries: 0, chunkBytes: 0 } });
        async function install(input) {
            app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: input }], { expectedRevision: app.status().revision }); await app.flush();
        }
        async function readConversation() {
            const lease = await app.acquireRead();
            try { return await lease.snapshot.read(await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat')); }
            finally { await lease.release(); }
        }
        const results = [];
        for (const item of cases) {
            await install(item.input); let sequence = 0;
            const before = app.status(), old = await app.acquireRead();
            const change = await app.enqueueMessageEdit({ ...item.options, conversationKey: 'chat', now: 987654,
                makeId: () => 'edit-' + ++sequence, expectedRevision: before.revision });
            check(change.changed === (item.name !== 'unchanged-trimmed'), item.name + ': change status');
            check(app.status().head.generationId === before.head.generationId, 'Edit published before flush');
            await app.flush();
            const actual = await readConversation();
            const pinned = await old.snapshot.read(await old.snapshot.field(await old.snapshot.field(old.snapshot.root, 'conversations'), 'chat'));
            check(JSON.stringify(pinned) === JSON.stringify(item.input), item.name + ': pinned input changed');
            await old.release();
            if (!change.changed) check(app.status().revision.revision === before.revision.revision && app.status().head.generationId === before.head.generationId, 'No-op advanced revision/head');
            else {
                check(change.effects.regenerate === (item.options.mode === 'regenerate'), 'Wrong generation effect');
                await rejects(() => app.enqueueMessageEdit({ conversationKey: 'chat', messageIndex: 2, content: 'stale', expectedRevision: before.revision }), 'RECORD_STALE_VIEW');
            }
            results.push({ name: item.name, actual });
        }
        await install(cases[0].input);
        let revision = app.status().revision;
        const options = { conversationKey: 'chat', messageIndex: 2, content: 'change', now: 987654, expectedRevision: revision };
        const refusal = await rejects(() => app.enqueueMessageEdit({ ...options, mode: 'regenerate' }), 'RECORD_CONFIRM_REQUIRED');
        check(refusal.removedMessages === 4, 'Confirmation count includes system or omits later turn');
        check(app.status().revision.revision === revision.revision && app.status().pendingOperations === 0, 'Refused edit entered queue');
        const cancel = new AbortController(); cancel.abort();
        await rejects(() => app.enqueueMessageEdit({ ...options, signal: cancel.signal }), 'AbortError');
        await rejects(() => app.enqueueMessageEdit({ ...options, content: '  ' }), 'TypeError');
        await rejects(() => app.enqueueMessageEdit({ ...options, messageIndex: 99 }), 'RECORD_MISSING');
        await rejects(() => app.enqueueMessageEdit({ ...options, messageIndex: 3, mode: 'regenerate' }), 'TypeError');
        const unnormalized = structuredClone(cases[0].input); delete unnormalized.messages[3].responseVersions;
        await install(unnormalized);
        await rejects(() => app.enqueueMessageEdit({ ...options, expectedRevision: app.status().revision }), 'RECORD_NORMALIZATION_REQUIRED');
        check(app.status().pendingOperations === 0 && app.status().activeLeases === 0, 'Rejected plan leaked queue/lease');
        await install(cases[0].input);
        revision = app.status().revision;
        // Change the local revision while the first planner awaits its read lease.
        const pending = app.enqueueMessageEdit({ ...options, expectedRevision: revision });
        app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: revision });
        await rejects(() => pending, 'RECORD_STALE_VIEW');
        await app.flush();
        check((await readConversation()).messages[2].content === 'original', 'Stale planner overwrote concurrent edit');
        // Cancellation inside metadata IO must release its lease and queue nothing.
        const get = IDBObjectStore.prototype.get, midCancel = new AbortController();
        IDBObjectStore.prototype.get = function(...args) { if (this.name === 'entries') midCancel.abort(); return get.apply(this, args); };
        try { await rejects(() => app.enqueueMessageEdit({ ...options, expectedRevision: app.status().revision, signal: midCancel.signal }), 'AbortError'); }
        finally { IDBObjectStore.prototype.get = get; }
        check(app.status().activeLeases === 0 && app.status().pendingOperations === 0, 'Cancelled plan leaked work');
        // Failed pin release occurs before enqueue and is retryable without duplicating history.
        const del = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function(...args) { if (this.name === 'readers') throw Error('release fault'); return del.apply(this, args); };
        try { await rejects(() => app.enqueueMessageEdit({ ...options, expectedRevision: app.status().revision }), 'Error'); }
        finally { IDBObjectStore.prototype.delete = del; }
        check(app.status().pendingOperations === 0 && app.status().pendingLeaseReleases === 1, 'Failed release accepted edit or lost lease');
        check(await app.retryCleanup(), 'Cleanup not retryable');
        check(app.status().activeLeases === 0, 'Cleanup retained pin');
        // Once accepted, disk failure retries flush only, never the edit action.
        await app.enqueueMessageEdit({ ...options, expectedRevision: app.status().revision, makeId: () => 'retry-version' });
        const add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return add.apply(this, args); };
        try { await rejects(() => app.flush(), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.add = add; }
        check(app.status().pendingOperations > 0, 'Failed flush discarded accepted edit');
        await app.flush();
        const saved = await readConversation();
        check(saved.messages[2].userVersions.filter(v => v.id === 'retry-version').length === 1, 'Retry inserted duplicate user version');
        await app.close();
        return results;
    }, cases);
    for (let i = 0; i < cases.length; i++) assert.deepEqual(results[i].actual, cases[i].expected, cases[i].name);
    // A separate large fixture prevents full-history decoding from hiding in a small parity test.
    const large = await page.evaluate(async input => {
        const check = (value, message) => { if (!value) throw Error(message); };
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const body = 'large unchanged 😀'.repeat(120000);
        input.messages[3].content = body;
        input.messages[3].responseVersions[0].message.content = body;
        input.messages[3].attachments = [{ url: body }];
        input.messages[5].cot = body;
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'message-edit' });
        app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: input }], { expectedRevision: app.status().revision }); await app.flush();
        const raw = await request(indexedDB.open('message-edit'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const largeIds = new Set(keys.filter((key, index) => payloads[index].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && largeIds.has(key[0])) { largeReads++; throw Error('Edit decoded unchanged response history/attachments'); }
            return get.call(this, key);
        };
        try {
            await app.enqueueMessageEdit({ conversationKey: 'chat', messageIndex: 2, content: 'new question', mode: 'regenerate', confirmTruncate: true,
                expectedRevision: app.status().revision, now: 987654, makeId: () => 'large-version' });
            await app.flush();
        } finally { IDBObjectStore.prototype.get = get; }
        raw.close(); await app.close();
        return { largeReads, bodyLength: body.length };
    }, cases[0].input);
    assert.equal(large.largeReads, 0);
    await page.close(); page = await context.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const reopened = await page.evaluate(async () => {
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'message-edit' }), lease = await app.acquireRead();
        const conv = await lease.snapshot.read(await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat'), { maxBytes: 32 * 1024 * 1024 });
        await lease.release(); await app.close();
        return { count: conv.messages.length, user: conv.messages[2].content,
            pending: conv._pendingResponseRegeneration.messages.map(m => ({ id: m.id, length: m.content.length, cotLength: m.cot?.length })),
            attachmentLength: conv._pendingResponseRegeneration.messages[0].attachments[0].url.length,
            versionLength: conv._pendingResponseRegeneration.responseVersions[0].message.content.length };
    });
    assert.equal(reopened.count, 3); assert.equal(reopened.user, 'new question');
    assert.deepEqual(reopened.pending.map(m => m.id), ['main', 'second']);
    assert.equal(reopened.pending[0].length, large.bodyLength); assert.equal(reopened.pending[1].cotLength, large.bodyLength);
    assert.equal(reopened.attachmentLength, large.bodyLength); assert.equal(reopened.versionLength, large.bodyLength);
    console.log('Record message edits: eight legacy differential cases, confirmation, normalization, revision race, cancellation, release/quota retry, zero large-history reads and reopened pending recovery passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

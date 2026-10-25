import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { normalizeLegacyMessageHistory, legacyMessageHistorySource } from './helpers/legacy-message-history.mjs';
import { summaryMessageRevision, validSummaryCoverage } from '../src/prompt-phase2.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
const legacy = legacyMessageHistorySource(['syncActiveResponseVersion', 'getLinkedSecondStageIndexes', 'removeLinkedSecondStageMessages',
    'restoreResponseUserVersion', 'switchResponseVersion', 'invalidateSummariesForMessage', 'markStaleSummaries', 'invalidateConversationAfterUserEdit']);
function fixture() {
    const conv = normalizeLegacyMessageHistory({ id: 'chat', created: 1, updated: 2,
        _wiCache: { old: true }, _wiBudgetWarning: true, _wiTimedEffects: { old: true }, _lastRenderedVisibleCount: 6,
        messages: [
            { id: 'user', role: 'user', content: 'current user', userVersions: [
                { id: 'u0', content: 'prior user', createdAt: 1 }, { id: 'u1', content: 'current user', createdAt: 2 }], activeUserVersion: 1 },
            { id: 'main', role: 'assistant', content: 'current reply', cot: 'current thought', _temporary: 'omit', custom: 'current' },
            { id: 'second', role: 'assistant', stage: 'second', parentId: 'main', content: 'current second' },
            { id: 'system', role: 'system', content: 'system' },
            { id: 'later-user', role: 'user', content: 'later user' },
            { id: 'later-reply', role: 'assistant', content: 'later reply' }
        ] }).result;
    const nested = normalizeLegacyMessageHistory({ id: 'nested', updated: 3, messages: [
        { id: 'with-history', role: 'assistant', stage: 'second', content: 'nested second', attachments: [{ url: 'asset' }] }
    ] }).result.messages[0];
    conv.messages[1].responseVersions.push({ id: 'alternative', createdAt: 55, message: { id: 'wrong-old-id', role: 'assistant', stage: 'main',
        content: 'prior reply', cot: 'prior thought', custom: 'restored' },
        linkedMessages: [{ id: 'without-history', content: 'prior second', createdAt: 4 }, nested],
        userMessageId: 'user', userVersionId: 'u0', userContent: 'prior user' });
    conv.summaries = [0, 1, 4].map(i => ({ id: 'summary-' + i, text: 'summary', status: 'valid', summaryVersion: 2,
        sourceMessages: [{ id: conv.messages[i].id, revision: summaryMessageRevision(conv.messages[i]) }] }));
    return conv;
}
function expected(input, index, versionIndex) {
    let sequence = 0;
    const runtime = { input: structuredClone(input), index, versionIndex, state: { isGenerating: false },
        makeId: () => 'switch-' + ++sequence, Date: class extends Date { static now() { return 987654; } }, structuredClone,
        getValidSummaryCoverage: validSummaryCoverage, backupMutationBlocked: () => false,
        renderMessagesOnly() {}, renderConversationListOnly() {}, persistState() {} };
    vm.createContext(runtime); vm.runInContext(legacy, runtime);
    vm.runInContext(`function getActiveConv() { return input; }
        function openReplyHistory(index) { syncActiveResponseVersion(input, input.messages[index]); ensureResponseVersions(input, input.messages[index]); }
        switchResponseVersion(index, versionIndex);
        // The record transaction also fixes summaries whose source fingerprint
        // changed without a different user version index (for example editedAt).
        markStaleSummaries(input);
        delete input._wiCache; delete input._lastRenderedVisibleCount;
        if (input._wiBudgetWarning === false) delete input._wiBudgetWarning;
        if (input._wiTimedEffects && !Object.keys(input._wiTimedEffects).length) delete input._wiTimedEffects;
    `, runtime);
    return JSON.parse(JSON.stringify(runtime.input));
}
const cases = [];
function add(name, mutate = () => {}, index = 1) {
    const input = fixture(); mutate(input); cases.push({ name, input, index, expected: expected(input, index, 1) });
}
add('restore-linked-user-and-children');
add('legacy-no-user-link', c => { const v = c.messages[1].responseVersions[1]; delete v.userMessageId; delete v.userVersionId; delete v.userContent; });
add('same-user-version', c => { c.messages[1].responseVersions[1].userVersionId = 'u1'; });
add('fallback-to-preceding-user', c => { c.messages[1].responseVersions[1].userMessageId = 'missing'; });
add('recover-missing-user-version', c => { c.messages[1].responseVersions[1].userVersionId = 'lost-version'; });
add('missing-user-content', c => { const v = c.messages[1].responseVersions[1]; v.userVersionId = 'lost-version'; delete v.userContent; });
add('second-stage-switch', c => {
    c.messages[2].responseVersions.push({ id: 'second-alt', createdAt: 55, message: { role: 'assistant', stage: 'second', parentId: 'main', content: 'second older' },
        linkedMessages: [], userMessageId: 'user', userVersionId: 'u0', userContent: 'prior user' });
}, 2);
add('linked-child-before-parent', c => { const child = c.messages.splice(2, 1)[0]; c.messages.unshift(child); }, 2);
add('main-to-second-stage', c => { c.messages[1].responseVersions[1].message.stage = 'second'; });
add('legacy-child-string-history', c => {
    const child = c.messages[1].responseVersions[1].linkedMessages[0];
    child.responseVersions = ['old child body', { id: 'child-object', created: '42', obsolete: true, userVersionId: 123, userContent: 0,
        message: { content: 'child object', _temporary: 'drop' }, linkedMessages: [{ content: 'nested', responseVersions: 'invalid', activeResponseVersion: 'bad' }] }];
    child.activeResponseVersion = 'bad';
});
add('second-to-main-with-existing-child', c => {
    const main = c.messages[1]; main.stage = 'second'; main.parentId = 'missing-parent';
    main.responseVersions[0].message.stage = 'second';
});
add('no-user-in-conversation', c => { c.messages.splice(0, 1); c.messages.splice(3); c.summaries = []; }, 0);
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
try {
    let page = await context.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const results = await page.evaluate(async cases => {
        const check = (value, message) => { if (!value) throw Error(message); };
        const rejects = async (fn, code) => { let error; try { await fn(); } catch (e) { error = e; }
            check(error && (error.code === code || error.name === code), 'Expected ' + code + ', got ' + (error?.code || error?.name)); };
        const seed = () => ({ conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null, settings: {} });
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'response-switch', confirmedEmpty: true, createInitialSnapshot: seed });
        async function install(input) { app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: input }], { expectedRevision: app.status().revision }); await app.flush(); }
        async function read() {
            const lease = await app.acquireRead();
            try { return await lease.snapshot.read(await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat')); }
            finally { await lease.release(); }
        }
        const results = [];
        for (const item of cases) {
            await install(item.input); let sequence = 0;
            const old = app.status();
            const change = await app.enqueueResponseSwitch({ conversationKey: 'chat', messageIndex: item.index, versionIndex: 1, expectedRevision: old.revision,
                now: 987654, makeId: () => 'switch-' + ++sequence });
            check(change.changed && app.status().head.generationId === old.head.generationId, 'Switch published before flush');
            await app.flush(); const actual = await read();
            check(actual.messages[change.effects.messageIndex].id === item.input.messages[item.index].id, 'Effect index not adjusted after child splice');
            await rejects(() => app.enqueueResponseSwitch({ conversationKey: 'chat', messageIndex: item.index, versionIndex: 0, expectedRevision: old.revision }), 'RECORD_STALE_VIEW');
            results.push({ name: item.name, actual, effects: change.effects });
        }
        await install(cases[0].input);
        const options = { conversationKey: 'chat', messageIndex: 1, versionIndex: 1, expectedRevision: app.status().revision };
        const same = await app.enqueueResponseSwitch({ ...options, versionIndex: 0 });
        check(!same.changed && !app.status().pendingOperations, 'Same version enqueued mutation');
        await rejects(() => app.enqueueResponseSwitch({ ...options, versionIndex: 90 }), 'RangeError');
        await rejects(() => app.enqueueResponseSwitch({ ...options, messageIndex: 0 }), 'RECORD_NORMALIZATION_REQUIRED');
        const cancel = new AbortController(); cancel.abort();
        await rejects(() => app.enqueueResponseSwitch({ ...options, signal: cancel.signal }), 'AbortError');
        const pending = app.enqueueResponseSwitch(options);
        app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: options.expectedRevision });
        await rejects(() => pending, 'RECORD_STALE_VIEW'); await app.flush();
        check((await read()).messages[1].content === 'current reply', 'Stale switch changed reply');
        // A valid switch in both directions must retain each version and the old children.
        await app.enqueueResponseSwitch({ ...options, expectedRevision: app.status().revision, now: 987654 }); await app.flush();
        await app.enqueueResponseSwitch({ ...options, versionIndex: 0, expectedRevision: app.status().revision, now: 987655 }); await app.flush();
        const restored = await read();
        check(restored.messages[0].content === 'current user' && restored.messages[1].content === 'current reply' && restored.messages[2].id === 'second', 'Round trip lost original input/reply/second stage');
        check(restored.messages[1].responseVersions.length === 2, 'Round trip added duplicate versions');
        const malformed = structuredClone(cases[0].input);
        malformed.messages[1].responseVersions[1].linkedMessages[0].responseVersions = [{ message: ['not prepared'] }];
        await install(malformed);
        await rejects(() => app.enqueueResponseSwitch({ ...options, expectedRevision: app.status().revision }), 'RECORD_NORMALIZATION_REQUIRED');
        check(!app.status().pendingOperations && !app.status().activeLeases, 'Malformed nested history left an accepted batch/lease');
        await app.close(); return results;
    }, cases);
    for (let i = 0; i < cases.length; i++) assert.deepEqual(results[i].actual, cases[i].expected, cases[i].name);
    const large = await page.evaluate(async input => {
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const body = 'version payload 😀'.repeat(120000);
        input.messages[1].content = body + ' current'; input.messages[1].attachments = [{ url: body }];
        input.messages[1].responseVersions[1].message.content = body + ' selected';
        input.messages[1].responseVersions[1].linkedMessages[0].content = body + ' second';
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'response-switch-large', confirmedEmpty: true,
            createInitialSnapshot: () => ({ conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null, settings: {} }) });
        app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: input }], { expectedRevision: app.status().revision }); await app.flush();
        const raw = await request(indexedDB.open('response-switch-large'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const ids = new Set(keys.filter((key, i) => payloads[i].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && ids.has(key[0])) { largeReads++; throw Error('Switch decoded large unchanged body'); }
            return get.call(this, key);
        };
        try { await app.enqueueResponseSwitch({ conversationKey: 'chat', messageIndex: 1, versionIndex: 1, expectedRevision: app.status().revision }); await app.flush(); }
        finally { IDBObjectStore.prototype.get = get; }
        raw.close(); await app.close(); return { largeReads, bodyLength: body.length };
    }, cases[0].input);
    assert.equal(large.largeReads, 0);
    await page.close(); page = await context.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const resumed = await page.evaluate(async () => {
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'response-switch-large' }), lease = await app.acquireRead();
        const conv = await lease.snapshot.read(await lease.snapshot.field(await lease.snapshot.field(lease.snapshot.root, 'conversations'), 'chat'), { maxBytes: 32 * 1024 * 1024 });
        await lease.release(); await app.close();
        return { count: conv.messages.length, user: conv.messages[0].content, bodyLength: conv.messages[1].content.length,
            oldLength: conv.messages[1].responseVersions[0].message.content.length,
            attachmentLength: conv.messages[1].responseVersions[0].message.attachments[0].url.length,
            secondLength: conv.messages[2].content.length, secondHistoryLength: conv.messages[2].responseVersions[0].message.content.length };
    });
    assert.equal(resumed.count, 7); assert.equal(resumed.user, 'prior user');
    assert.equal(resumed.bodyLength, large.bodyLength + ' selected'.length); assert.equal(resumed.oldLength, large.bodyLength + ' current'.length);
    assert.equal(resumed.attachmentLength, large.bodyLength); assert.equal(resumed.secondLength, large.bodyLength + ' second'.length);
    assert.equal(resumed.secondHistoryLength, resumed.secondLength);
    console.log('Record response switch: twelve legacy mutation cases plus full summary revalidation, round trip, metadata revision guards, zero large payload reads and reopened bodies/versions/attachments passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

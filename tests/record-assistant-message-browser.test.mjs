import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { legacyMessageHistorySource } from './helpers/legacy-message-history.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(html.slice(start)); assert.ok(end, name);
    return html.slice(start, start + end.index + end[0].length);
}
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' +
    html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL =')) + '\nvar MVU_CHECKPOINT_INTERVAL = 100;\n';
const common = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState', 'getActiveMvuMessageContent',
    'getActiveMvuManualData', 'getActiveMvuSwipeIndex', 'calculateMvuSnapshotAt', 'invalidateMvuRuntime', 'emitMvuUpdateEvents', 'toMvuEventCommand',
    'finalizeUsageMeta', 'initializeMvuConversation', 'ensureMvuConversation', 'collectMvuWorldBookEntries', 'getConversationCharacters',
    'passesConversationCharacterFilter', 'passesCharacterFilter', 'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId',
    'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'getGroupMembers', 'isGroupChat', 'getCharacterTavernHelperScriptRecords',
    'getCharacterTavernHelperVariables', 'seedConversationTavernHelperVariables', 'isHostProtocolTavernHelperScript', 'tavernHelperScriptHasRemoteImport',
    'tavernHelperScriptDedupeKey', 'getMvuDataForMessage'];
const legacyScript = interpreter + [...common, 'finishAssistantMessage', 'updateMvuForAppendedMessage', 'emitMvuEventsForContent', 'attachStreamGeneration',
    'messageHasStreamGeneration'].map(extract).join('\n') + '\n' + legacyMessageHistorySource(['syncActiveResponseVersion']);
const recordScript = interpreter + [...common, 'enqueueRecordMvuInitialization', 'enqueueRecordAssistantMessage', 'completeRecordAssistantMessage'].map(extract).join('\n');
const patch = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
const version = (id, content, extra = {}) => ({ id, createdAt: 5, message: { role: 'assistant', content, id: 'a1', stage: 'main' }, linkedMessages: [], ...extra });
function fixture() {
    const helper = { tavern_helper: { variables: { seeded: 'from card', kept: 'card value' } } };
    return { settings: { userName: 'Reader' }, characters: {}, worldBooks: {}, worldBookOrder: [], conversationOrder: ['chat'], activeConvId: 'chat',
        conversations: { chat: { id: 'chat', title: 'T', updated: 1, character: { name: 'Alpha', extensions: helper }, stLocalVars: { kept: 'chat value' },
            mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 7 } } },
            messages: [
                { id: 'u1', role: 'user', content: 'question', createdAt: 2, userVersions: [{ id: 'uv0', content: 'older', createdAt: 1 }, { id: 'uv1', content: 'question', createdAt: 2 }], activeUserVersion: 1 },
                { id: 'a1', role: 'assistant', content: 'first ' + patch(1), stage: 'main', createdAt: 3, _streamGenerationId: 'g0',
                    responseVersions: [version('rv1', 'first')], activeResponseVersion: 0 },
                { id: 's1', role: 'assistant', content: 'options', stage: 'second', parentId: 'a1', createdAt: 4, _private: 1,
                    responseVersions: [{ id: 'sv1', createdAt: 4, message: { role: 'assistant', content: 'options', id: 's1', stage: 'second', parentId: 'a1' }, linkedMessages: [] }],
                    activeResponseVersion: 0 },
                { id: 'u2', role: 'user', content: 'next', createdAt: 6, userVersions: [{ id: 'uv2', content: 'next', createdAt: 6 }], activeUserVersion: 0 }] } } };
}
const chat = f => f.conversations.chat;
const scenarios = [
    ['main', () => {}, { content: 'reply ' + patch(4) }],
    ['main-extras', () => {}, { content: 'reply', cot: 'thinking', usage: { promptTokens: 10, completionTokens: 20, durationMs: 4000 }, generationId: 'g1', incomplete: true }],
    ['incomplete-cot-only', () => {}, { content: '', cot: 'only thoughts', incomplete: true }],
    ['speaker', f => { chat(f).group = { members: [{ character: { name: 'Alpha' } }, { character: { name: 'Beta' } }] }; }, { content: 'hi', speaker: 'Beta' }],
    ['pending-main', f => { chat(f)._pendingResponseRegeneration = { stage: 'main', targetId: 'a9', responseVersions: [version('p1', 'old one'), version('p2', 'old two')] }; },
        { content: 'regenerated ' + patch(2), pending: true }],
    ['pending-with-children', f => { chat(f)._pendingResponseRegeneration = { stage: 'main', targetId: 'a1', responseVersions: [version('p1', 'old')] }; },
        { content: 'regenerated', pending: true }],
    ['pending-stage-mismatch', f => { chat(f)._pendingResponseRegeneration = { stage: 'second', targetId: 's9', responseVersions: [] }; }, { content: 'main' }],
    ['second-stage', f => { chat(f).messages.splice(3, 1); }, { content: 'new options', stage: 'second', parentId: 'a1' }],
    ['second-pending', f => { chat(f).messages.splice(3, 1); chat(f)._pendingResponseRegeneration = { stage: 'second', targetId: 's1', responseVersions: 'bad' }; },
        { content: 'redo options', stage: 'second', parentId: 'a1', pending: true }],
    ['second-parent-missing', () => {}, { content: 'orphan', stage: 'second', parentId: 'missing' }],
    ['empty-user-content', f => { chat(f).messages[3].content = ''; }, { content: 'x' }],
    ['no-user', f => { chat(f).messages = chat(f).messages.filter(m => m.role !== 'user'); }, { content: 'x' }],
    ['no-mvu', f => { delete chat(f).mvu; }, { content: 'plain reply' }],
    ['no-mvu-markers', f => { delete chat(f).mvu; }, { content: 'starts <UpdateVariable>_.set("score", 9);</UpdateVariable>', init: true }],
    ['no-seed-needed', f => { delete chat(f).character.extensions; }, { content: patch(1) }]
];
function legacy(input, options) {
    const conv = input.conversations.chat, events = [];
    let ids = 0, clock = 1000;
    const runtime = { state: input, console, JSON, structuredClone, Date: class extends Date { static now() { return clock++; } }, makeId: () => 'id-' + ++ids,
        getStreamUiSnapshotForConv: () => options.generationId ? { generationId: options.generationId } : null, clearStreamingDraft() {},
        appendFinalAssistantMessage() {}, renderTokenBar() {}, getActiveConv: () => conv,
        frontendEventNames: { MESSAGE_RECEIVED: 'MESSAGE_RECEIVED' }, emitTavernEvent: (name, detail) => { events.push([name, JSON.parse(JSON.stringify(detail))]); return true; } };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    const usage = options.usage ? runtime.finalizeUsageMeta(options.usage, options.usage.durationMs) : undefined;
    runtime.finishAssistantMessage(conv, options.content, options.speaker || null, options.stage || 'main', options.parentId || null, options.cot || '', usage, options.incomplete);
    return JSON.parse(JSON.stringify({ conv, events }));
}
const cases = scenarios.map(([name, configure, options]) => {
    const input = fixture(); configure(input);
    return { name, input, options, expected: legacy(structuredClone(input), options) };
});
const page = '<!doctype html><script>' + bundle + '\n' + recordScript.replace(/<\/script/gi, '<\\/script') + '\nvar frontendEventNames = { MESSAGE_RECEIVED: "MESSAGE_RECEIVED" };</script>';
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 6000) + '\n' + String(JSON.stringify(b)).slice(0, 6000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        for (const key of ['state', 'getActiveConv', 'makeId', 'persistState', 'finishAssistantMessage', 'syncActiveResponseVersion', 'ensureResponseVersions']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit completion dependency: ' + key); } });
        }
        const events = []; window.emitTavernEvent = (name, detail) => { events.push([name, JSON.parse(JSON.stringify(detail))]); return true; };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-assistant-message', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot;
            const value = await snapshot.read(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat'), { maxBytes: 16 * 1024 * 1024 });
            await lease.release(); return value;
        }
        function request(item) {
            const o = item.options, pending = !!o.pending;
            return { conversationKey: 'chat', expectedRevision: app.status().revision, content: o.content, cot: o.cot || '', speaker: o.speaker || null,
                stage: o.stage || 'main', parentId: o.parentId || null, usageMeta: o.usage, incomplete: !!o.incomplete, generationId: o.generationId || null,
                messageId: 'id-1', versionId: pending ? 'id-1' : 'id-2', createdAt: 1000, versionCreatedAt: 1001, updatedAt: pending ? 1002 : o.init ? 1002 : 1001 };
        }
        for (const item of cases) {
            await install(item.input); events.length = 0;
            const change = await enqueueRecordAssistantMessage(app, request(item));
            await app.flush();
            await completeRecordAssistantMessage(app, change, { mvuInitialization: { now: 1001 } });
            equal(await stored(), item.expected.conv, 'Conversation mismatch ' + item.name);
            equal(events, item.expected.events, 'Event mismatch ' + item.name);
        }
        await install(cases[0].input);
        const before = app.status().revision;
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'updated'], value: 5 }], { expectedRevision: before }); await app.flush();
        await rejects(() => enqueueRecordAssistantMessage(app, { ...request(cases[0]), expectedRevision: before }), 'RECORD_STALE_VIEW');
        await rejects(() => enqueueRecordAssistantMessage(app, { ...request(cases[0]), content: '' }), 'TypeError');
        await rejects(() => enqueueRecordAssistantMessage(app, { ...request(cases[0]), stage: null }), 'TypeError');
        await rejects(() => enqueueRecordAssistantMessage(app, { ...request(cases[0]), maxScan: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => enqueueRecordAssistantMessage(app, { ...request(cases[0]), maxStateBytes: 8 }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => enqueueRecordAssistantMessage(app, { ...request(cases[0]), signal: cancelled.signal }), 'AbortError');
        check((await stored()).messages.length === cases[0].input.conversations.chat.messages.length && !app.status().pendingBatches, 'Failed completion wrote storage');
        check(app.status().activeLeases === 0, 'Completion leaked leases'); await app.close();
        return { cases: cases.length };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record assistant message:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

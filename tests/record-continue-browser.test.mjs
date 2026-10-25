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
    'tavernHelperScriptDedupeKey', 'getMvuDataForMessage', 'rebuildMvuSnapshots', 'emitMvuEventsForContent', 'attachStreamGeneration', 'messageHasStreamGeneration'];

const legacyScript = interpreter + [...common, 'continueMessage', 'shouldShowContinueButton', 'isLastMainAssistantMessage', 'findLastMainAssistantMessage', 'isMessageHiddenForContinue',
    'getMessageSpeakerCharacter', 'removeLinkedSecondStageMessages', 'getLinkedSecondStageIndexes', 'salvagePartialAssistantOnError'].map(extract).join('\n') +
    '\n' + legacyMessageHistorySource(['syncActiveResponseVersion']);
const recordScript = interpreter + [...common, 'enqueueRecordMvuInitialization', 'enqueueRecordContinue', 'readRecordMvuEventStates', 'completeRecordContinue'].map(extract).join('\n');
const patch = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
const rv = (id, owner, content) => ({ id, createdAt: 5, message: { role: 'assistant', content, id: owner, stage: 'main' }, linkedMessages: [] });
function fixture() {
    return { settings: { userName: 'Reader', twoStageEnabled: false }, characters: { zed: { name: 'Zed', description: 'library card' } }, worldBooks: {}, worldBookOrder: [],
        conversationOrder: ['chat'], activeConvId: 'chat',
        conversations: { chat: { id: 'chat', title: 'T', updated: 1, character: { name: 'Alpha' },
            mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 50 } } },
            messages: [
                { id: 'u1', role: 'user', content: 'question', createdAt: 2, userVersions: [{ id: 'uv1', content: 'question', createdAt: 2 }], activeUserVersion: 0 },
                { id: 'a1', role: 'assistant', content: 'start ' + patch(1), stage: 'main', speaker: 'Beta', createdAt: 3, _streamGenerationId: 'g0',
                    responseVersions: [rv('rv0', 'a1', 'older'), rv('rv1', 'a1', 'stale')], activeResponseVersion: 1 },
                { id: 's1', role: 'assistant', content: 'options', stage: 'second', parentId: 'a1', createdAt: 4,
                    responseVersions: [{ id: 'sv1', createdAt: 4, message: { role: 'assistant', content: 'options', id: 's1', stage: 'second', parentId: 'a1' }, linkedMessages: [] }],
                    activeResponseVersion: 0 }] } } };
}
const chat = f => f.conversations.chat;
const group = (f, speaker) => { chat(f).group = { members: [{ order: 2, character: { name: 'Alpha' } }, { order: 1, character: { name: 'Beta' } }] }; chat(f).messages[1].speaker = speaker; };
const scenarios = [
    ['complete', () => {}, { outcome: 'complete', text: ' more ' + patch(2) }],
    ['complete-extras', f => { chat(f).messages[1].incomplete = true; }, { outcome: 'complete', text: ' tail', cot: 'thought', usage: { promptTokens: 3, completionTokens: 4, durationMs: 2000 }, generationId: 'g1' }],
    ['complete-empty', () => {}, { outcome: 'complete', text: '' }],
    ['complete-two-stage', f => { f.settings.twoStageEnabled = true; }, { outcome: 'complete', text: ' two stage' }],
    ['failed', f => { chat(f).messages[1].incomplete = true; chat(f).messages[1].cot = 'kept'; }, { outcome: 'failed' }],
    ['failed-two-stage-reorder', f => { f.settings.twoStageEnabled = true;
        chat(f).messages.splice(1, 0, { id: 's0', role: 'assistant', content: 'early child', stage: 'second', parentId: 'a1', createdAt: 2,
            responseVersions: [{ id: 'sv0', createdAt: 2, message: { role: 'assistant', content: 'early child', id: 's0', stage: 'second', parentId: 'a1' }, linkedMessages: [] }], activeResponseVersion: 0 }); },
        { outcome: 'failed', index: 2 }],
    ['salvaged-two-stage', f => { f.settings.twoStageEnabled = true; }, { outcome: 'salvaged', partial: ' partial', cot: 'partial cot', generationId: 'g2' }],
    ['group-speaker', f => group(f, 'beta'), { outcome: 'complete', text: ' g' }],
    ['group-library', f => group(f, 'Zed'), { outcome: 'failed' }],
    ['group-fallback', f => group(f, 'Nobody'), { outcome: 'complete', text: ' g' }],
    ['no-mvu-markers', f => { delete chat(f).mvu; chat(f).messages[1].content = 'plain start'; }, { outcome: 'complete', text: ' <UpdateVariable>_.set("score", 3);</UpdateVariable>', init: true }],
    ['no-mvu-marked-history', f => { delete chat(f).mvu; }, { outcome: 'complete', text: ' plain', init: true }],
    ['no-mvu-plain', f => { delete chat(f).mvu; chat(f).messages[1].content = 'plain start'; }, { outcome: 'complete', text: ' plain' }],
    ['empty-user-content', f => { chat(f).messages[0].content = ''; }, { outcome: 'complete', text: ' x' }],
    ['stale-hide-flag', f => { chat(f)._continueHideMsgId = 'old'; }, { outcome: 'salvaged', partial: ' p' }],
    ['hidden-target', f => { chat(f).messages.splice(2, 0, { id: 'a0', role: 'assistant', content: 'hidden', stage: 'main', createdAt: 3, responseVersions: [rv('rv9', 'a0', 'h')], activeResponseVersion: 0 }); chat(f)._continueHideMsgId = 'a0'; }, { outcome: 'failed' }]
];
function legacy(input, options) {
    const conv = input.conversations.chat, events = [], calls = [];
    let ids = 0, clock = 1000, callbacks, snapshot = null;
    const runtime = { state: Object.assign(input, { isGenerating: false }), console, JSON, structuredClone, Date: class extends Date { static now() { return clock++; } },
        makeId: () => 'id-' + ++ids, getActiveConv: () => conv, backupMutationBlocked: () => false, presetCommitInProgress: () => false,
        beginChatGenerationTurn: () => ({}), completeGenerationTurn() {}, endChatGenerationTurn() {}, renderMessagesOnly() {}, renderConversationListOnly() {},
        persistState() { calls.push('persist'); }, getMessageSenderName: () => 'label', updateStreamingBubble() {}, preparePromptAssembly: () => ({ messages: [] }),
        streamChatWithMessages(messages, onToken, onComplete, onError) { callbacks = { onComplete, onError }; },
        getStreamUiSnapshotForConv: () => snapshot, clearStreamingDraft() {}, clearStreamingMessageDom() {}, reportChatRequestError() {}, appStore: { notify() {} },
        runSecondStageGeneration: msg => calls.push(['second', msg.id]), updateInputState() {}, isWebLLMBackend: () => false,
        frontendEventNames: { MESSAGE_UPDATED: 'MESSAGE_UPDATED' }, emitTavernEvent: (name, detail) => { events.push([name, JSON.parse(JSON.stringify(detail))]); return true; } };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    const index = options.index ?? 1, original = conv.messages[index].content;
    runtime.continueMessage(index);
    if (options.outcome === 'complete') {
        snapshot = options.generationId ? { generationId: options.generationId } : null;
        callbacks.onComplete(options.text, options.cot || '', options.usage);
    } else if (options.outcome === 'salvaged') {
        snapshot = { content: original + options.partial, cot: options.cot || '', options: { continueMsgId: conv.messages[index].id }, generationId: options.generationId };
        callbacks.onError(new Error('x'));
    } else callbacks.onError(new Error('x'));
    return JSON.parse(JSON.stringify({ conv, events, calls, original, clock }));
}
const cases = scenarios.map(([name, configure, options]) => {
    const input = fixture(); configure(input);
    return { name, input, options, expected: legacy(structuredClone(input), options) };
});
const page = '<!doctype html><script>' + bundle + '\n' + recordScript.replace(/<\/script/gi, '<\\/script') + '\nvar frontendEventNames = { MESSAGE_UPDATED: "MESSAGE_UPDATED" };</script>';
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
        for (const key of ['state', 'getActiveConv', 'makeId', 'persistState', 'continueMessage', 'getMessageSpeakerCharacter']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit continuation dependency: ' + key); } });
        }
        const events = []; window.emitTavernEvent = (name, detail) => { events.push([name, JSON.parse(JSON.stringify(detail))]); return true; };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-continue', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot;
            const value = await snapshot.read(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat'), { maxBytes: 16 * 1024 * 1024 });
            await lease.release(); return value;
        }
        const request = item => { const o = item.options; return { conversationKey: 'chat', messageIndex: o.index ?? 1, expectedRevision: app.status().revision,
            outcome: o.outcome, text: o.outcome === 'salvaged' ? item.expected.original + o.partial : o.text || '', cot: o.cot || '', usageMeta: o.usage,
            generationId: o.generationId || null, twoStageEnabled: !!item.input.settings.twoStageEnabled, versionId: 'id-1', startedAt: 1000, updatedAt: o.init ? 1002 : 1001 }; };
        for (const item of cases) {
            await install(item.input); events.length = 0;
            const change = await enqueueRecordContinue(app, request(item));
            await app.flush();
            const second = await completeRecordContinue(app, change, { mvuInitialization: { now: 1001 } });
            equal(await stored(), item.expected.conv, 'Conversation mismatch ' + item.name);
            equal(events, item.expected.events, 'Event mismatch ' + item.name);
            const legacySecond = item.expected.calls.find(call => Array.isArray(call));
            check(JSON.stringify(second && ['second', second.messageId]) === JSON.stringify(legacySecond || null), 'Second stage mismatch ' + item.name);
        }
        await install(cases[0].input);
        await rejects(() => enqueueRecordContinue(app, { ...request(cases[0]), messageIndex: 0 }), 'RECORD_MUTATION_BLOCKED');
        await rejects(() => enqueueRecordContinue(app, { ...request(cases[0]), messageIndex: 2 }), 'RECORD_MUTATION_BLOCKED');
        await rejects(() => enqueueRecordContinue(app, { ...request(cases[0]), outcome: 'salvaged', text: 'short' }), 'TypeError');
        await rejects(() => enqueueRecordContinue(app, { ...request(cases[0]), maxScan: 1 }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => enqueueRecordContinue(app, { ...request(cases[0]), signal: cancelled.signal }), 'AbortError');
        check(app.status().activeLeases === 0, 'Continuation leaked leases'); await app.close();
        return { cases: cases.length };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record continue:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

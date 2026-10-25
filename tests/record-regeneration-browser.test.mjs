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
    'tavernHelperScriptDedupeKey', 'getMvuDataForMessage', 'rebuildMvuSnapshots'];

const legacyScript = interpreter + [...common, 'regenerateMessage', 'prepareResponseRegeneration', 'restoreFailedResponseRegeneration',
    'removeLinkedSecondStageMessages', 'getLinkedSecondStageIndexes', 'findAvailableGroupSpeaker', 'setActiveGroupSpeaker', 'getActiveGroupSpeaker',
    'parseGroupMention'].map(extract).join('\n') + '\n' + legacyMessageHistorySource(['syncActiveResponseVersion']);
const recordScript = interpreter + [...common, 'enqueueRecordRegeneration', 'enqueueRecordRegenerationRestore'].map(extract).join('\n');
const patch = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
const rv = (id, owner, content, extra = {}) => ({ id, createdAt: 5, message: { role: 'assistant', content, id: owner, stage: 'main' }, linkedMessages: [], ...extra });
function fixture() {
    return { settings: { userName: 'Reader' }, characters: {}, worldBooks: {}, worldBookOrder: [], conversationOrder: ['chat'], activeConvId: 'chat',
        conversations: { chat: { id: 'chat', title: 'T', updated: 1, character: { name: 'Alpha' },
            mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 50 } } },
            messages: [
                { id: 'u1', role: 'user', content: 'question', createdAt: 2, userVersions: [{ id: 'uv1', content: 'question', createdAt: 2 }], activeUserVersion: 0 },
                { id: 'a1', role: 'assistant', content: 'first ' + patch(1), stage: 'main', speaker: 'Beta', createdAt: 3, _streamGenerationId: 'g0', cot: 'c',
                    responseVersions: [rv('rv0', 'a1', 'older'), rv('rv1', 'a1', 'stale snapshot')], activeResponseVersion: 1 },
                { id: 's1', role: 'assistant', content: 'options', stage: 'second', parentId: 'a1', createdAt: 4,
                    responseVersions: [{ id: 'sv1', createdAt: 4, message: { role: 'assistant', content: 'old options', id: 's1', stage: 'second', parentId: 'a1' }, linkedMessages: [] }],
                    activeResponseVersion: 0 },
                { id: 'u2', role: 'user', content: 'next @alpha', createdAt: 6, userVersions: [{ id: 'uv2', content: 'next @alpha', createdAt: 6 }], activeUserVersion: 0 },
                { id: 'a2', role: 'assistant', content: 'second ' + patch(2), stage: 'main', speaker: 'Alpha', createdAt: 7, responseVersions: [rv('rv2', 'a2', 'second')], activeResponseVersion: 0 }] } } };
}
const chat = f => f.conversations.chat;
function group(f, extra = {}) {
    chat(f).group = { activeSpeakerName: 'Beta', members: [{ order: 2, character: { name: 'Alpha' } }, { order: 1, character: { name: 'Beta' } },
        { order: 3, muted: true, character: { name: 'Gamma' } }], ...extra };
}
const scenarios = [
    ['last-main', () => {}, 4], ['earlier-main-blocked', () => {}, 1],
    ['earlier-main-success', f => { chat(f).messages.splice(4, 1); }, 1],
    ['noncontiguous-child-blocked', f => { const s = chat(f).messages.splice(2, 1)[0]; chat(f).messages.splice(3, 0, s); }, 1],
    ['second-stage', f => { chat(f).messages.splice(3, 2); }, 2],
    ['group-original', f => { group(f); chat(f).messages.splice(4, 1); }, 1],
    ['group-mention', f => { group(f); chat(f).messages.splice(4, 1); delete chat(f).messages[1].speaker; }, 1],
    ['group-stored', f => { group(f); chat(f).messages[3].content = 'next'; chat(f).messages.splice(4, 1); delete chat(f).messages[1].speaker; }, 1],
    ['group-history', f => { group(f, { activeSpeakerName: '' }); chat(f).messages[3].content = 'x'; chat(f).messages[4].speaker = 'Beta'; chat(f).messages.push({ id: 'u3', role: 'user', content: 'y', createdAt: 8, userVersions: [{ id: 'uv3', content: 'y', createdAt: 8 }], activeUserVersion: 0 }, { id: 'a3', role: 'assistant', content: 'z', stage: 'main', speaker: 'Gamma', createdAt: 9, responseVersions: [rv('rv3', 'a3', 'z')], activeResponseVersion: 0 }); }, 6],
    ['no-mvu', f => { delete chat(f).mvu; }, 4], ['only-reply', f => { chat(f).messages = [chat(f).messages[4]]; }, 0]
];
function legacy(input, index) {
    const conv = input.conversations.chat, calls = [];
    let clock = 1000;
    const runtime = { state: Object.assign(input, { isGenerating: false }), console, JSON, structuredClone, Date: class extends Date { static now() { return clock++; } },
        makeId: () => { throw Error('Unexpected id'); }, getActiveConv: () => conv, backupMutationBlocked: () => false, presetCommitInProgress: () => false,
        persistState() {}, renderMessagesOnly() {}, renderConversationListOnly() {}, beginChatGenerationTurn: () => ({}), completeGenerationTurn() {},
        runSecondStageGeneration: parent => calls.push(['second', parent.id]), streamChat: (a, b, c, type) => calls.push(['stream', type]),
        updateInputState() {}, isWebLLMBackend: () => false, emitTavernEvent() {} };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    runtime.regenerateMessage(index);
    const started = JSON.parse(JSON.stringify({ conv, calls, clock }));
    runtime.restoreFailedResponseRegeneration(conv);
    return { started, restored: JSON.parse(JSON.stringify({ conv, clock })) };
}
const cases = scenarios.map(([name, configure, index]) => {
    const input = fixture(); configure(input);
    return { name, input, index, expected: legacy(structuredClone(input), index) };
});
const page = '<!doctype html><script>' + bundle + '\n' + recordScript.replace(/<\/script/gi, '<\\/script') + '</script>';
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
        for (const key of ['state', 'getActiveConv', 'makeId', 'persistState', 'prepareResponseRegeneration', 'setActiveGroupSpeaker']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit regeneration dependency: ' + key); } });
        }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-regeneration', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot;
            const value = await snapshot.read(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat'), { maxBytes: 16 * 1024 * 1024 });
            await lease.release(); return value;
        }
        for (const item of cases) {
            await install(item.input);
            const change = await enqueueRecordRegeneration(app, { conversationKey: 'chat', messageIndex: item.index, expectedRevision: app.status().revision,
                now: item.expected.started.clock - 1 });
            await app.flush();
            equal(await stored(), item.expected.started.conv, 'Regeneration mismatch ' + item.name);
            const call = item.expected.started.calls[0];
            check(change.effects.blocked === !call && (!call || call[0] === (change.effects.stage === 'second' ? 'second' : 'stream')) &&
                (!call || call[0] !== 'second' || call[1] === change.effects.parentId), 'Follow-up mismatch ' + item.name + JSON.stringify([call, change.effects]));
            const restore = await enqueueRecordRegenerationRestore(app, { conversationKey: 'chat', expectedRevision: app.status().revision,
                now: item.expected.restored.clock - 1 });
            await app.flush();
            const expected = item.expected.restored.clock === item.expected.started.clock ? item.expected.started.conv : item.expected.restored.conv;
            check(restore.changed === (item.expected.restored.clock !== item.expected.started.clock), 'Restore change flag mismatch ' + item.name);
            equal(await stored(), expected, 'Restore mismatch ' + item.name);
        }
        await install(cases[0].input);
        await rejects(() => enqueueRecordRegeneration(app, { conversationKey: 'chat', messageIndex: 0, expectedRevision: app.status().revision, now: 1 }), 'RECORD_MUTATION_BLOCKED');
        await rejects(() => enqueueRecordRegeneration(app, { conversationKey: 'chat', messageIndex: 99, expectedRevision: app.status().revision, now: 1 }), 'RECORD_MISSING');
        await rejects(() => enqueueRecordRegeneration(app, { conversationKey: 'chat', messageIndex: 4, expectedRevision: app.status().revision, now: 1, maxScan: 1 }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => enqueueRecordRegeneration(app, { conversationKey: 'chat', messageIndex: 4, expectedRevision: app.status().revision, now: 1, signal: cancelled.signal }), 'AbortError');
        check(app.status().activeLeases === 0, 'Regeneration leaked leases'); await app.close();
        return { cases: cases.length };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record regeneration:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

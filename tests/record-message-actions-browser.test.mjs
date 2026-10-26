import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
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

const legacyScript = interpreter + [...common, 'toggleMessageFavorite', 'isMessageFavorited', 'setMessageFavorited', 'getMessageFavoriteId',
    'ensureConversationFavorites', 'ensureMessageIdentity', 'switchGreetingSwipe', 'invalidateSummariesForMessage'].map(extract).join('\n');
const recordScript = interpreter + [...common, 'enqueueRecordGreetingSwipe', 'completeRecordGreetingSwipe'].map(extract).join('\n');
const initvar = value => '<initvar>' + JSON.stringify({ stat_data: value }) + '</initvar>';
function fixture() {
    return { settings: { userName: 'Reader', globalWorldBookIds: [] }, characters: {}, worldBookOrder: ['lore'], conversationOrder: ['chat'], activeConvId: 'chat',
        worldBooks: { lore: { name: 'Lore', entries: { a: { uid: 'a', comment: '[initvar] base', content: initvar({ base: 1 }) }, b: { uid: 'b', comment: 'other', content: 'plain' } } } },
        conversations: { chat: { id: 'chat', title: 'T', updated: 1, worldBookIds: ['lore'], character: { name: 'Alpha' }, favoriteMessageIds: ['m1', 'm1', '', 'gone'],
            mvu: { version: 1, initial: { stat_data: { base: 0 } }, current: { stat_data: { base: 0 } } },
            summaries: [{ id: 'sum1', status: 'valid', sourceMessages: [{ id: 'g0' }] }, { id: 'sum2', status: 'valid', sourceMessages: [{ id: 'x' }] }, { id: 'sum3', status: 'invalid', sourceMessages: [{ id: 'g0' }] }],
            messages: [
                { id: 'g0', role: 'assistant', content: 'hello ' + initvar({ mood: 'calm' }), swipes: ['hello ' + initvar({ mood: 'calm' }), 'hi ' + initvar({ mood: 'angry' }), 'hey'], swipe_id: 0 },
                { id: 'm1', role: 'user', content: 'question' },
                { id: 'm2', role: 'assistant', content: 'reply <JSONPatch>[{"op":"replace","path":"/mood","value":"tired"}]</JSONPatch>' },
                { role: 'system', content: 'sys' }] } } };
}
const chat = f => f.conversations.chat;
const scenarios = [
    ['favorite-on', () => {}, { favorite: 2 }], ['favorite-off', () => {}, { favorite: 1 }],
    ['favorite-non-array', f => { chat(f).favoriteMessageIds = 'bad'; }, { favorite: 0 }],
    ['swipe-next', () => {}, { swipe: 1 }], ['swipe-prev-wrap', () => {}, { swipe: -1 }],
    ['swipe-manual-owner', f => { chat(f).messages[0].mvuManualData = { stat_data: { manual: true } }; chat(f).messages[0].swipe_id = 7; }, { swipe: 1 }],
    ['swipe-no-mvu-markers', f => { delete chat(f).mvu; }, { swipe: 1 }],
    ['swipe-no-mvu-plain', f => { delete chat(f).mvu; chat(f).worldBookIds = []; chat(f).messages = [{ id: 'g0', role: 'assistant', content: 'a', swipes: ['a', 'b'], swipe_id: 0 }, { id: 'm1', role: 'user', content: 'q' }]; }, { swipe: 1 }],
    ['swipe-no-id', f => { delete chat(f).messages[0].id; }, { swipe: 1 }]
];
function legacy(input, options) {
    const conv = input.conversations.chat, events = [];
    let clock = 1000;
    const runtime = { state: input, console, JSON, structuredClone, Date: class extends Date { static now() { return clock++; } }, makeId: () => { throw Error('id'); },
        getActiveConv: () => conv, backupMutationBlocked: () => false, persistState() {}, syncFavoriteStarButtons() {}, updateFavoritesManagerButton() {},
        dom: {}, renderMessagesOnly() {}, appStore: { notify() {} }, frontendEventNames: { MESSAGE_SWIPED: 'MESSAGE_SWIPED' },
        emitTavernEvent: (name, detail) => { events.push([name, JSON.parse(JSON.stringify(detail))]); return true; } };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    if (options.favorite !== undefined) runtime.toggleMessageFavorite(options.favorite);
    else runtime.switchGreetingSwipe(0, options.swipe);
    return JSON.parse(JSON.stringify({ conv, events, clock }));
}
const cases = scenarios.map(([name, configure, options]) => {
    const input = fixture(); configure(input);
    return { name, input, options, expected: legacy(structuredClone(input), options) };
});
const page = '<!doctype html><script>' + bundle + '\n' + recordScript.replace(/<\/script/gi, '<\\/script') + '\nvar frontendEventNames = { MESSAGE_SWIPED: "MESSAGE_SWIPED" };</script>';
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
        for (const key of ['state', 'getActiveConv', 'makeId', 'persistState', 'switchGreetingSwipe', 'toggleMessageFavorite']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit action dependency: ' + key); } });
        }
        const events = []; window.emitTavernEvent = (name, detail) => { events.push([name, JSON.parse(JSON.stringify(detail))]); return true; };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-message-actions', confirmedEmpty: true, createInitialSnapshot: () => empty });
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
            await install(item.input); events.length = 0;
            if (item.options.favorite !== undefined) {
                await app.enqueueFavoriteToggle({ conversationKey: 'chat', messageIndex: item.options.favorite, expectedRevision: app.status().revision, now: 1000 });
                await app.flush();
            } else {
                const init = item.expected.clock === 1002;
                const change = await enqueueRecordGreetingSwipe(app, { conversationKey: 'chat', messageIndex: 0, delta: item.options.swipe,
                    expectedRevision: app.status().revision, initializedAt: 1000, now: init ? 1001 : 1000 });
                await app.flush(); completeRecordGreetingSwipe(change);
            }
            equal(await stored(), item.expected.conv, 'Conversation mismatch ' + item.name);
            equal(events, item.expected.events, 'Event mismatch ' + item.name);
        }
        await install(cases[0].input);
        await rejects(() => app.enqueueFavoriteToggle({ conversationKey: 'chat', messageIndex: 3, expectedRevision: app.status().revision, now: 1 }), 'RECORD_MUTATION_BLOCKED');
        await rejects(() => enqueueRecordGreetingSwipe(app, { conversationKey: 'chat', messageIndex: 1, delta: 1, expectedRevision: app.status().revision, now: 1 }), 'RECORD_MUTATION_BLOCKED');
        await rejects(() => enqueueRecordGreetingSwipe(app, { conversationKey: 'chat', messageIndex: 0, delta: 1, expectedRevision: app.status().revision, now: 1, mvu: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        check(app.status().activeLeases === 0, 'Actions leaked leases'); await app.close();
        return { cases: cases.length };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record message actions:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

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
const mvu = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState', 'getActiveMvuMessageContent',
    'getActiveMvuManualData', 'getActiveMvuSwipeIndex', 'calculateMvuSnapshotAt', 'invalidateMvuRuntime', 'rebuildMvuSnapshots'];
const legacyScript = interpreter + [...mvu, 'sendMessage', 'ensureMvuConversation', 'isAutoManagedConversationTitle', 'isPlaceholderConversationTitle',
    'isDefaultCharacterChatTitle', 'getChatWithPrefixes', 'isGroupChat', 'getGroupMembers', 'setActiveGroupSpeaker', 'findAvailableGroupSpeaker',
    'getActiveGroupSpeaker', 'parseGroupMention', 'takePendingComposerAttachments'].map(extract).join('\n');
const recordScript = interpreter + [...mvu, 'enqueueRecordUserMessage', 'emitRecordMessageSent'].map(extract).join('\n');
const patch = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
const card = (name, extra = {}) => ({ name, description: 'Card ' + name, avatar: 'data:image/png;base64,' + 'A'.repeat(64), ...extra });
function fixture() {
    return { settings: { userName: 'Reader' }, characters: {}, worldBooks: {}, worldBookOrder: [], conversationOrder: ['chat'], activeConvId: 'chat',
        conversations: { chat: { id: 'chat', title: 'New Chat', updated: 1, character: card('Alpha'), stLocalVars: { a: 1 }, _wiBudgetWarning: true,
            mvu: { version: 1, initial: { stat_data: { score: 1 } }, current: { stat_data: { score: 999 } } },
            messages: [{ id: 'u0', role: 'user', content: 'hello' }, { id: 'a0', role: 'assistant', content: 'reply ' + patch(2) },
                { id: 'a1', role: 'assistant', content: 'manual', mvuManualData: { stat_data: { score: 40 } } }, { id: 'a2', role: 'assistant', content: patch(5) }] } } };
}
const chat = f => f.conversations.chat;
function group(f, extra = {}) {
    chat(f).group = { name: 'Guild', activeSpeakerName: 'Beta', members: [{ order: 3, character: card('Alpha') }, { order: 1, character: card('Beta') },
        { order: 2, muted: true, character: card('Gamma') }], ...extra };
}
const text = 'A question that is definitely longer than fifty characters in total, for titles';
const scenarios = [
    ['basic', () => {}, { text: 'Short' }], ['long-title', () => {}, { text }], ['custom-title', f => { chat(f).titleCustom = true; }, { text: 'x' }],
    ['named-title', f => { chat(f).title = 'Chat with Alpha'; }, { text: 'x' }], ['chinese-placeholder', f => { chat(f).title = ' 新对话 '; }, { text: 'x' }],
    ['image-only', () => {}, { text: '', images: 2 }], ['images-and-text', () => {}, { text: 'look', images: 1 }],
    ['no-mvu', f => { delete chat(f).mvu; }, { text: 'plain' }], ['empty-history', f => { chat(f).messages = []; }, { text: 'first' }],
    ['group-stored', group, { text: 'hi all' }], ['group-picker', group, { text: 'hi', picker: 'Alpha' }],
    ['group-at-mention', group, { text: 'hey @alpha how are you' }], ['group-at-muted', group, { text: 'hey @Gamma' }],
    ['group-at-unknown', group, { text: 'hey @Nobody' }],
    ['group-history', f => { group(f, { activeSpeakerName: '' }); chat(f).messages[3].speaker = 'Alpha'; }, { text: 'continue' }],
    ['group-history-second', f => { group(f, { activeSpeakerName: '' }); chat(f).messages.push({ role: 'assistant', stage: 'second', speaker: 'Beta', content: 'o' }); chat(f).messages[3].speaker = 'Alpha'; }, { text: 'x' }],
    ['group-stale-stored', f => { group(f, { activeSpeakerName: 'Gone' }); }, { text: 'x' }],
    ['group-all-muted', f => { group(f); chat(f).group.members.forEach(m => { m.muted = true; }); }, { text: 'x' }]
];
function legacy(input, options) {
    const conv = input.conversations.chat, events = [];
    let ids = 0, clock = 1000;
    const images = Array.from({ length: options.images || 0 }, (_, i) => ({ mime: 'image/png', dataUrl: 'data:image/png;base64,' + i, name: 'img' + i, createdAt: 50 + i }));
    const runtime = { state: Object.assign(input, { isGenerating: false }), console, JSON, structuredClone,
        Date: class extends Date { static now() { return clock++; } }, makeId: () => 'id-' + ++ids,
        dom: { messageInput: { value: '  ' + options.text + '  ', style: {} } }, pendingComposerImages: images,
        pendingGroupMention: options.picker ? conv.group.members.find(m => m.character.name === options.picker).character : null,
        getActiveConv: () => conv, backupMutationBlocked: () => false, presetCommitInProgress: () => false, closeComposerPlusMenu() {}, clearPendingComposerImages() {},
        clearPendingGroupMention() { runtime.pendingGroupMention = null; }, initializeMvuConversation: () => null, t: key => 'T:' + key,
        frontendEventNames: { MESSAGE_SENT: 'MESSAGE_SENT' }, emitTavernEvent: (name, detail) => events.push([name, JSON.parse(JSON.stringify(detail))]),
        beginChatGenerationTurn: () => ({}), persistState() {}, requestFullRender() {}, streamChat() {}, isWebLLMBackend: () => false, updateInputState() {} };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    runtime.sendMessage();
    return JSON.parse(JSON.stringify({ conv, events, attachments: runtime.takePendingComposerAttachments.length, images }));
}
const cases = scenarios.map(([name, configure, options]) => {
    const input = fixture(); configure(input);
    const expected = legacy(structuredClone(input), options);
    const attachments = (options.images ? expected.conv.messages.at(-1).attachments : []) || [];
    return { name, input, options, attachments, expected };
});
const page = '<!doctype html><script>' + bundle + '\n' + recordScript.replace(/<\/script/gi, '<\\/script') + '\nvar frontendEventNames = { MESSAGE_SENT: "MESSAGE_SENT" };</script>';
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 4000) + '\n' + String(JSON.stringify(b)).slice(0, 4000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        for (const key of ['state', 'getActiveConv', 'makeId', 'persistState', 'setActiveGroupSpeaker', 'parseGroupMention']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit send dependency: ' + key); } });
        }
        const events = []; window.emitTavernEvent = (name, detail) => events.push([name, JSON.parse(JSON.stringify(detail))]);
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-user-send', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot;
            const value = await snapshot.read(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat'), { maxBytes: 16 * 1024 * 1024 });
            await lease.release(); return value;
        }
        const request = item => ({ conversationKey: 'chat', expectedRevision: app.status().revision, text: item.options.text, attachments: item.attachments,
            messageId: 'id-1', versionId: 'id-2', createdAt: 1000, updatedAt: 1001, mention: item.options.picker || null, parseMention: !item.options.picker,
            imageOnlyTitle: 'T:composer_image_only_title' });
        for (const item of cases) {
            await install(item.input); events.length = 0;
            const change = await enqueueRecordUserMessage(app, request(item));
            await app.flush(); emitRecordMessageSent(change);
            equal(await stored(), item.expected.conv, 'Conversation mismatch ' + item.name);
            equal(events, item.expected.events, 'Event mismatch ' + item.name);
        }
        // Stale views, invalid requests, budgets and cancellation leave storage unchanged.
        await install(cases[9].input);
        const before = app.status().revision;
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'updated'], value: 5 }], { expectedRevision: before }); await app.flush();
        await rejects(() => enqueueRecordUserMessage(app, { ...request(cases[9]), expectedRevision: before }), 'RECORD_STALE_VIEW');
        await rejects(() => enqueueRecordUserMessage(app, { ...request(cases[9]), text: '  ' }), 'TypeError');
        await rejects(() => enqueueRecordUserMessage(app, { ...request(cases[9]), maxScan: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => enqueueRecordUserMessage(app, { ...request(cases[9]), replay: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => enqueueRecordUserMessage(app, { ...request(cases[9]), signal: cancelled.signal }), 'AbortError');
        check((await stored()).messages.length === cases[9].input.conversations.chat.messages.length && !app.status().pendingBatches, 'Failed send wrote storage');
        check(app.status().activeLeases === 0, 'Send leaked leases'); await app.close();
        return { cases: cases.length };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record user send:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

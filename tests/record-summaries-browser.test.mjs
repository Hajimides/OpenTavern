import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import * as phase2 from '../src/prompt-phase2.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(html.slice(start)); assert.ok(end, name);
    return html.slice(start, start + end.index + end[0].length);
}
const legacyScript = ['performSummarization', 'getSummaryCandidateMessages', 'getSummaryMessageImages', 'getSummaryMessageRevision', 'captureSummarySources',
    'getValidSummaryCoverage', 'ensureMessageIdentity', 'confirmSummary', 'editSummary', 'deleteSummary', 'getSummaryApiConfig', 'generateSummary', 'getMessagePlainText',
    'buildSummarySystemPrompt', 'getBuiltInSummaryPrompt', 'normalizeSummaryPromptStyle', 'resolveSummaryMaxTokens', 'normalizeSummaryTemperature',
    'getSummaryApiProtocol'].map(extract).join('\n');
const msg = (id, role, content, extra = {}) => ({ id, role, content, ...extra });
function fixture() {
    return { settings: { userName: 'Reader', lang: 'en', apiEndpoint: 'https://x.test/v1/chat/completions', apiKey: 'k', model: 'm', summaryPromptStyle: 'standard' },
        characters: {}, worldBooks: {}, worldBookOrder: [], conversationOrder: ['chat'], activeConvId: 'chat',
        conversations: { chat: { id: 'chat', title: 'T', updated: 1, _wiTimedEffects: { x: { stickyUntil: 3 } },
            summaries: [{ id: 'old', text: 'old summary', summaryVersion: 2, status: 'valid', sourceMessages: [] }, { id: 'unv', text: 'pending', summaryVersion: 2, status: 'unverified', sourceMessages: [] }],
            messages: [msg('m0', 'user', 'hello'), msg('m1', 'assistant', 'hi', { speaker: 'Alpha' }), msg('m2', 'user', 'how'), msg('m3', 'assistant', 'fine'),
                msg('s3', 'assistant', 'options', { stage: 'second', parentId: 'm3' }), msg('m4', 'user', 'pic', { attachments: [{ type: 'image', dataUrl: 'data:x' }] }),
                msg('m5', 'assistant', 'nice'), msg('m6', 'user', 'latest')] } } };
}
const chat = f => f.conversations.chat;
const revision = (f, id) => phase2.summaryMessageRevision(chat(f).messages.find(m => m.id === id));
function withSources(f, index, ids) { chat(f).summaries[index].sourceMessages = ids.map(id => ({ id, revision: revision(f, id) })); }
const scenarios = [
    ['basic', f => withSources(f, 0, ['m2', 'm3']), { indices: [0, 1, 2, 3] }],
    ['two', () => {}, { indices: [0, 1] }],
    ['already-covered', f => withSources(f, 0, ['m0', 'm1']), { indices: [0, 1] }],
    ['latest-user', () => {}, { indices: [5, 6, 7], expectError: true }],
    ['gap', () => {}, { indices: [0, 2] }],
    ['unsupported', () => {}, { indices: [3, 4] }],
    ['image-range', () => {}, { indices: [3, 6] }],
    ['single', () => {}, { indices: [0] }],
    ['empty-summary', () => {}, { indices: [0, 1], text: '  ' }],
    ['truncated', () => {}, { indices: [0, 1], finish: 'length' }],
    ['filtered', () => {}, { indices: [0, 1], finish: 'content_filter' }],
    ['changed-during-request', () => {}, { indices: [0, 1], mutate: true }],
    ['no-summaries', f => { delete chat(f).summaries; }, { indices: [0, 1] }],
    ['no-timers', f => { delete chat(f)._wiTimedEffects; }, { indices: [0, 1] }],
    ['confirm', f => withSources(f, 1, ['m0', 'm1']), { confirm: 'unv' }],
    ['confirm-supersedes', f => { withSources(f, 1, ['m0', 'm1']); withSources(f, 0, ['m1', 'm2']); }, { confirm: 'unv' }],
    ['confirm-invalid', f => { chat(f).summaries[1].sourceMessages = [{ id: 'm0', revision: 'wrong' }, { id: 'm1', revision: 'x' }]; }, { confirm: 'unv' }],
    ['confirm-wrong-status', () => {}, { confirm: 'old' }],
    ['edit', () => {}, { edit: 'unv', text: '  new text  ' }],
    ['delete', f => { chat(f).summaries.push({ id: 'unv', text: 'dup' }); }, { remove: 'unv' }]
];
function legacy(input, options) {
    const conv = input.conversations.chat;
    let ids = 0, clock = 1000, outcome = null, requested = null, listener;
    const runtime = { state: input, console, JSON, structuredClone, setTimeout, clearTimeout, AbortController, Date: class extends Date { static now() { return clock++; } },
        makeId: () => 'id-' + ++ids, getActiveConv: () => conv, OpenTavernPromptPhase2: phase2, backupMutationBlocked: () => false,
        backupAccessCoordinator: { getState: () => ({ phase: 'idle' }), write: fn => fn() }, t: key => key, persistState() {},
        renderSummaryHistory() {}, renderSummaryManagerList() {}, updateStorageInfo() {}, showGlassConfirm: async () => true, dom: {},
        findSummaryTextElement: () => ({ textContent: '', appendChild() {} }),
        document: { createElement: () => (runtime.element = { addEventListener: (name, fn) => { if (name === 'blur') listener = fn; }, focus() {}, setSelectionRange() {}, value: '' }) } };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    runtime.generateSummary = (subset, callback) => {
        requested = subset.map(m => m.id);
        if (options.mutate) conv.messages[0].content = 'edited';
        callback(null, options.text ?? 'A summary', { finishReason: options.finish || 'stop' });
    };
    return (async () => {
        if (options.indices) {
            const subset = options.indices.map(i => conv.messages[i]);
            runtime.performSummarization(subset, 0, 0, err => { outcome = err ? err.message : 'ok'; });
        } else if (options.confirm) outcome = runtime.confirmSummary(options.confirm);
        else if (options.edit) { runtime.editSummary(options.edit); runtime.element.value = options.text; listener(); outcome = 'ok'; }
        else { await runtime.deleteSummary(options.remove); outcome = 'ok'; }
        return JSON.parse(JSON.stringify({ conv, outcome, requested, clock }));
    })();
}
const cases = [];
for (const [name, configure, options] of scenarios) {
    const input = fixture(); configure(input);
    cases.push({ name, input, options, expected: await legacy(structuredClone(input), options) });
}
const page = '<!doctype html><script>' + bundle + '</script>';
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
let transcripts;
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 5000) + '\n' + String(JSON.stringify(b)).slice(0, 5000));
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-summaries', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot;
            const value = await snapshot.read(await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'chat'), { maxBytes: 16 * 1024 * 1024 });
            await lease.release(); return value;
        }
        const transcripts = {};
        for (const item of cases) {
            await install(item.input);
            const o = item.options;
            let outcome;
            try {
                if (o.indices) {
                    const view = await app.acquireConversationView();
                    let request;
                    try { request = await view.prepareSummaryRequest('chat', { indices: o.indices, userName: item.input.settings.userName }); }
                    finally { await view.release(); }
                    if (request.alreadyCovered) outcome = 'ok';
                    else {
                        transcripts[item.name] = request.transcript;
                        if (o.mutate) {
                            app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 0, 'content'], value: 'edited' }], { expectedRevision: app.status().revision });
                            await app.flush();
                        }
                        await app.enqueueSummaryCommit({ conversationKey: 'chat', expectedRevision: app.status().revision, sources: request.sources,
                            text: o.text ?? 'A summary', finishReason: o.finish || 'stop', summaryId: 'id-1', created: 1000, updatedAt: 1001,
                            generatedWith: { model: 'm', promptStyle: 'standard', customPrompt: false, maxWords: 0, temperature: undefined, language: 'en' } });
                        await app.flush(); outcome = 'ok';
                    }
                } else if (o.confirm) {
                    outcome = (await app.enqueueSummaryConfirm({ conversationKey: 'chat', summaryId: o.confirm, expectedRevision: app.status().revision, now: 1000 })).effects.confirmed;
                    await app.flush();
                } else if (o.edit) { await app.enqueueSummaryEdit({ conversationKey: 'chat', summaryId: o.edit, text: o.text, expectedRevision: app.status().revision, now: 1000 }); await app.flush(); outcome = 'ok'; }
                else { await app.enqueueSummaryDelete({ conversationKey: 'chat', summaryId: o.remove, expectedRevision: app.status().revision, now: 1000 }); await app.flush(); outcome = 'ok'; }
            } catch (error) {
                if (error.code !== 'RECORD_SUMMARY_REJECTED') throw error;
                outcome = error.message;
            }
            equal(outcome, item.expected.outcome, 'Outcome mismatch ' + item.name);
            equal(await stored(), item.expected.conv, 'Conversation mismatch ' + item.name);
        }
        check(app.status().activeLeases === 0, 'Summaries leaked leases'); await app.close();
        return { cases: cases.length, transcripts };
    }, { cases });
    assert.equal(result.cases, cases.length);
    transcripts = result.transcripts;
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
// The prepared transcript gives generateSummary the same request as its legacy message mapping.
for (const item of cases.filter(c => transcripts[c.name])) {
    const payloads = [];
    for (const prepared of [null, transcripts[item.name]]) {
        const input = structuredClone(item.input), conv = input.conversations.chat;
        const runtime = { state: input, console, JSON, OpenTavernPromptPhase2: phase2, t: k => k, resolveChatEndpoint: e => e, shouldUseOllamaCompat: () => false, getMainApiProtocol: () => 'openai',
            applyReasoningEffortToPayload() {}, applyThinkingToPayload() {}, fetchChatCompletion: (e, k, payload) => { payloads.push(JSON.stringify(payload)); return new Promise(() => {}); } };
        vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
        const subset = item.options.indices.map(i => conv.messages[i]);
        runtime.generateSummary(subset, () => {}, prepared ? { transcript: prepared } : {});
    }
    assert.equal(payloads[1], payloads[0], 'Summary request mismatch ' + item.name);
}
console.log('record summaries:', JSON.stringify({ cases: cases.length, transcripts: Object.keys(transcripts).length }));

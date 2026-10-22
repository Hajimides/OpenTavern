import assert from 'node:assert/strict';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as OpenTavernPromptPhase2 from '../src/prompt-phase2.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
function extract(name) {
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name + ' exists');
    const end = source.indexOf('\nfunction ', start + 1);
    assert.ok(end > start, name + ' boundary exists');
    return source.slice(start, end);
}

let activeConv;
let pending = [];
let saved = 0;
let nextId = 0;
const context = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    Math, Date, JSON, Set, Map, AbortController, setTimeout, clearTimeout,
    OpenTavernPromptPhase2,
    state: { settings: { contextLength: 50, summaryEnabled: true, lang: 'en' } },
    getActiveConv: () => activeConv,
    makeId: () => 'generated-' + ++nextId,
    ensureMessageIdentity: message => { if (!message.id) message.id = 'generated-' + ++nextId; return message; },
    getMessagePlainText: content => typeof content === 'string' ? content : '',
    messageHasUserVisionImage: message => !!(message.attachments || []).length,
    getUserVisionAttachments: message => message.attachments || [],
    persistState: () => { saved++; },
    renderSummaryHistory: () => {},
    renderSummaryManagerList: () => {},
    generateSummary: (messages, callback) => { pending.push({ messages, callback }); },
    t: key => key,
    stateSettings: {},
    renderTokenBar: () => {},
    dom: {}
};
vm.createContext(context);
for (const name of [
    'backupMutationBlocked', 'getSummaryCandidateMessages', 'getSummaryMessageRevision',
    'getSummaryMessageImages',
    'captureSummarySources', 'getValidSummaryCoverage',
    'getSummaryHistoryMessages', 'getContextBubbleMessages',
    'invalidateSummariesForMessage', 'markStaleSummaries',
    'confirmSummary', 'cancelSummarization', 'performSummarization', 'autoSummarize'
]) vm.runInContext(extract(name), context);

const message = (id, role, content, extra = {}) => ({ id, role, content, ...extra });
const main = [
    message('u1', 'user', 'old user'),
    message('a1', 'assistant', 'old assistant'),
    message('s1', 'assistant', '<options/>', { stage: 'second', parentId: 'a1' }),
    message('u2', 'user', 'image question', { attachments: [{ type: 'image', source: 'user', url: 'data:image/png;base64,AA' }] }),
    message('a2', 'assistant', 'answer to image'),
    message('empty', 'assistant', ''),
    message('u3', 'user', 'later user'),
    message('a3', 'assistant', 'later answer')
];
activeConv = { id: 'first', messages: main, summaries: [] };
assert.deepEqual(Array.from(context.getSummaryCandidateMessages(activeConv), m => m.id), ['u1', 'a1', 'a2', 'u3', 'a3']);

const mid = {
    id: 'mid', text: 'middle summary', status: 'valid', summaryVersion: 2,
    sourceMessages: context.captureSummarySources([main[4], main[6]])
};
activeConv.summaries.push(mid);
assert.deepEqual(Array.from(context.getSummaryHistoryMessages(activeConv), m => m.content), [
    'old user', 'old assistant', 'image question', '[Conversation summary]\nmiddle summary', 'later answer'
], 'only covered source messages are removed, with image and older messages in order');
assert.deepEqual(Array.from(context.getContextBubbleMessages(activeConv), m => m.content), [
    'old user', 'old assistant', 'image question', 'later answer'
]);

main[4].content = 'edited image answer';
assert.deepEqual(Array.from(context.getSummaryHistoryMessages(activeConv), m => m.content), [
    'old user', 'old assistant', 'image question', 'edited image answer', 'later user', 'later answer'
], 'source edits restore every message in an invalid summary');
main[4].content = 'answer to image';
context.invalidateSummariesForMessage(activeConv, main[4]);
assert.equal(mid.status, 'invalid', 'switching a covered version permanently invalidates its summary');
assert.equal(context.getValidSummaryCoverage(activeConv).summaries.length, 0);
mid.status = 'valid';

const multimodal = message('mm', 'user', [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }]);
assert.equal(context.getSummaryMessageImages(multimodal).length, 1);
assert.equal(context.getSummaryCandidateMessages({ messages: [multimodal] }).length, 0);
assert.equal(context.getSummaryHistoryMessages({ messages: [multimodal], summaries: [] })[0]._userImages.length, 1);

activeConv.summaries = [{ id: 'old', text: 'legacy summary', coveredStart: 0, coveredEnd: 1 }];
assert.deepEqual(Array.from(context.getSummaryHistoryMessages(activeConv), m => m.content), [
    '[Unverified legacy summary; original messages remain where available]\nlegacy summary',
    'old user', 'old assistant', 'image question', 'answer to image', 'later user', 'later answer'
], 'legacy summary text remains as reference without hiding surviving originals');

activeConv.summaries = [];
let firstResult;
let duplicateResult;
context.performSummarization([main[0], main[1]], 0, 1, err => { firstResult = err || null; });
context.performSummarization([main[0], main[1]], 0, 1, err => { duplicateResult = err || null; });
assert.equal(pending.length, 1, 'same range reuses the in-flight request');
pending.shift().callback(null, 'short summary', { finishReason: 'length' });
assert.ok(firstResult);
assert.ok(duplicateResult);
assert.equal(activeConv.summaries.length, 0, 'truncated output cannot cover history');
context.performSummarization([main[0], main[1]], 0, 1, () => {});
pending.shift().callback(null, 'filtered partial output', { finishReason: 'content_filter' });
assert.equal(activeConv.summaries.length, 0, 'filtered output cannot cover history');
context.performSummarization([main[0], main[1]], 0, 1, () => {});
pending.shift().callback(null, 'failed partial output', { finishReason: 'ERROR' });
assert.equal(activeConv.summaries.length, 0, 'explicit provider failure cannot cover history');

context.performSummarization([main[0], main[1]], 0, 1, err => { firstResult = err || null; });
const firstConv = activeConv;
activeConv = { id: 'second', messages: [message('other', 'user', 'other')], summaries: [] };
pending.shift().callback(null, 'valid summary', { finishReason: 'stop' });
assert.equal(firstResult, null);
assert.equal(firstConv.summaries.length, 1);
assert.equal(Object.hasOwn(firstConv.summaries[0], 'coveredEnd'), false, 'new records do not expose unsafe legacy offsets');
assert.equal(activeConv.summaries.length, 0, 'switching conversations does not write to the new one');

activeConv = firstConv;
context.performSummarization([main[6], main[7]], 3, 4, () => {});
pending.shift().callback(null, 'uncertain summary', { finishReason: '' });
const uncertain = firstConv.summaries.at(-1);
assert.equal(uncertain.status, 'valid', 'missing finish reason is not an explicit failure');
assert.equal(context.getValidSummaryCoverage(firstConv).summaries.length, 2);
activeConv = { id: 'second', messages: [message('other', 'user', 'other')], summaries: [] };
assert.equal(context.confirmSummary(uncertain.id), false, 'confirmation targets the active conversation');

activeConv = firstConv;
assert.equal(context.confirmSummary(uncertain.id), false, 'an automatically valid summary needs no confirmation');
context.performSummarization([main[4], main[6]], 2, 3, () => {});
main[6].content = 'changed during request';
pending.shift().callback(null, 'stale summary', { finishReason: 'stop' });
assert.equal(firstConv.summaries.length, 2, 'stale sources cannot become valid coverage');
context.performSummarization([main[4], main[6]], 2, 3, () => {});
assert.equal(pending.length, 1);
context.cancelSummarization(firstConv.id);
pending.shift().callback(null, 'late result', { finishReason: 'stop' });
assert.equal(firstConv.summaries.length, 2, 'cancelled request cannot append a late result');

const autoMessages = Array.from({ length: 10 }, (_, i) => message('auto-' + i, i % 2 ? 'assistant' : 'user', 'turn ' + i));
activeConv = { id: 'auto', messages: autoMessages, summaries: [] };
context.state.settings.summaryThreshold = 6;
context.autoSummarize();
assert.equal(pending.length, 1, 'auto summary uses the same task path');
pending.shift().callback(null, 'auto summary', { finishReason: 'stop' });
context.autoSummarize();
assert.equal(pending.length, 0, 'covered interval is not summarized again');
activeConv = { id: 'unknown-finish', messages: [message('unknown-u', 'user', 'question'), message('unknown-a', 'assistant', 'answer')], summaries: [] };
context.performSummarization(activeConv.messages.slice(), 0, 1, () => {});
pending.shift().callback(null, 'complete response', { finishReason: 'provider_custom' });
assert.equal(activeConv.summaries[0].status, 'valid', 'an unknown provider finish reason is not an explicit failure');
activeConv = { id: 'inserted', messages: [message('left', 'user', 'left'), message('right', 'assistant', 'right')], summaries: [] };
context.performSummarization(activeConv.messages.slice(), 0, 1, () => {});
activeConv.messages.splice(1, 0, message('insert', 'user', 'inserted during request'));
pending.shift().callback(null, 'out of date', { finishReason: 'stop' });
assert.equal(activeConv.summaries.length, 0, 'inserting a source gap while generating prevents coverage');
activeConv = { id: 'awaiting-reply', messages: [message('old-assistant', 'assistant', 'old'), message('latest-user', 'user', 'new')], summaries: [] };
let latestError;
context.performSummarization(activeConv.messages, 0, 1, err => { latestError = err; });
assert.ok(latestError, 'the latest unanswered user message stays in the prompt');
assert.equal(pending.length, 0);
assert.ok(saved >= 1);

// Backup waits for result application and callbacks, including cancellation.
const access = context.backupAccessCoordinator;
let lease = await access.acquireRead(); lease.release();
activeConv = { id: 'backup-summary', messages: [message('backup-u', 'user', 'question'), message('backup-a', 'assistant', 'answer')], summaries: [] };
let finished = false;
context.performSummarization(activeConv.messages, 0, 1, () => { finished = true; });
let reading = access.acquireRead();
assert.equal(access.getState().phase, 'waiting');
pending.shift().callback(null, 'SUMMARY_BEFORE_READ', { finishReason: 'stop' });
lease = await reading;
assert.equal(finished, true);
assert.equal(activeConv.summaries[0].text, 'SUMMARY_BEFORE_READ');
let blocked;
context.performSummarization(activeConv.messages, 0, 1, error => { blocked = error; });
assert.match(blocked.message, /backup_read_busy/);
assert.equal(pending.length, 0);
lease.release();

activeConv = { id: 'backup-cancel', messages: [message('cancel-u', 'user', 'question'), message('cancel-a', 'assistant', 'answer')], summaries: [] };
context.performSummarization(activeConv.messages, 0, 1, () => {});
reading = access.acquireRead();
context.cancelSummarization(activeConv.id);
lease = await reading;
pending.shift().callback(null, 'LATE_RESULT');
assert.equal(activeConv.summaries.length, 0, 'cancelled late callback cannot write during the read');
lease.release();

activeConv = { id: 'backup-callback-error', messages: [message('throw-u', 'user', 'question'), message('throw-a', 'assistant', 'answer')], summaries: [] };
context.performSummarization(activeConv.messages, 0, 1, () => { throw Error('UI callback failed'); });
reading = access.acquireRead();
assert.throws(() => pending.shift().callback(null, 'SAVED_BEFORE_UI_ERROR'), /UI callback failed/);
lease = await reading; lease.release();

activeConv = { id: 'backup-auto', messages: autoMessages.map(m => ({ ...m })), summaries: [] };
lease = await access.acquireRead();
const delayedAuto = context.autoSummarize();
assert.equal(pending.length, 0, 'automatic summary must wait before planning its source');
lease.release();
await delayedAuto;
assert.equal(pending.length, 1);
pending.shift().callback(null, 'DELAYED_AUTO');
lease = await access.acquireRead(); lease.release();
assert.equal(access.getState().activeWrites, 0);

console.log('summary-coverage-m1.test.mjs: ok');

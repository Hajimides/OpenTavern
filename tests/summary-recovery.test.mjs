import assert from 'node:assert/strict';
import {
    recoverSummaryCoverage, selectSummarizedHistoryWindow,
    summaryMessageRevision, validSummaryCoverage
} from '../src/prompt-phase2.mjs';

const msg = (id, role, content, extra = {}) => ({ id, role, content, ...extra });
const messages = [
    msg('u0', 'user', 'first'),
    msg('a0', 'assistant', 'reply'),
    msg('stage', 'assistant', '<options/>', { stage: 'second' }),
    msg('image', 'user', 'look', { attachments: [{ type: 'image', url: 'data:image/png;base64,AA' }] }),
    msg('u1', 'user', 'after image'),
    msg('a1', 'assistant', 'reply after image'),
    msg('u2', 'user', 'latest'),
    msg('a2', 'assistant', 'latest reply')
];
const newest = { id: 'newest', text: 'new summary', coveredStart: 0, coveredEnd: 1, created: 20 };
const old = { id: 'old', text: 'old summary', coveredStart: 0, coveredEnd: 1, created: 10 };
const blocked = { id: 'blocked', text: 'unsafe range', coveredStart: 2, coveredEnd: 4, created: 30 };
const uncertain = {
    id: 'uncertain', text: 'saved without finish reason', summaryVersion: 2, status: 'unverified', created: 40,
    sourceMessages: messages.slice(6).map(message => ({ id: message.id, revision: summaryMessageRevision(message) }))
};
const conv = { messages, summaries: [old, newest, blocked, uncertain] };
assert.equal(recoverSummaryCoverage(conv), true);
assert.equal(newest.status, 'valid');
assert.equal(newest.legacyRecovered, true);
assert.deepEqual(newest.sourceMessages.map(source => source.id), ['u0', 'a0']);
assert.equal(old.status, 'superseded', 'newer duplicate wins');
assert.equal(blocked.status, undefined, 'second stage and image prevent legacy range recovery');
assert.equal(uncertain.status, 'valid', 'saved V2 summary with unknown finish state recovers');
assert.equal(validSummaryCoverage(conv).coveredIds.size, 4);
assert.equal(recoverSummaryCoverage(conv), false, 'migration is idempotent');
messages[0].content = 'edited';
assert.equal(validSummaryCoverage(conv).coveredIds.has('u0'), false, 'later edit restores original');

const largeMessages = Array.from({ length: 251 }, (_, i) => msg('m' + i, i % 2 ? 'assistant' : 'user', 'turn ' + i));
const largeSummaries = [];
let start = 0;
for (let i = 0; i < 28; i++) {
    const end = i === 27 ? 236 : start + 7;
    largeSummaries.push({ id: 's' + i, text: 'summary ' + i, coveredStart: start, coveredEnd: end, created: i + 1 });
    start = end + 1;
}
largeSummaries.push({ id: 'replacement', text: 'replacement', coveredStart: 64, coveredEnd: 71, created: 100 });
const large = { messages: largeMessages, summaries: largeSummaries };
assert.equal(recoverSummaryCoverage(large), true);
const coverage = validSummaryCoverage(large);
assert.equal(coverage.summaries.length, 28);
assert.equal(coverage.coveredIds.size, 237);
assert.equal(largeSummaries[8].status, 'superseded');
const history = [];
for (let i = 0; i < largeMessages.length; i++) {
    const item = coverage.summaries.find(entry => entry.first === i);
    if (item) history.push({ role: 'system', content: item.summary.text, _otSource: 'summary' });
    if (!coverage.coveredIds.has(largeMessages[i].id)) history.push({
        role: largeMessages[i].role, content: largeMessages[i].content, _otSource: 'history'
    });
}
const window = selectSummarizedHistoryWindow(history, 20);
assert.equal(window.filter(item => item._otSource === 'summary').length, 28);
assert.equal(window.filter(item => item._otSource === 'history').length, 14);
assert.equal(window.at(-1).content, 'turn 250');
console.log('summary-recovery.test.mjs: ok');

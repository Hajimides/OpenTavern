import assert from 'node:assert/strict';
import {
    analyzePromptMessages, checkPromptCapacity, classifyPromptSource, comparePromptMessages,
    createChatCompletionPayload, normalizeContextLength, resolveContextLengthLimit, setChatPayloadStreamMode,
    promptFingerprint, redactRequestEndpoint, selectHistoryWindow, selectSummarizedHistoryWindow,
    summaryMessageRevision, validSummaryCoverage, worldInfoIdentity
} from '../src/prompt-phase2.mjs';

const messages = [
    { role: 'system', content: 'Character rule', _otSource: 'character' },
    { role: 'user', content: '你好', _otSource: 'history' },
    { role: 'user', content: [
        { type: 'text', text: 'look' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }
    ], _otSource: 'history' }
];
const stats = analyzePromptMessages(messages, {
    contextLength: 2, historyAvailable: 5, historyIncluded: 2
});
assert.equal(stats.messageCount, 3);
assert.equal(stats.sources.history.messages, 2);
assert.deepEqual(stats.historyWindow, { limit: 2, available: 5, included: 2, omitted: 3 });
assert.equal(stats.imageCount, 1);
assert.ok(stats.estimatedTokens > 1024);
assert.ok(stats.warnings.length > 0);
assert.equal(classifyPromptSource('worldInfoBeforeExamples'), 'worldInfo');
assert.equal(classifyPromptSource('charDescription'), 'character');
assert.equal(classifyPromptSource('depthInjection'), 'depthInjection');
assert.equal(classifyPromptSource('secondStageHistory'), 'history');

assert.equal(checkPromptCapacity(stats.estimatedTokens, 0, 100), null, 'unknown model has no invented cap');
const cap = checkPromptCapacity(stats.estimatedTokens, 1100, 100);
assert.equal(cap.possibleOverflow, true);
assert.equal(checkPromptCapacity(10, 32000, 100).possibleOverflow, false);
const payload = createChatCompletionPayload({
    model: 'fixture', messages, maxTokens: 512, temperature: 0.3,
    frequencyPenalty: 0, presencePenalty: 0, topP: 0.9,
    stream: true, includeUsage: true
});
assert.equal(payload.max_tokens, 512);
assert.equal('frequency_penalty' in payload, false, 'disabled frequency penalty is omitted');
assert.equal('presence_penalty' in payload, false, 'disabled presence penalty is omitted');
assert.deepEqual(payload.stream_options, { include_usage: true });
assert.equal(setChatPayloadStreamMode(payload, false, false), payload);
assert.equal(payload.stream, false);
assert.equal('stream_options' in payload, false);
assert.equal(payload.temperature, 0.3, 'summary sampling survives fallback');
assert.equal('frequency_penalty' in payload, false, 'fallback keeps disabled frequency penalty omitted');
assert.equal('presence_penalty' in payload, false, 'fallback keeps disabled presence penalty omitted');
for (const [frequencyPenalty, presencePenalty] of [
    [undefined, undefined], [0, -0], [0.5, -0.25], [-0.5, 0.25], [0, 0.4], [-0.4, 0]
]) {
    const penalties = createChatCompletionPayload({ frequencyPenalty, presencePenalty });
    for (const [key, value] of [['frequency_penalty', frequencyPenalty], ['presence_penalty', presencePenalty]]) {
        if (value === undefined || value === 0) {
            assert.equal(key in penalties, false, key + ' is omitted when unset or zero');
        } else {
            assert.equal(penalties[key], value, key + ' preserves nonzero positive and negative values');
        }
    }
}
assert.equal(redactRequestEndpoint('https://user:pass@example.test/v1/chat/completions?api_key=secret#part'),
    'https://example.test/v1/chat/completions');
assert.deepEqual(comparePromptMessages(messages, messages).changedPositions, []);
assert.deepEqual(comparePromptMessages(messages, messages.slice(0, 2)).changedPositions, [3]);
assert.equal(promptFingerprint({ x: 1 }), promptFingerprint({ x: 1 }));
assert.notEqual(promptFingerprint({ x: 1 }), promptFingerprint({ x: 2 }));
assert.equal(worldInfoIdentity('book:a', 0) === worldInfoIdentity('book:b', 0), false);
assert.deepEqual(selectHistoryWindow(['old', 'middle', 'new'], 2), ['middle', 'new']);
assert.deepEqual(selectHistoryWindow(['old', 'middle', 'new'], null), ['old', 'middle', 'new'], 'null limit means unlimited');
assert.deepEqual(selectHistoryWindow(['old', 'middle', 'new'], Infinity), ['old', 'middle', 'new'], 'Infinity limit means unlimited');
assert.equal(normalizeContextLength(120), 120, 'allows values greater than 50');
assert.equal(normalizeContextLength('150.9'), 150, 'truncates decimals to positive integer');
assert.equal(normalizeContextLength(0, 35), 35, 'non-positive falls back');
assert.equal(normalizeContextLength(-10, 35), 35, 'negative falls back');
assert.equal(normalizeContextLength('', 20), 20, 'empty string falls back');
assert.equal(resolveContextLengthLimit(null), null);
assert.equal(resolveContextLengthLimit({ contextLength: 20 }), null, 'missing limit flag defaults to unlimited');
assert.equal(resolveContextLengthLimit({ contextLengthLimitEnabled: false, contextLength: 20 }), null);
assert.equal(resolveContextLengthLimit({ contextLengthLimitEnabled: true, contextLength: 120 }), 120);
assert.equal(resolveContextLengthLimit({ contextLengthLimitEnabled: true, contextLength: 0 }), 20);
const manyMessages = Array.from({ length: 120 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'm' + i, _otSource: 'history' }));
const summarizedMany = [{ role: 'system', content: 'sum', _otSource: 'summary' }, ...manyMessages];
assert.equal(selectSummarizedHistoryWindow(summarizedMany, null).length, 121, 'unlimited summarized window keeps every message and summary');
assert.equal(selectSummarizedHistoryWindow(summarizedMany, 80).length, 81, 'custom limit > 50 keeps 80 messages plus summary');
assert.equal(selectHistoryWindow(manyMessages, 75).length, 75, 'selectHistoryWindow supports limit > 50');
const original = { id: 'm1', role: 'user', content: 'old fact' };
const summary = { id: 's1', text: 'old fact', status: 'valid', summaryVersion: 2,
    sourceMessages: [{ id: 'm1', revision: summaryMessageRevision(original) }] };
const conversation = { messages: [original, { id: 'm2', role: 'user', content: 'new fact' }], summaries: [summary] };
assert.deepEqual(Array.from(validSummaryCoverage(conversation).coveredIds), ['m1']);
original.content = 'edited fact';
assert.equal(validSummaryCoverage(conversation).coveredIds.size, 0, 'edited source restores original history');
console.log('prompt-phase2-core: passed');

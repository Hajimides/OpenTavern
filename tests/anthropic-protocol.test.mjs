import assert from 'node:assert/strict';
import {
    createChatCompletionPayload, deriveAnthropicModelsEndpoint, looksLikeAnthropicEndpoint,
    normalizeAnthropicEndpoint, parseAnthropicMessageBody, parseAnthropicStreamEvent,
    toAnthropicMessagesPayload
} from '../src/prompt-phase2.mjs';

// Endpoint normalization
assert.equal(normalizeAnthropicEndpoint('https://api.anthropic.com'), 'https://api.anthropic.com/v1/messages');
assert.equal(normalizeAnthropicEndpoint('https://api.anthropic.com/'), 'https://api.anthropic.com/v1/messages');
assert.equal(normalizeAnthropicEndpoint('https://api.anthropic.com/v1'), 'https://api.anthropic.com/v1/messages');
assert.equal(normalizeAnthropicEndpoint('https://api.anthropic.com/v1/messages'), 'https://api.anthropic.com/v1/messages');
assert.equal(normalizeAnthropicEndpoint('https://example.com/anthropic'), 'https://example.com/anthropic/v1/messages');
assert.equal(deriveAnthropicModelsEndpoint('https://api.anthropic.com/v1/messages'), 'https://api.anthropic.com/v1/models?limit=1000');
assert.equal(deriveAnthropicModelsEndpoint('https://example.com/anthropic'), 'https://example.com/anthropic/v1/models?limit=1000');

assert.ok(looksLikeAnthropicEndpoint('https://api.anthropic.com'));
assert.ok(looksLikeAnthropicEndpoint('https://example.com/anthropic/'));
assert.ok(looksLikeAnthropicEndpoint('https://proxy.example.com/v1/messages'));
assert.ok(!looksLikeAnthropicEndpoint('https://api.deepseek.com'));
assert.ok(!looksLikeAnthropicEndpoint('https://api.openai.com/v1/chat/completions'));
assert.ok(!looksLikeAnthropicEndpoint(''));

function convert(config, options) {
    return toAnthropicMessagesPayload(createChatCompletionPayload(Object.assign({
        model: 'claude-opus-5-5', maxTokens: 2048, temperature: 0.8, topP: 0.9,
        frequencyPenalty: 0.2, presencePenalty: 0.1, stream: true, includeUsage: true
    }, config)), options);
}

// Leading system messages become top-level system; later system turns become user.
let body = convert({ messages: [
    { role: 'system', content: 'Rule A' },
    { role: 'system', content: 'Rule B' },
    { role: 'assistant', content: 'Greeting' },
    { role: 'user', content: 'Hi' },
    { role: 'system', content: 'Late note' },
    { role: 'assistant', content: '' }
] }, { lang: 'en' });
assert.equal(body.system, 'Rule A\n\nRule B');
assert.equal(body.messages[0].role, 'user', 'a user turn is inserted before a leading assistant greeting');
assert.equal(body.messages[0].content, '[Start of conversation]');
assert.equal(body.messages[1].role, 'assistant');
assert.equal(body.messages[2].role, 'user');
assert.match(body.messages[2].content, /^Hi\n\nLate note/);
assert.equal(body.messages.at(-1).role, 'user', 'requests always end with a user turn');
assert.ok(body.messages.every(m => m.role === 'user' || m.role === 'assistant'));
for (let i = 1; i < body.messages.length; i++) {
    assert.notEqual(body.messages[i].role, body.messages[i - 1].role, 'roles alternate');
}
assert.equal(body.stream, true);
assert.equal(body.max_tokens, 2048);
for (const key of ['frequency_penalty', 'presence_penalty', 'stream_options', 'top_p', 'temperature']) {
    assert.ok(!(key in body), key + ' is not sent to current Claude models');
}

// Trailing assistant turn is not sent as a prefill.
body = convert({ messages: [{ role: 'user', content: 'Q' }, { role: 'assistant', content: 'Partial' }] });
assert.equal(body.messages.at(-1).role, 'user');
assert.ok(!('system' in body));

// Images: data URLs become base64 blocks, http URLs become url blocks.
body = convert({ messages: [{ role: 'user', content: [
    { type: 'text', text: 'look' },
    { type: 'image_url', image_url: { url: 'data:image/PNG;base64,AAAA' } },
    { type: 'image_url', image_url: { url: 'https://example.com/a.jpg' } },
    { type: 'text', text: '' }
] }] });
assert.deepEqual(body.messages[0].content, [
    { type: 'text', text: 'look' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    { type: 'image', source: { type: 'url', url: 'https://example.com/a.jpg' } }
]);

// Internal metadata is never sent.
body = convert({ messages: [{ role: 'user', content: 'x', _otSource: 'history', _isDialogueExample: true }] });
assert.deepEqual(Object.keys(body.messages[0]).sort(), ['content', 'role']);

// Sampling: older / third-party models get temperature only, clamped to the 0-1 range.
body = convert({ model: 'deepseek-chat', temperature: 1.5, messages: [{ role: 'user', content: 'x' }] });
assert.equal(body.temperature, 1);
assert.ok(!('top_p' in body));
body = convert({ model: 'claude-sonnet-4-6', temperature: undefined, messages: [{ role: 'user', content: 'x' }] });
assert.equal(body.top_p, 0.9);
for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-4-7', 'claude-fable-5-1']) {
    body = convert({ model, messages: [{ role: 'user', content: 'x' }] });
    assert.ok(!('temperature' in body) && !('top_p' in body), model + ' drops sampling params');
}

// Effort and thinking mapping.
let payload = createChatCompletionPayload({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'x' }], maxTokens: 0 });
payload.reasoning_effort = 'xhigh';
payload.thinking = { type: 'enabled' };
body = toAnthropicMessagesPayload(payload);
assert.deepEqual(body.output_config, { effort: 'xhigh' });
assert.deepEqual(body.thinking, { type: 'adaptive', display: 'summarized' });
assert.equal(body.max_tokens, 4096, 'max_tokens is required and falls back to 4096');
payload.thinking = { type: 'disabled' };
delete payload.reasoning_effort;
body = toAnthropicMessagesPayload(payload);
assert.ok(!('thinking' in body), 'Opus 5.5 cannot turn thinking off, so disabled is omitted');
assert.ok(!('output_config' in body));

// An explicit "disabled" is translated per model; no setting leaves the model default.
function thinkingFor(model, type, effort) {
    const p = createChatCompletionPayload({ model, messages: [{ role: 'user', content: 'x' }], maxTokens: 64 });
    if (type) p.thinking = { type };
    if (effort) p.reasoning_effort = effort;
    return toAnthropicMessagesPayload(p).thinking;
}
assert.deepEqual(thinkingFor('claude-sonnet-5-5', 'disabled'), { type: 'between_tools' });
assert.deepEqual(thinkingFor('claude-sonnet-5-5', 'disabled', 'high'), { type: 'between_tools' });
assert.equal(thinkingFor('claude-sonnet-5-5', 'disabled', 'xhigh'), undefined, 'between_tools is rejected above high');
assert.deepEqual(thinkingFor('claude-opus-5', 'disabled'), { type: 'disabled' });
assert.deepEqual(thinkingFor('claude-opus-5', 'disabled', 'medium'), { type: 'disabled' });
assert.equal(thinkingFor('claude-opus-5', 'disabled', 'max'), undefined, 'Opus 5 rejects disabled at xhigh/max');
assert.deepEqual(thinkingFor('claude-haiku-5-5', 'disabled'), { type: 'disabled' });
assert.equal(thinkingFor('claude-haiku-5-5', 'disabled', 'xhigh'), undefined);
assert.equal(thinkingFor('claude-opus-5-5', 'disabled', 'low'), undefined);
assert.equal(thinkingFor('claude-fable-5-1', 'disabled'), undefined);
assert.deepEqual(thinkingFor('claude-opus-4-8', 'disabled', 'max'), { type: 'disabled' });
assert.deepEqual(thinkingFor('claude-sonnet-4-6', 'disabled'), { type: 'disabled' });
assert.deepEqual(thinkingFor('deepseek-chat', 'disabled'), { type: 'disabled' });
assert.equal(thinkingFor('claude-sonnet-5', undefined), undefined, 'no thinking setting sends nothing');
assert.deepEqual(thinkingFor('claude-sonnet-5', 'enabled'), { type: 'adaptive', display: 'summarized' });

// With thinking on, models that accept sampling params keep temperature at its default.
function samplingFor(model, thinkingType, temperature, topP) {
    const p = createChatCompletionPayload({ model, messages: [{ role: 'user', content: 'x' }], maxTokens: 4096, temperature, topP });
    if (thinkingType) p.thinking = { type: thinkingType };
    const b = toAnthropicMessagesPayload(p);
    return { temperature: b.temperature, top_p: b.top_p, thinking: b.thinking };
}
assert.deepEqual(samplingFor('claude-sonnet-4-6', 'enabled', 0.7, 0.9),
    { temperature: undefined, top_p: undefined, thinking: { type: 'adaptive', display: 'summarized' } });
assert.deepEqual(samplingFor('claude-opus-4-6', 'enabled', 0.7, 0.97),
    { temperature: undefined, top_p: 0.97, thinking: { type: 'adaptive', display: 'summarized' } });
assert.deepEqual(samplingFor('claude-sonnet-4-6', 'disabled', 0.7, 0.9),
    { temperature: 0.7, top_p: undefined, thinking: { type: 'disabled' } });
assert.deepEqual(samplingFor('claude-sonnet-4-6', undefined, 0.7, 0.9), { temperature: 0.7, top_p: undefined, thinking: undefined });
assert.deepEqual(samplingFor('deepseek-chat', 'enabled', 0.7, 0.9),
    { temperature: undefined, top_p: undefined, thinking: { type: 'enabled', budget_tokens: 2048 } });
assert.deepEqual(samplingFor('claude-haiku-4-5', 'enabled', 0.7, 0.96),
    { temperature: undefined, top_p: 0.96, thinking: { type: 'enabled', budget_tokens: 2048 } });

// "enabled" is adaptive only on Claude 4.6+; older Claude and third-party models get budget_tokens.
function requestFor(model, { thinking, effort, maxTokens = 4096 } = {}) {
    const p = createChatCompletionPayload({ model, messages: [{ role: 'user', content: 'x' }], maxTokens });
    if (thinking) p.thinking = { type: thinking };
    if (effort) p.reasoning_effort = effort;
    return toAnthropicMessagesPayload(p);
}
for (const model of ['claude-haiku-4-5-20251001', 'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-opus-4-1', 'claude-3-7-sonnet-latest']) {
    assert.deepEqual(requestFor(model, { thinking: 'enabled' }).thinking, { type: 'enabled', budget_tokens: 2048 }, model);
}
for (const model of ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-haiku-5-5', 'claude-fable-5']) {
    assert.deepEqual(requestFor(model, { thinking: 'enabled' }).thinking, { type: 'adaptive', display: 'summarized' }, model);
}
assert.deepEqual(requestFor('claude-haiku-4-5', { thinking: 'enabled', maxTokens: 1500 }).thinking, { type: 'enabled', budget_tokens: 1024 });
assert.equal(requestFor('claude-haiku-4-5', { thinking: 'enabled', maxTokens: 1024 }).thinking, undefined,
    'no valid budget fits under max_tokens');
assert.deepEqual(requestFor('claude-haiku-4-5', { thinking: 'disabled' }).thinking, { type: 'disabled' });

// Effort follows what the request model supports, so a summary model with fewer levels is safe.
function effortFor(model, effort) {
    const config = requestFor(model, { effort }).output_config;
    return config ? config.effort : undefined;
}
assert.equal(effortFor('claude-sonnet-4-6', 'xhigh'), 'high', 'the 4.6 models have no xhigh');
assert.equal(effortFor('claude-opus-4-6', 'max'), 'max');
assert.equal(effortFor('claude-opus-4-5', 'max'), 'high', 'Opus 4.5 tops out at high');
assert.equal(effortFor('claude-opus-4-5', 'low'), 'low');
for (const model of ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-5-haiku-latest']) {
    assert.equal(effortFor(model, 'medium'), undefined, model + ' has no effort control');
}
for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
    assert.equal(effortFor('claude-opus-4-7', level), level);
    assert.equal(effortFor('claude-sonnet-5-5', level), level);
}
assert.equal(effortFor('deepseek-chat', 'xhigh'), 'xhigh', 'third-party endpoints get the setting unchanged');
assert.equal(effortFor('claude-sonnet-4-6', 'bogus'), undefined);
// The clamped effort decides whether thinking can be turned off.
assert.deepEqual(requestFor('claude-sonnet-5-5', { thinking: 'disabled', effort: 'xhigh' }).thinking, undefined);

// Empty conversations still produce a valid first user turn.
body = toAnthropicMessagesPayload({ model: 'm', messages: [{ role: 'system', content: 'only system' }] });
assert.equal(body.system, 'only system');
assert.equal(body.messages[0].role, 'user');

// Streaming events.
const events = [
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hmm' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hel' } },
    { type: 'ping' },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } },
    { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 7 } },
    { type: 'message_stop' }
].map(parseAnthropicStreamEvent);
assert.equal(events.map(e => e.text).join(''), 'Hello');
assert.equal(events.map(e => e.cot).join(''), 'Hmm');
assert.deepEqual(events[0].usage, { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 });
assert.equal(events[8].finishReason, 'length');
assert.deepEqual(events[8].usage, { output_tokens: 7 });
assert.ok(events[9].done && !events.slice(0, 9).some(e => e.done));
assert.equal(parseAnthropicStreamEvent({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }).finishReason, 'stop');
assert.equal(parseAnthropicStreamEvent({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }).error, 'Overloaded');

// Non-streaming body.
let parsed = parseAnthropicMessageBody({
    type: 'message', stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 4 },
    content: [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text: 'A' }, { type: 'text', text: 'B' }]
});
assert.equal(parsed.content, 'AB');
assert.equal(parsed.cot, 'plan');
assert.equal(parsed.finishReason, 'stop');
assert.deepEqual(parsed.usage, { input_tokens: 3, output_tokens: 4 });
parsed = parseAnthropicMessageBody({ type: 'message', stop_reason: 'refusal', content: [] });
assert.equal(parsed.finishReason, 'refusal');
assert.equal(parsed.content, '');
parsed = parseAnthropicMessageBody({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } });
assert.equal(parsed.errorMessage, 'bad');

console.log('anthropic-protocol: passed');

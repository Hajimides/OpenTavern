import assert from 'node:assert/strict';
import { normalizePromptPostProcessingMode, postProcessPromptMessages } from '../src/prompt-phase2.mjs';

const original = [
    { role: 'system', content: 'Character' },
    { role: 'system', content: 'World' },
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Existing reply' },
    { role: 'system', content: 'Speaker: Ada', _otSource: 'groupSpeaker' },
    { role: 'system', content: 'Continue', _otSource: 'continueInstruction' },
    { role: 'assistant', content: 'Prefill', _otSource: 'assistantPrefill' }
];
const snapshot = structuredClone(original);

assert.equal(normalizePromptPostProcessingMode(undefined), 'none');
assert.equal(normalizePromptPostProcessingMode('unknown'), 'none');
assert.equal(normalizePromptPostProcessingMode('semi_user'), 'semi_user');
assert.deepEqual(postProcessPromptMessages(original, 'none'), original);
assert.equal(postProcessPromptMessages(original, 'none'), original, 'default keeps the original array');

const merged = postProcessPromptMessages(original, 'merge');
assert.deepEqual(merged.map(message => message.role), ['system', 'user', 'assistant', 'system', 'assistant']);
assert.equal(merged[0].content, 'Character\n\nWorld');
assert.equal(merged[3].content, 'Speaker: Ada\n\nContinue');
const mergedExample = postProcessPromptMessages([
    { role: 'system', content: 'Rules' },
    { role: 'system', content: '<mes_example>example</mes_example>', _isDialogueExample: true }
], 'semi');
assert.equal(mergedExample.length, 1, 'strict system prefix is a single message even with dialogue examples');
assert.match(mergedExample[0].content, /<mes_example>/);

const semi = postProcessPromptMessages(original, 'semi');
assert.deepEqual(semi.map(message => message.role), ['system', 'user', 'assistant', 'user', 'assistant']);
assert.equal(semi[3].content, 'Speaker: Ada\n\nContinue');

const finalUser = postProcessPromptMessages(original, 'semi_user', { kind: 'continue', lang: 'en' });
assert.deepEqual(finalUser.map(message => message.role), ['system', 'user', 'assistant', 'user']);
assert.match(finalUser.at(-1).content, /Speaker: Ada[\s\S]*Continue[\s\S]*Prefill/);
assert.match(finalUser.at(-1).content, /Start your next response/);
assert.ok(finalUser.every((message, index) => index === 0 || message.role !== 'system'));

const lastAssistant = postProcessPromptMessages([
    { role: 'system', content: 'Rules' },
    { role: 'user', content: 'Question' },
    { role: 'assistant', content: 'Answer' }
], 'semi_user', { kind: 'second', lang: 'en' });
assert.equal(lastAssistant.at(-2).content, 'Answer', 'actual assistant history stays intact');
assert.equal(lastAssistant.at(-1).role, 'user');
assert.match(lastAssistant.at(-1).content, /second-stage/);

const withImage = postProcessPromptMessages([
    { role: 'system', content: 'Rules' },
    { role: 'user', content: [
        { type: 'text', text: 'Describe this' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }
    ] },
    { role: 'system', content: 'Use short sentences' }
], 'semi_user');
assert.equal(withImage.at(-1).role, 'user');
assert.deepEqual(withImage.at(-1).content.map(part => part.type), ['text', 'image_url', 'text']);
assert.equal(withImage.at(-1).content[1].image_url.url, 'data:image/png;base64,AA');
assert.match(withImage.at(-1).content[2].text, /Use short sentences/);
assert.deepEqual(original, snapshot, 'all processing modes leave stored prompt messages untouched');

console.log('prompt-post-processing: passed');

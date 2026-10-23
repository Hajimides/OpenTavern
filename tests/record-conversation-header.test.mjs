import assert from 'node:assert/strict';
import { RecordValue as V } from '../src/record-value.mjs';
import { normalizeRecordConversationHeader as normalize } from '../src/record-conversation-header.mjs';
import { normalizeRecordMessageHistory } from '../src/record-message-history.mjs';
import { normalizeLegacyConversationHeader as legacy } from './helpers/legacy-conversation-header.mjs';
const card = (name, extra = {}) => ({ name, description: 'body', ...extra });
const cases = [
    {}, { group: false }, { group: { members: [] }, character: card('keep') },
    { character: card('A'), participants: [card(' a '), card('B')] },
    { character: card('A'), participants: [], characters: [card('B')] },
    { participants: [null, false, '', {}, { character: card('A'), muted: 1, order: -5, addedAt: 99 }, card('B')] },
    { group: { members: [null, card('A'), card(' a '), { character: card('B'), muted: false, custom: { preserve: true } }] } },
    { group: { members: [card('A'), card('B')], activeSpeakerName: ' B ', replyStrategy: 'list_order' } },
    { group: { members: [card('A'), card('B')], activeSpeakerName: 'removed' }, messages: [{ role: 'assistant', speaker: 'B' }] },
    { group: { members: [card('A'), card('B')] }, messages: [{ role: 'assistant', speaker: { name: 'b' } }, { role: 'assistant', stage: 'second', speaker: 'A' }] },
    { group: { members: [card('A'), card('B')] }, messages: [], _pendingResponseRegeneration: { messages: [{ role: 'assistant', speaker: 'B' }] } },
    { group: { members: [{ character: card('A'), muted: true }, { character: card('B'), muted: true }] }, _nextGroupSpeaker: { name: 'retained' } },
    { group: { members: [card('A'), card('a')] } },
    { group: 'legacy-invalid', participants: [card('A')] },
    { messages: [{ role: 'assistant', speaker: 'A' }], _pendingResponseRegeneration: { insertIndex: true, messages: [{ role: 'assistant', speaker: 'B' }] }, characters: [card('A'), card('B')] }
];
let seed = 12983;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
for (let n = 0; n < 200; n++) {
    const members = Array.from({ length: random() % 9 }, (_, i) => {
        const character = card(['A', 'B', ' a ', 'Ｃ', ' ', 'c'][random() % 6]);
        return random() % 2 ? character : { character, muted: random() % 3 === 0, order: -i, addedAt: [0, 123, 'old'][random() % 3], extra: i };
    });
    const value = { created: [0, 1, 'before'][random() % 3], messages: [{ role: 'assistant', speaker: ['B', 'A', { name: 'Ｃ' }][random() % 3] }],
        worldInfoActivationOverride: ['off', 'constant', 'default', null, {}, false][random() % 6] };
    if (n % 2) value.group = { members, activeSpeakerName: ['', 'a', 'B', false, ['b'], {}, 'missing'][random() % 7],
        replyStrategy: ['list_order', 'sticky', 'random', null][random() % 4], generationMode: n % 3 ? '' : 'merge' };
    else { value.participants = members; value.character = n % 3 ? card('Existing') : null; }
    cases.push(value);
}
for (let i = 0; i < cases.length; i++) {
    const expected = legacy(cases[i]); let sequence = 0;
    const view = V.value(structuredClone(cases[i]));
    await normalize(view, { makeId: () => 'new-' + ++sequence, now: () => 123456 });
    assert.deepEqual(JSON.parse(JSON.stringify(await view.native())), expected.result, 'header fixture ' + i);
    assert.equal(sequence, expected.sequence, 'header id sequence ' + i);
}
// An unreadable stored card body must survive normalization and emission through
// copy references. This guards against a hidden whole-card decode/clone.
const bodyRef = { node: 'json:0000000000000001', kind: 'scalar' };
const reader = { generationId: 'large-card', async *readRecord() { throw new Error('Card body decoded'); } };
const body = V.from(reader, bodyRef);
const view = V.value({ participants: [card('A', { description: body, avatar: body }), card('B', { first_mes: body })],
    messages: [{ role: 'assistant', speaker: 'B', content: body }] });
await normalize(view);
let copied = 0;
const writer = {
    async copy(source, ref) { assert.equal(source, reader); assert.equal(ref, bodyRef); copied++; return '<shared>'; },
    async value(value) { return value; },
    async object(entries) { const result = {}; for await (const { key, child } of entries) result[key] = child; return result; },
    async array(entries) { const result = []; for await (const child of entries) result.push(child); return result; }
};
const emitted = await view.emit(writer);
assert.equal(emitted.group.activeSpeakerName, 'B');
assert.equal(emitted.group.members[0].character.description, '<shared>');
assert.equal(copied, 5); // Three card fields, next speaker first_mes, message content.
// Header recovery must precede speaker selection and be idempotent with history.
const pending = V.value(cases[10]); let ids = 0;
const options = { makeId: () => 'new-' + ++ids, now: () => 123456 };
await normalize(pending, options); await normalizeRecordMessageHistory(pending, options);
assert.equal((await (await pending.get('messages')).items()).length, 1);
assert.equal(await (await (await pending.get('group')).get('id')).native(), 'new-1');
assert.equal(await (await (await (await pending.get('messages')).get(0)).get('id')).native(), 'new-2');
for (const input of [{ participants: [card(7)] }, { group: { members: [card('A'), card('B')], activeSpeakerName: { toString: false } } }]) {
    assert.throws(() => legacy(input));
    await assert.rejects(normalize(V.value(input)), TypeError);
}
const abort = new AbortController(); abort.abort();
await assert.rejects(normalize(V.value({}), { signal: abort.signal }), { name: 'AbortError' });
let yields = 0;
await assert.rejects(normalize(V.value({ participants: [card('A'), card('B')] }), {
    signal: abort.signal, yieldAfterMs: 0, yieldToHost: async () => yields++
}), { name: 'AbortError' });
assert.equal(yields, 0);
const during = new AbortController();
await assert.rejects(normalize(V.value({ participants: [card('A'), card('B')] }), {
    signal: during.signal, yieldAfterMs: 0, yieldToHost: async () => { yields++; during.abort(); }
}), { name: 'AbortError' });
assert.equal(yields, 1);
console.log('Record conversation headers: ' + cases.length + ' page differential fixtures, shared card bodies, pending order and cancellation passed');

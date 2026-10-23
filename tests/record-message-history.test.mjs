import assert from 'node:assert/strict';
import { RecordValue } from '../src/record-value.mjs';
import { normalizeRecordMessageHistory } from '../src/record-message-history.mjs';
import { normalizeLegacyMessageHistory as legacy } from './helpers/legacy-message-history.mjs';
const cases = [
    { messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'reply' }] },
    { updated: 10, messages: [{ id: 'u', role: 'user', content: 'same', editHistory: ['old', 'same', null, {}, { content: 0 }] },
        { id: 'a', role: 'assistant', content: 'current', responseVersions: ['legacy', {}, { id: 'r', created: '23', message: { content: 'old', _hidden: 1 }, userMessageId: 1, userVersionId: 2, userContent: false }] }] },
    { created: 20, messages: [{ role: 'user', content: '', userVersions: [{ id: 'v', content: 'preserve', createdAt: 'bad' }], activeUserVersion: 0, editedAt: '12' },
        { role: 'assistant', content: 'old', swipes: [null, false, 'zero', 'one'], swipe_id: 1, responseVersions: [null, 1, { linkedMessages: [{ id: 's', content: 'second', responseVersions: ['v'], activeResponseVersion: 0 }] }], activeResponseVersion: '99' }] },
    { messages: [{ id: 'u', role: 'user', content: [null, 'a', ['b', 1], { x: 2 }], userVersions: [{ id: 'v', content: 'no' }], activeUserVersion: -1 },
        { role: 'assistant', stage: 'main', content: 'a', swipes: [null, 4] }], favoriteMessageIds: ['u', 'u', 'gone', 0] },
    { updated: 'bad', messages: [{ role: 'user', content: 'x', userVersions: [{ content: 'y', createdAt: 'bad' }, { content: 'x', editedAt: 0 }], editedAt: 'bad' }] },
    { messages: [{ id: 'u0', role: 'user', content: 'before main' }, { id: 'main', role: 'assistant', content: 'main' },
        { id: 'u1', role: 'user', content: 'later user' }, { role: 'assistant', stage: 'second', parentId: 'main', content: 'second', responseVersions: [] }] },
    { messages: [{ id: 'u0', role: 'user', content: 'before second' }, { id: 'second', role: 'assistant', stage: 'second', parentId: 'future', content: 'second' },
        { role: 'user', content: 'before future' }, { id: 'future', role: 'assistant', content: 'future main' }] },
    { messages: [{ role: 'user', content: 'now' }], _pendingResponseRegeneration: { insertIndex: 0.5, messages: [{ role: 'assistant', content: 'restored' }] } },
    { messages: [{ id: 'system', role: 'system', content: 'x' }, { id: 4, messageId: 'alias', role: 'user', content: 'x' }, null, false, '', 'str', 7, [], {}], favoriteMessageIds: ['system', 4, '4', 'alias', {}, 'missing'] },
    { messages: [{ role: 'user', content: '😀', userVersions: ['😀'], activeUserVersion: -1 }, { role: 'assistant', responseVersions: [{ message: [1, 'x'], linkedMessages: ['ab', [], null, false] }] }] },
    { created: '0', messages: [{ role: 'user', content: false, createdAt: '0', userVersions: ['x', { content: '' }], activeUserVersion: true }] },
    { messages: [{ id: 'dup', role: 'user', content: 'first' }, { id: 'dup', role: 'assistant', content: 'second' }, { role: 'assistant', stage: 'second', parentId: 'dup' }] },
    { messages: [], _pendingResponseRegeneration: { insertIndex: 10, messages: [{ role: 'user', content: 'restored', userVersions: [{ content: 'old' }] }] } }
];
let seed = 492341;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
for (let n = 0; n < 100; n++) {
    const messages = [];
    for (let i = 0; i < 1 + n % 11; i++) {
        const role = random() % 3 === 0 ? 'user' : 'assistant';
        const message = { role, content: ['text', '', '😀', 0, null, ['x', 1]][random() % 6] };
        if (random() % 2) message.id = `m-${i}`;
        if (random() % 3 === 0) message.createdAt = [0, 'bad', 12, '34'][random() % 4];
        if (role === 'user') {
            message.userVersions = ['old', { id: 'v', content: ['text', '😀', 0][random() % 3] }, null, {}];
            message.activeUserVersion = [0, -1, 8, '1'][random() % 4];
        } else {
            if (random() % 2) message.responseVersions = ['old', { message: { content: 'old', _cache: 1 } }, false];
            if (random() % 3 === 0) { message.stage = 'second'; message.parentId = 'm-0'; }
            if (random() % 2) message.swipes = [null, 'swipe', 'next'];
        }
        messages.push(message);
    }
    cases.push({ updated: n, messages, favoriteMessageIds: ['m-0', 'm-1', 'm-1', 'missing'] });
}
for (let i = 0; i < cases.length; i++) {
    const expected = legacy(cases[i]); let sequence = 0;
    const view = RecordValue.value(structuredClone(cases[i]));
    await normalizeRecordMessageHistory(view, { makeId: () => 'new-' + ++sequence, now: () => 123456 });
    const actual = JSON.parse(JSON.stringify(await view.native()));
    assert.deepEqual(actual, expected.result, 'fixture ' + i);
    assert.equal(sequence, expected.sequence, 'id order ' + i);
}
const invalidCoercion = { messages: [{ role: 'user', content: { toString: 'not callable' } }] };
assert.throws(() => legacy(invalidCoercion));
await assert.rejects(normalizeRecordMessageHistory(RecordValue.value(invalidCoercion)), TypeError);
const abort = new AbortController(); abort.abort();
await assert.rejects(normalizeRecordMessageHistory(RecordValue.value({ messages: [] }), { signal: abort.signal }), { name: 'AbortError' });
console.log('Record message history: ' + cases.length + ' differential fixtures against existing version/link/recovery/favorite functions passed');

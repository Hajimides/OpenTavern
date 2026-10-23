import assert from 'node:assert/strict';
import { RecordValue as V } from '../src/record-value.mjs';
import { recordJsonText, recordSummaryMessageRevision, normalizeRecordSummaries } from '../src/record-summary.mjs';
import { summaryMessageRevision } from '../src/prompt-phase2.mjs';
import { normalizeLegacyRecordSummaries as legacy } from './helpers/legacy-record-summaries.mjs';
const message = (id, content = 'body', extra = {}) => ({ id, role: 'user', content, ...extra });
const source = msg => ({ id: msg.id, revision: summaryMessageRevision(msg) });
const messages = [message('a'), message('b', 'reply', { role: 'assistant' }), message('c')];
const v2 = (sources, extra = {}) => ({ id: 'summary', text: 'summary', summaryVersion: 2, status: 'valid', sourceMessages: sources, ...extra });
const cases = [
    {}, { messages: [], summaries: [] },
    { messages, summaries: [v2(messages.map(source))] },
    { messages, summaries: [{ text: 'old', coveredStart: 0, coveredEnd: 2 }] },
    { messages, summaries: [v2([source(messages[0]), source(messages[2])])] },
    { messages, summaries: [v2([source(messages[2]), source(messages[0])])] },
    { messages, summaries: [v2([{ id: 'a', revision: 'stale' }])] },
    { messages, summaries: [v2(messages.map(source), { status: 'unverified' }), v2(messages.map(source), { created: 2 })] },
    { messages, summaries: [null, false, 'text', 123, [], {}, { id: '__proto__', status: 'valid', text: 'old', coveredStart: 0, coveredEnd: 0 }] },
    { messages: [messages[0], message('img', [{ type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }]), messages[2]],
        summaries: [v2([source(messages[0]), source(messages[2])])] },
    { messages: [message('a'), message('a', 'last')], summaries: [v2([source(message('a', 'last'))])] },
    { messages: [message('a', 'first'), message('a', 'last', { role: 'system' })], summaries: [v2([source(message('a', 'first'))])] },
    { messages: [message(0)], summaries: [v2([source(message(0))])] },
    { messages: [message('a', 'first'), { role: 'system', content: 'system' }, message('c', 'last')],
        summaries: [{ text: 'old', coveredStart: 0, coveredEnd: 1, status: 'valid' }] }
];
let seed = 61317;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
for (let n = 0; n < 150; n++) {
    const list = Array.from({ length: 1 + random() % 10 }, (_, i) => message('m-' + i,
        ['body', '', ' \t\n', ['text', { text: '你好' }], { data: true }][random() % 5], {
            role: ['user', 'assistant', 'system'][random() % 3], stage: random() % 7 ? 'main' : 'second',
            attachments: random() % 6 ? [] : [{ type: 'image', dataUrl: 'data:x' }], activeUserVersion: random() % 3
        }));
    const summaries = Array.from({ length: 1 + random() % 6 }, (_, i) => {
        const first = random() % list.length, last = random() % list.length;
        const base = { id: ['good', '__proto__', '', 'dup'][random() % 4], text: random() % 8 ? '摘要' : ' ',
            status: ['valid', 'unverified', 'invalid', '', 'superseded'][random() % 5], created: ['bad', '5', 1, 0][random() % 4] };
        return i % 2 ? { ...base, coveredStart: first, coveredEnd: last } :
            v2(list.slice(first, last + 1).map(source), base);
    });
    cases.push({ messages: list, summaries });
}
for (let i = 0; i < cases.length; i++) {
    const expected = legacy(cases[i]), view = V.value(structuredClone(cases[i])); let sequence = 0;
    const result = await normalizeRecordSummaries(view, { makeId: () => 'new-' + ++sequence });
    assert.deepEqual(JSON.parse(JSON.stringify(await view.native())), expected.result, 'summary fixture ' + i);
    assert.equal(result.summaryCoverageRecovered, expected.recovered, 'recovery flag ' + i);
    assert.equal(sequence, expected.sequence, 'summary id sequence ' + i);
}
const contents = ['x'.repeat(4095) + '😀' + '\ud800x\udc00', ['\ud800', '\udc00', { text: '\n你好' }],
    [{ text: 'yes' }, null, false, ['ignore'], '!', { text: 5 }], { a: 1 }, null, false, 12];
for (const content of contents) {
    const msg = message('id', content, { speaker: { name: 'a' }, stage: 'main', editedAt: 0,
        attachments: [{ kind: 'file', name: 'a', text: '\ud800\udc00' }] });
    assert.equal(await recordSummaryMessageRevision(V.value(msg)), summaryMessageRevision(msg));
}
const largeText = '你'.repeat(1024 * 1024) + '😀\ud800';
const bytes = new TextEncoder().encode(JSON.stringify(largeText));
const reader = { generationId: 'large-summary', async *readRecord() {
    for (let n = 0; n < bytes.length; n += 240 * 1024) yield bytes.subarray(n, n + 240 * 1024);
} };
const body = V.from(reader, { node: 'json:0000000000000001', kind: 'scalar' });
const msg = message('large', largeText, { attachments: [{ type: 'file', data: largeText }] });
const stored = V.value(message('large', body, { attachments: [{ type: 'file', data: body }] }));
// native() must never be used for a large record, even when hashing attachments.
body.native = async () => { throw new Error('Whole large field decoded'); };
assert.equal(await recordSummaryMessageRevision(stored), summaryMessageRevision(msg));
assert.equal(body.loaded, false);
let json = '';
for await (const chunk of recordJsonText(V.value({ weird: '\ud800', missing: undefined, array: [undefined, NaN, Infinity], '1': true }))) json += chunk;
assert.equal(json, JSON.stringify({ weird: '\ud800', missing: undefined, array: [undefined, NaN, Infinity], '1': true }));
const abort = new AbortController(); abort.abort();
await assert.rejects(normalizeRecordSummaries(V.value({}), { signal: abort.signal }), { name: 'AbortError' });
let checks = 0;
await assert.rejects(recordSummaryMessageRevision(stored, { checkpoint: async () => {
    if (++checks === 10) throw new DOMException('cancelled', 'AbortError');
} }), { name: 'AbortError' });
console.log('Record summaries: ' + cases.length + ' page differential fixtures, exact streamed UTF-16 fingerprints and large-field guards passed');

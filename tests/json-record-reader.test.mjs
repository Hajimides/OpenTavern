import assert from 'node:assert/strict';
import { readJsonRecords } from '../src/json-record-reader.mjs';
const encoder = new TextEncoder();
function* chunks(bytes, width) { for (let i = 0; i < bytes.length; i += width) yield bytes.subarray(i, i + width); }
function objectSink() {
    return {
        beginContainer: kind => kind === 'array' ? [] : {},
        append: (handle, key, child) => Object.defineProperty(handle, key, { value: child, writable: true, enumerable: true, configurable: true }),
        endContainer: value => value,
        scalar: async source => {
            const parts = []; for await (const chunk of source) parts.push(chunk);
            return JSON.parse(new TextDecoder().decode(Buffer.concat(parts)));
        }
    };
}
async function parse(text, width, options) {
    const bytes = typeof text === 'string' ? encoder.encode(text) : text;
    return readJsonRecords(chunks(bytes, width), objectSink(), options);
}
const strings = ['{}', '[]', 'null', 'true', 'false', '0', '-0', '1e400', '-12.34e-5', '"你好😀é"',
    '"\\ud800x\\udc00"', '{"x":1,"x":[2],"__proto__":{"a":3},"constructor":4}',
    '[{},[],true,null,false,-0,1e-5]', ' \n\t{"a":{"b":[]},"c":"quote\\\"slash\\\\\\n"}\r ',
    '{"2":"two","1":"one","a":1,"a":2}'];
for (let n = 0; n < 100; n++) {
    const v = { [n]: Array.from({ length: n % 13 }, (_, i) => ({ text: '份😀"\\\n'.repeat(i), number: n * i / 7, flag: i % 2 === 0 })) };
    strings.push(JSON.stringify(v));
}
for (const text of strings) {
    for (const width of [1, 2, 3, 7, 127, 4096]) {
        const result = await parse(text, width);
        assert.deepEqual(result, JSON.parse(text));
        assert.equal(JSON.stringify(result), JSON.stringify(JSON.parse(text)));
    }
}
const invalid = ['', ' ', '{', '[', '[1,]', '{"x":1,}', '{x:1}', '{"x" 1}', '[1 2]', 'true false',
    '+1', '01', '-01', '1.', '.5', '1e', '1e+', '--1', 'nan', 'Infinity', 'undefined', 'trueX', 'fals',
    '"\\x"', '"\\u12x4"', '"\\u123"', '"raw\nnewline"', '"unterminated', ']', '}', ',', ':', '\ufeff\ufeff{}'];
for (const text of invalid) for (const width of [1, 2, 7, 4096]) {
    await assert.rejects(parse(text, width), e => e.backupReadCode === 'BACKUP_SYNTAX', `${text}/${width}`);
}
// Deterministic syntax fuzz against JSON.parse, including mutated punctuation and literals.
let seed = 346523;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
for (let i = 0; i < 500; i++) {
    const base = strings[random() % strings.length];
    const pos = random() % (base.length + 1);
    const text = base.slice(0, pos) + ['}', '[', ',', ':', '"', '\\', '0', 'x', '\n', ''][random() % 10] + base.slice(pos + random() % 2);
    let expected, invalid = false;
    try { expected = JSON.parse(new TextDecoder().decode(encoder.encode(text))); } catch (_) { invalid = true; }
    if (invalid) await assert.rejects(parse(text, 3), e => e.backupReadCode === 'BACKUP_SYNTAX');
    else assert.deepEqual(await parse(text, 3), expected);
}
for (const bytes of [new Uint8Array([0xef, 0xbb, 0xbf, 123, 125]), new Uint8Array([34, 0xc3, 40, 34]),
    new Uint8Array([34, 0xf0, 0x9f, 0x98, 0x80, 34]), new Uint8Array([34, 0xef, 0xbb, 0xbf, 34])]) {
    for (const width of [1, 2, 4]) assert.deepEqual(await parse(bytes, width), JSON.parse(new TextDecoder().decode(bytes)));
}
for (const bytes of [new Uint8Array([0xef]), new Uint8Array([0xef, 0xbb]), new Uint8Array([0xef, 0x20])]) {
    await assert.rejects(parse(bytes, 1), e => e.backupReadCode === 'BACKUP_SYNTAX');
}
await assert.rejects(parse('[[]]', 1, { maxDepth: 1 }), e => e.backupReadCode === 'BACKUP_DEPTH_TOO_LARGE');
assert.deepEqual(await parse('[0]', 1, { maxDepth: 1 }), [0]);
await assert.rejects(parse('"long"', 2, { maxScalarBytes: 5 }), e => e.backupReadCode === 'BACKUP_ENTRY_TOO_LARGE');
await assert.rejects(parse('{"long":0}', 2, { maxScalarBytes: 5 }), e => e.backupReadCode === 'BACKUP_ENTRY_TOO_LARGE');
await assert.rejects(parse(new Uint8Array([34, 0xff, 0xff, 34]), 1, { maxScalarBytes: 4 }), e => e.backupReadCode === 'BACKUP_ENTRY_TOO_LARGE');
await assert.rejects(parse('true', 4, { maxInputBytes: 3 }), e => e.backupReadCode === 'BACKUP_READ_FAILED');
for (const options of [{ maxDepth: 0 }, { maxScalarBytes: NaN }, { maxInputBytes: Infinity }, { yieldAfterMs: -1 }]) await assert.rejects(parse('{}', 1, options), RangeError);
let sourceClosed = false;
async function* abortable() { try { yield encoder.encode('[123,456]'); } finally { sourceClosed = true; } }
const controller = new AbortController();
await assert.rejects(readJsonRecords(abortable(), { ...objectSink(), append() { controller.abort(); } }, { signal: controller.signal }), { name: 'AbortError' });
assert.ok(sourceClosed);
await assert.rejects(readJsonRecords(chunks(encoder.encode('123'), 1), { scalar: () => 123 }), e => e.backupReadCode === 'BACKUP_SINK_INCOMPLETE');
// A sink pauses after its first chunk. No later source window may be requested
// until it resumes, and all yielded buffers must remain owned by the recipient.
let pulls = 0, resume;
const gate = new Promise(resolve => { resume = resolve; });
async function* reused() {
    const buffer = new Uint8Array(240 * 1024); buffer.fill(97); buffer[0] = 34;
    pulls++; yield buffer;
    buffer.fill(98); buffer[buffer.length - 1] = 34; pulls++; yield buffer;
}
let reached;
const stopped = new Promise(resolve => { reached = resolve; });
const reading = readJsonRecords(reused(), { scalar: async source => {
    let first;
    for await (const chunk of source) {
        if (!first) { first = chunk; reached(); await gate; }
        assert.equal(first[1], 97);
    }
} });
await stopped; assert.equal(pulls, 1); resume(); await reading; assert.equal(pulls, 2);
console.log('JSON record reader: differential grammar, UTF-8, budgets, cancellation and source backpressure passed');

import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createFullBackupByteStream, writeFullBackupStream } from '../src/full-backup-stream.mjs';

async function collect(value, options = {}) {
    const chunks = [];
    for await (const chunk of createFullBackupByteStream(value, options)) {
        assert.ok(chunk.length > 0 && chunk.length <= (options.chunkBytes || 240 * 1024));
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

// Differential checks against the actual existing backup builder/replacer.
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function section(start, end) {
    const a = html.indexOf(start);
    const b = html.indexOf(end, a);
    assert.ok(a >= 0 && b > a);
    return html.slice(a, b);
}
const runtime = { Blob };
vm.createContext(runtime);
vm.runInContext(section('function isDerivedPersistenceKey(', 'function isSafeStorageId('), runtime);
vm.runInContext(section('function backupJsonReplacer(', 'function waitForPaint('), runtime);
const replacer = runtime.backupJsonReplacer;
const sample = {
    version: 4, stateSchemaVersion: 1, type: 'opentavern-full-export',
    settings: { apiKey: '', sillyTavernPresetLibrary: { note: '预设😀' } },
    conversations: [{ id: 'a', messages: [{ role: 'assistant', content: '你好', responseVersions: [{ message: { content: '旧回复' } }] }], streamingDraft: 'skip' }],
    conversationOrder: ['a'], characters: { a: { name: '角色' } }, worldBooks: {}, charactersMigrated: true
};
const oldText = await runtime.buildFullBackupBlob(sample).text();
for (const chunkBytes of [1, 2, 3, 7, 4096, 245760]) {
    assert.equal(await collect(sample, { replacer, chunkBytes }), oldText);
}

const strings = ['"\\\n\t\b\f\r\u0000', '中文😀é', '\ud800', '\udc00', '\ud800x\udc00',
    'x'.repeat(4095) + '😀' + 'y'.repeat(4095) + '\ud800', '\u2028\u2029'];
const values = [null, true, -0, NaN, Infinity, { a: undefined, b: () => {}, c: Symbol('x') },
    [undefined, , Symbol('x')], new Date('2026-10-22T00:00:00Z'),
    [new Number(4), new String('boxed'), new Boolean(false)], ...strings];
for (const value of values) {
    for (const chunkBytes of [1, 3, 101]) assert.equal(await collect(value, { chunkBytes }), JSON.stringify(value));
}
assert.equal(await collect({ [strings[5]]: strings[5] }), JSON.stringify({ [strings[5]]: strings[5] }));
const unsafe = JSON.parse('{"__proto__":{"polluted":1},"nested":{"constructor":2,"prototype":3,"good":4}}');
assert.equal(await collect(unsafe, { replacer }), JSON.stringify(unsafe, replacer));
assert.equal({}.polluted, undefined);
const withToJSON = { item: { toJSON(key) { return { key, value: 2 }; } } };
function contextualReplacer(key, value) {
    return key === 'value' && this.key === 'item' ? value + 1 : value;
}
assert.equal(await collect(withToJSON, { replacer: contextualReplacer }), JSON.stringify(withToJSON, contextualReplacer));
const shared = { text: 'shared' };
assert.equal(await collect([shared, shared]), JSON.stringify([shared, shared]));
const cyclic = {}; cyclic.self = cyclic;
await assert.rejects(collect(cyclic), /Circular/);
await assert.rejects(collect({ a: 1n }), /BigInt/);
await assert.rejects(collect(Object(1n)), /BigInt/);
await assert.rejects(collect(undefined), /root/);
await assert.rejects(collect({ a: { b: {} } }, { maxDepth: 2 }), /nesting/);
for (const chunkBytes of [0, -1, NaN, Infinity, 245761, 1.5]) await assert.rejects(collect({}, { chunkBytes }), /chunk size/);

// Restore budgets count encoded JSON scalars (including quotes and escaping),
// independently of container size, output chunk boundaries, and UTF-16 length.
for (const value of [...strings, '', 12345, null, false]) {
    const encoded = JSON.stringify(value);
    const size = Buffer.byteLength(encoded);
    for (const chunkBytes of [1, 137]) {
        assert.equal(await collect(value, { maxScalarBytes: size, chunkBytes }), encoded);
        await assert.rejects(collect(value, { maxScalarBytes: size - 1, chunkBytes }), error =>
            error.exportCode === 'EXPORT_ENTRY_TOO_LARGE' && error.exportDetails.path === '' &&
            error.exportDetails.limitBytes === size - 1);
    }
}
for (const maxScalarBytes of [0, -1, NaN, Infinity, 1.5]) {
    await assert.rejects(collect({}, { maxScalarBytes }), /scalar budget/);
}
const manySmallScalars = { a: Array.from({ length: 1000 }, () => '中😀') };
assert.equal(await collect(manySmallScalars, { maxScalarBytes: 9 }), JSON.stringify(manySmallScalars));
// Dense records reuse short tokens, then exceed the encoding cache's capacity.
// An append owns its output: mutating it cannot corrupt a later cached token.
const dense = Array.from({ length: 700 }, (_, i) => ({ name: '中😀', unique: 'value-' + i,
    short: '界'.repeat(i % 2 ? 64 : 65), escaped: '"\\\ud800', enabled: true }));
const denseParts = [];
await writeFullBackupStream(dense, async (bytes, offset) => {
    denseParts.push(Buffer.from(bytes)); bytes.fill(0);
    return { success: true, writtenBytes: offset + bytes.length };
}, { chunkBytes: 137 });
assert.equal(Buffer.concat(denseParts).toString('utf8'), JSON.stringify(dense));
await assert.rejects(collect({ a: [{ b: '中😀' }] }, { maxScalarBytes: 8 }), error =>
    error.exportCode === 'EXPORT_ENTRY_TOO_LARGE' && error.exportDetails.path === 'a[0].b');
await assert.rejects(collect({ ['中😀']: 1 }, { maxScalarBytes: 8 }), error =>
    error.exportCode === 'EXPORT_ENTRY_TOO_LARGE' && error.exportDetails.path === '.<key>');
let acceptedBytes = 0;
await assert.rejects(writeFullBackupStream(['ok', 'x'.repeat(5000)], async (bytes, offset) => {
    acceptedBytes += bytes.length;
    return { success: true, writtenBytes: offset + bytes.length };
}, { chunkBytes: 32, maxScalarBytes: 4500 }), { exportCode: 'EXPORT_ENTRY_TOO_LARGE' });
assert.ok(acceptedBytes > 0, 'failure after partial writes must propagate to the task for cleanup');

let seed = 42;
function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; }
function randomValue(depth = 0) {
    const n = Math.floor(random() * (depth > 3 ? 4 : 6));
    if (n === 0) return null;
    if (n === 1) return random() * 100;
    if (n === 2) return strings[Math.floor(random() * strings.length)];
    if (n === 3) return random() > 0.5;
    if (n === 4) return Array.from({ length: 4 }, () => randomValue(depth + 1));
    return { a: randomValue(depth + 1), b: randomValue(depth + 1) };
}
for (let i = 0; i < 50; i++) {
    const value = randomValue();
    assert.equal(await collect(value, { chunkBytes: 137 }), JSON.stringify(value));
}

// Cancellation before work, inside a host yield, and while waiting for an ACK.
const aborted = new AbortController(); aborted.abort();
await assert.rejects(collect(sample, { signal: aborted.signal }), { name: 'AbortError' });
const atYield = new AbortController();
await assert.rejects(collect(sample, { signal: atYield.signal, yieldAfterMs: 0, yieldToHost: async () => atYield.abort() }), { name: 'AbortError' });
let appendCalls = 0;
const atAck = new AbortController();
await assert.rejects(writeFullBackupStream(sample, async (bytes, offset) => {
    appendCalls++; atAck.abort(); return { success: true, writtenBytes: offset + bytes.length };
}, { chunkBytes: 3, signal: atAck.signal }), { name: 'AbortError' });
assert.equal(appendCalls, 1);
for (const result of [true, { success: false }, { success: true, writtenBytes: 2 }]) {
    await assert.rejects(writeFullBackupStream(sample, async () => result, { chunkBytes: 3 }), /acknowledgement/);
}
await assert.rejects(writeFullBackupStream(sample, async () => { throw new Error('disk full'); }), /disk full/);

// A stalled append cannot trigger the next append or read later fields.
let release;
let readLater = false;
let calls = 0;
const pending = writeFullBackupStream({ first: 'x'.repeat(1000), get later() { readLater = true; return 1; } },
    async (bytes, offset) => {
        calls++;
        if (calls === 1) await new Promise(resolve => { release = resolve; });
        return { success: true, writtenBytes: offset + bytes.length };
    }, { chunkBytes: 32 });
while (!release) await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(calls, 1); assert.equal(readLater, false);
release(); await pending;
assert.equal(readLater, true);

// Large fields: retain no output, compare a running hash against an independent
// expected serialization. This also exercises output buffer ownership and timers.
const large = { content: '中文😀"\\'.repeat(300000) };
const expected = JSON.stringify(large);
const hash = createHash('sha256');
let hostYields = 0;
const progress = [];
const total = await writeFullBackupStream(large, async (bytes, offset) => {
    hash.update(bytes); return { success: true, writtenBytes: offset + bytes.length };
}, { onProgress: n => progress.push(n), yieldAfterMs: 1,
    yieldToHost: async () => { hostYields++; await new Promise(resolve => setTimeout(resolve, 0)); } });
assert.equal(total, Buffer.byteLength(expected));
assert.equal(hash.digest('hex'), createHash('sha256').update(expected).digest('hex'));
assert.ok(hostYields > 0);
assert.equal(progress.at(-1), total);
assert.ok(progress.every((n, i) => i === 0 || n > progress[i - 1]));
// Fail if the implementation regresses to serializing a whole entity/string.
const originalStringify = JSON.stringify;
try {
    JSON.stringify = value => {
        assert.ok(value === null || typeof value !== 'object', 'whole entity serialization');
        assert.ok(typeof value !== 'string' || value.length <= 4096, 'whole string serialization');
        return originalStringify(value);
    };
    await writeFullBackupStream(large, async (bytes, offset) => ({ success: true, writtenBytes: offset + bytes.length }));
} finally {
    JSON.stringify = originalStringify;
}
const skipped = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['skip' + i, 1]));
const skippedAbort = new AbortController();
let checkpoints = 0;
await assert.rejects(collect(skipped, { replacer: (k, v) => k ? undefined : v, signal: skippedAbort.signal,
    yieldAfterMs: 0, yieldToHost: async () => { if (++checkpoints === 10) skippedAbort.abort(); } }), { name: 'AbortError' });
console.log('full backup stream: differential, Unicode, backpressure, cancellation, ACK and large-field checks passed');

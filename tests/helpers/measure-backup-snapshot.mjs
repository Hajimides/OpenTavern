// Diagnostic for the existing persistence snapshot, not an approved export lease.
// Run separate processes for text-heavy and object-heavy data shapes.
// node --expose-gc --max-old-space-size=3072 tests/helpers/measure-backup-snapshot.mjs --shape text --mib 600
// node --expose-gc --max-old-space-size=3072 tests/helpers/measure-backup-snapshot.mjs --shape dense --messages 200000
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createFullBackupByteStream } from '../../src/full-backup-stream.mjs';

const args = process.argv.slice(2);
function arg(key, fallback) { const i = args.indexOf(key); return i < 0 ? fallback : args[i + 1]; }
const shape = arg('--shape', 'text');
assert.ok(['text', 'dense'].includes(shape));
const mib = Number(arg('--mib', 600));
const count = shape === 'text' ? Math.ceil(mib * 1024 * 1024 / 65536) : Number(arg('--messages', 200000));
assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 2000000);
const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
const capture = new Function(`${['isDerivedPersistenceKey', 'isUnsafePersistenceKey',
    'cloneForPersistence', 'preparePersistableSnapshot'].map(extract).join('\n')}
    return preparePersistableSnapshot;`)();
const source = { type: 'opentavern-full-export', conversations: [{ id: 'large', messages: [] }],
    settings: { apiKey: '' }, characters: {}, worldBooks: {} };
const rowText = JSON.stringify({ role: 'assistant', content: shape === 'text' ? 'x'.repeat(65536) : 'short message',
    responseVersions: [{ id: 'version', message: { content: 'old', extra: { a: [1, 2, 3] } } }],
    data: { variables: { test: 1 } } });
// JSON.parse each row to ensure the source owns distinct strings/containers;
// reusing one content reference would understate the source allocation.
for (let i = 0; i < count; i++) source.conversations[0].messages.push(JSON.parse(rowText));
async function digest(value) {
    const hash = createHash('sha256'); let bytes = 0;
    for await (const chunk of createFullBackupByteStream(value)) { hash.update(chunk); bytes += chunk.length; }
    return { bytes, sha256: hash.digest('hex') };
}
const expected = await digest(source);
global.gc?.();
const before = process.memoryUsage();
const started = performance.now();
const snapshot = capture(source).data;
const captureMs = performance.now() - started;
const after = process.memoryUsage();
global.gc?.();
const retained = process.memoryUsage();

// Mutate every kind of reachable container and release the original conversation.
const originalFirst = source.conversations[0].messages[0];
originalFirst.content = 'changed';
originalFirst.responseVersions[0].message.extra.a.push(4);
originalFirst.data.variables.test = 2;
source.conversations.length = 0;
source.settings.apiKey = 'never in snapshot';
source.characters.new = {};
await new Promise(resolve => setImmediate(resolve));
const actual = await digest(snapshot);
assert.deepEqual(actual, expected);
assert.deepEqual(snapshot.conversations[0].messages[0].responseVersions[0].message.extra.a, [1, 2, 3]);
console.log(JSON.stringify({ runtime: process.version, shape, messages: count, ...actual, captureMs,
    beforeHeap: before.heapUsed, afterHeap: after.heapUsed, retainedHeap: retained.heapUsed,
    heapDelta: retained.heapUsed - before.heapUsed, beforeRss: before.rss, afterRss: after.rss,
    retainedRss: retained.rss, verified: true }));

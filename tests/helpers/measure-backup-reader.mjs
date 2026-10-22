// Node-only diagnostic. Generates one conversation incrementally, reads it with
// the actual page parser, then hashes a re-export. This is not Android acceptance.
// node --expose-gc --max-old-space-size=2048 tests/helpers/measure-backup-reader.mjs --mib 300
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFullBackupByteStream } from '../../src/full-backup-stream.mjs';

const args = process.argv.slice(2);
function arg(name, fallback) { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; }
const mib = Number(arg('--mib', 300));
if (!Number.isFinite(mib) || mib < 1 || mib > 2048) throw Error('--mib must be between 1 and 2048');
const html = fs.readFileSync(arg('--html', new URL('../../index.html', import.meta.url)), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    const rest = html.slice(start);
    const next = rest.indexOf('\nfunction ', 1);
    const nextAsync = rest.indexOf('\nasync function ', 1);
    return rest.slice(0, Math.min(...[next, nextAsync].filter(n => n >= 0)));
}
const createParser = new Function(`
    var FULL_BACKUP_FRAGMENT_MAX_BYTES = 256 * 1024 * 1024;
    var FULL_BACKUP_SPLIT_FIELDS = ['conversations', 'characters', 'worldBooks'];
    ${['makeFullBackupReadError', 'defineParsedProperty', 'createFullBackupParser'].map(extract).join('\n')}
    return createFullBackupParser;
`)();
const parser = createParser();
const content = 'x'.repeat(48 * 1024) + '你好😀\\"\n'.repeat(1024);
const message = Buffer.from(JSON.stringify({ role: 'assistant', content, responseVersions: [{ message: { content: 'old😀' } }] }));
const header = Buffer.from('{"type":"opentavern-full-export","settings":{"apiKey":""},"conversations":[{"id":"large","messages":[');
const footer = Buffer.from(']}],"characters":{},"worldBooks":{}}');
const count = Math.ceil(mib * 1024 * 1024 / (message.length + 1));
const hash = createHash('sha256');
global.gc?.();
const baseline = process.memoryUsage();
let peakRss = baseline.rss, peakHeap = baseline.heapUsed, bytes = 0;
function push(chunk) {
    parser.push(chunk); hash.update(chunk); bytes += chunk.length;
    const memory = process.memoryUsage();
    peakRss = Math.max(peakRss, memory.rss); peakHeap = Math.max(peakHeap, memory.heapUsed);
}
const started = performance.now();
push(header);
for (let i = 0; i < count; i++) {
    if (i) push(Buffer.from(','));
    push(message);
    if (i % 64 === 0) await new Promise(resolve => setImmediate(resolve));
}
push(footer);
const result = parser.finish();
const parseMs = performance.now() - started;
assert.equal(result.conversations[0].messages.length, count);
for (const entry of result.conversations[0].messages) {
    assert.equal(entry.content, content);
    assert.equal(entry.responseVersions[0].message.content, 'old😀');
}
const exported = createHash('sha256');
const exportStarted = performance.now();
for await (const chunk of createFullBackupByteStream(result)) exported.update(chunk);
const digest = hash.digest('hex');
assert.equal(exported.digest('hex'), digest);
console.log(JSON.stringify({ runtime: process.version, bytes, messages: count, parseMs,
    reexportMs: performance.now() - exportStarted, baselineRss: baseline.rss, peakRss,
    baselineHeap: baseline.heapUsed, peakHeap, sha256: digest, verified: true }));

// Read-only parser benchmark. Counts/hashes bytes without reconstructing a tree;
// this is not persistence, APK restore or end-to-end acceptance evidence.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { readJsonRecords } from '../src/json-record-reader.mjs';
const path = process.argv[2];
if (!path) throw new Error('Usage: node scripts/measure-json-record-parser.mjs /path/to/backup.json');
const info = await stat(path);
const hash = createHash('sha256');
const before = process.memoryUsage();
const peak = { ...before };
const sample = () => { for (const [key, value] of Object.entries(process.memoryUsage())) peak[key] = Math.max(peak[key], value); };
const timer = setInterval(sample, 50);
const started = performance.now();
let inputBytes = 0, scalarBytes = 0, scalars = 0, containers = 0, edges = 0, maxChunkBytes = 0;
async function* source() {
    for await (const bytes of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
        inputBytes += bytes.length; hash.update(bytes); yield bytes;
    }
}
try {
    await readJsonRecords(source(), {
        beginContainer(kind) { containers++; return kind; },
        append() { edges++; },
        endContainer(kind) { return kind; },
        async scalar(chunks) {
            scalars++;
            for await (const chunk of chunks) { scalarBytes += chunk.length; maxChunkBytes = Math.max(maxChunkBytes, chunk.length); }
        }
    });
    sample();
    if (inputBytes !== info.size) throw Error('File size changed during read');
    console.log(JSON.stringify({ path, inputBytes, sha256: hash.digest('hex'), scalars, containers, edges, scalarBytes,
        maxChunkBytes, elapsedMs: performance.now() - started, before, sampledPeak: peak, after: process.memoryUsage(), sampleMs: 50 }, null, 2));
} finally { clearInterval(timer); }

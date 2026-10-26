/**
 * Streams an exported APK roundtrip backup (as written by the app) and checks
 * every message, response version copy and user version of the fixture made by
 * make-android-backup-fixture.mjs against its definition. Values are hashed as
 * raw JSON bytes; nothing is parsed into one object.
 * Usage: node scripts/verify-android-backup-export.mjs small|large|huge <file> [--merge] [--edited id=text]
 * --merge expects the roundtrip merge (seed-merge local data kept first);
 * --edited expects that message (and its active copy) to hold the new text.
 */
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { readJsonRecords } from '../src/json-record-reader.mjs';

const [size, file, ...flags] = process.argv.slice(2);
assert.ok(['small', 'large', 'huge'].includes(size) && file, 'Usage: small|large|huge <file> [--merge] [--edited id=text]');
const merge = flags.includes('--merge'), edits = new Map();
for (let i = 0; i < flags.length; i++) if (flags[i] === '--edited') { const [id, ...text] = flags[++i].split('='); edits.set(id, text.join('=')); }
const count = size === 'small' ? 2 : size === 'large' ? 48 : 96;
const body = '备'.repeat(size === 'small' ? 4096 : 1024 * 1024) + '份😀\\\"\n';
const expected = new Map([['control-u', merge ? 'local conflict 用户😀' : 'control 用户😀']]);
for (let c = 0; c < 2; c++) {
    const id = `apk-large-${c}`;
    // A merge keeps the local apk-large-0, which holds one local message.
    if (merge && c === 0) { expected.set('local-history', 'local stored history'); continue; }
    for (let i = 0; i < count; i++) {
        expected.set(`${id}-u-${i}`, `question-${i}`);
        expected.set(`${id}-a-${i}`, `${id}/${i}:` + body);
    }
}
if (merge) expected.set('local-only', 'local only message');
for (const [id, text] of edits) { assert.ok(expected.has(id), 'Unknown edited message ' + id); expected.set(id, text); }
const jsonHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const found = [];
let rootKeys = null;
const sink = {
    beginContainer(kind) { return { kind, fields: new Map(), depth: 0 }; },
    async append(handle, key, child) { if (handle.kind === 'object') handle.fields.set(key, child); else (handle.items ||= []).push(child); },
    async endContainer(handle) {
        const content = handle.fields.get('content'), id = handle.fields.get('id');
        if (content?.hash && id?.text !== undefined) found.push({ id: id.text, role: handle.fields.get('role')?.text ?? null, hash: content.hash, bytes: content.bytes });
        // Containers keep their child references (small: hashes and short texts).
        return { kind: handle.kind, fields: handle.kind === 'object' ? handle.fields : null, items: handle.kind === 'array' ? handle.items : null };
    },
    async scalar(chunks) {
        const hash = createHash('sha256'), small = []; let bytes = 0;
        for await (const chunk of chunks) { hash.update(chunk); bytes += chunk.byteLength; if (bytes <= 4096) small.push(Buffer.from(chunk)); }
        return { hash: hash.digest('hex'), bytes, text: bytes <= 4096 ? JSON.parse(Buffer.concat(small).toString('utf8')) : undefined };
    }
};
const started = Date.now();
const root = await readJsonRecords(createReadStream(file, { highWaterMark: 1024 * 1024 }), sink, { maxScalarBytes: 256 * 1024 * 1024, yieldAfterMs: 1000 });
rootKeys = [...root.fields.keys()];
const text = ref => ref?.text, order = (root.fields.get('conversationOrder')?.items || []).map(text);
const settings = root.fields.get('settings')?.fields;
const byId = new Map();
for (const item of found) { if (!byId.has(item.id)) byId.set(item.id, []); byId.get(item.id).push(item); }
let messages = 0, responseCopies = 0, userVersions = 0;
for (const [id, content] of expected) {
    const hash = jsonHash(content), items = byId.get(id) || [];
    const assistant = id.includes('-a-');
    // The message itself, plus its active response version's message copy.
    assert.equal(items.length, assistant ? 2 : 1, id + ' occurrences');
    for (const item of items) assert.equal(item.hash, hash, id + ' content');
    messages++; if (assistant) responseCopies++;
    if (!assistant) {
        const versions = byId.get(id + '-version') || [];
        assert.equal(versions.length, 1, id + ' user version');
        assert.equal(versions[0].hash, hash, id + ' user version content');
        userVersions++;
    }
}
assert.deepEqual(order.filter(id => String(id).startsWith('apk-')), merge ? ['apk-large-1', 'apk-control', 'apk-large-0', 'apk-local-only'] : ['apk-control', 'apk-large-0', 'apk-large-1']);
// After a restart the page derives userName from the active persona: an empty
// device restore keeps the device's default persona, a merge its local one.
if (merge) assert.equal(text(settings.get('userName')), 'Local user');
assert.equal(text(settings.get('model')), merge ? 'local-model' : 'roundtrip-model');
const result = { file, size, merge, order, edited: [...edits.keys()], messages, responseCopies, userVersions, rootKeys, seconds: (Date.now() - started) / 1000 };
console.log(JSON.stringify(result));

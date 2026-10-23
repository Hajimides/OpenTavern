import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { acquireRecordBackupSource } from '../src/record-backup-source.mjs';
import { createFullBackupReadView } from '../src/full-backup-view.mjs';
import { writeBackupByteStream } from '../src/full-backup-stream.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const runtime = vm.createContext({ state: null });
for (const name of ['isPlaceholderConversationTitle', 'isPlaceholderConversation', 'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds']) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    vm.runInContext(html.slice(start, html.indexOf('\nfunction ', start + 1)), runtime);
}
const omitted = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
const replacer = (key, value) => omitted.has(key) ? undefined : value;
function memoryStore(data) {
    const records = new Map(), reads = new Map(); let next = 0, open = 0;
    const encode = value => new TextEncoder().encode(JSON.stringify(value));
    function visit(value) {
        const node = 'json:' + String(++next).padStart(16, '0');
        const kind = value === null || typeof value !== 'object' ? 'scalar' : Array.isArray(value) ? 'array' : 'object';
        if (kind === 'scalar') records.set(node, encode(value));
        else {
            const keys = Object.keys(value);
            keys.forEach((key, i) => records.set(node + '/edge:' + String(i).padStart(16, '0'), encode({ key: kind === 'array' ? Number(key) : key, child: visit(value[key]) })));
            records.set(node, encode({ kind, count: keys.length }));
        }
        return { node, kind };
    }
    records.set('json:root', encode({ format: 1, root: visit(data) }));
    const head = { generationId: 'fixture', revision: 1 };
    return { head, records, reads, pins: () => open, async openReader(expected) {
        assert.deepEqual(expected, head); open++; let closed = false;
        const ensure = () => { assert.equal(closed, false, 'read after release'); };
        return { head, generationId: head.generationId,
            async recordInfo(key) { ensure(); assert.ok(records.has(key)); return { bytes: records.get(key).length }; },
            async *readRecord(key) { ensure(); reads.set(key, (reads.get(key) || 0) + 1); const bytes = records.get(key); for (let i = 0; i < bytes.length; i += 19) { ensure(); yield bytes.slice(i, i + 19); } },
            async close() { if (!closed) { closed = true; open--; } }
        };
    } };
}
const defaults = { stateSchemaVersion: 5, messageHistoryVersion: 3, exportedAt: 'fixed-time', presetLibraryReadOnly: false };
async function collect(source, chunkBytes = 103) {
    const chunks = [];
    await writeBackupByteStream(source.createByteStream({ chunkBytes }), async (bytes, offset) => {
        assert.ok(bytes.length <= chunkBytes); chunks.push(Buffer.from(bytes)); return { success: true, writtenBytes: offset + bytes.length };
    }, { chunkBytes });
    return Buffer.concat(chunks).toString();
}
const conversations = {
    empty: { id: 'empty', messages: [] }, blank: { id: 'blank', title: ' \t新對話\n' },
    named: { id: 'named', title: ' named ' }, assigned: { id: 'assigned', character: {} },
    group: { id: 'group', group: { members: [{}] } }, spaced: { id: 'spaced', title: 'new  chat' },
    split: { id: 'split', title: ' '.repeat(4100) + 'NeW Chat' + ' '.repeat(4100) },
    active: { id: 'active', messages: [{ content: '中文😀\\\n\u0000\ud800', responseVersions: [{ content: 'history' }],
        nested: JSON.parse('{"__proto__":{"bad":true},"mvuSnapshot":1,"keep":2}') }] },
    unlisted: { id: 'unlisted', messages: [{ content: 'not in order' }] }
};
let cases = 0;
for (const includeApiKeys of [false, true]) for (const saveApiKey of [false, true]) for (const saveTtsApiKey of [false, true]) for (const presetLibraryReadOnly of [false, true]) {
    const state = { conversations, conversationOrder: ['missing', 'empty', 'blank', 'named', 'assigned', 'group', 'spaced', 'split', 'active', 'active'],
        settings: { apiKey: 'main secret', summarizeApiKey: 'summary secret', ttsApiKey: 'tts secret', saveApiKey, saveTtsApiKey,
            globalWorldBookIds: ['book', 'book', 'missing', 'off', 'unsafe/key', 5], sillyTavernPresetLibrary: { version: presetLibraryReadOnly ? 999 : 1, items: [] },
            sillyTavernPreset: { legacy: true }, extension: JSON.parse('{"constructor":1,"keep":true}') },
        characters: { card: { description: 'card' } }, worldBooks: { book: {}, off: false }, worldBookOrder: ['book'], _charactersMigrated: true };
    runtime.state = state;
    const expected = createFullBackupReadView(state, { ...defaults, includeApiKeys, presetLibraryReadOnly,
        globalWorldBookIds: Array.from(runtime.getGlobalWorldBookIds()), isPlaceholderConversation: runtime.isPlaceholderConversation });
    const store = memoryStore(state);
    const source = await acquireRecordBackupSource(store, { ...defaults, head: store.head, includeApiKeys, presetLibraryReadOnly });
    assert.equal(await source.validate(), false, 'unfinished serialization must not validate');
    assert.equal(await collect(source), JSON.stringify(expected, replacer));
    assert.equal(await source.validate(), true); await source.release(); await source.release(); assert.equal(store.pins(), 0);
    cases++;
}
{
    const store = memoryStore({ conversations: { a: { id: 'a', title: 'named' } }, conversationOrder: ['a'], settings: {} });
    const source = await acquireRecordBackupSource(store, { ...defaults, head: store.head });
    const iterator = source.createByteStream({ chunkBytes: 1 }); await iterator.next();
    await assert.rejects(source.release, e => e.exportCode === 'EXPORT_SOURCE_BUSY');
    await iterator.return(); assert.equal(await source.validate(), false); await source.release();
    await assert.rejects(async () => collect(source), e => e.exportCode === 'EXPORT_SOURCE_UNAVAILABLE');
    assert.equal(store.pins(), 0);
}
{
    const store = memoryStore({ conversations: { a: { id: 'a', messages: [{ content: 'x'.repeat(100) }] } }, conversationOrder: ['a'], settings: {} });
    const source = await acquireRecordBackupSource(store, { ...defaults, head: store.head });
    await assert.rejects(async () => { for await (const bytes of source.createByteStream({ maxScalarBytes: 50 })) void bytes; }, e => e.exportCode === 'EXPORT_ENTRY_TOO_LARGE');
    assert.equal(await source.validate(), false); await source.release(); assert.equal(store.pins(), 0);
    const controller = new AbortController(), cancelled = await acquireRecordBackupSource(store, { ...defaults, head: store.head, signal: controller.signal });
    const stream = cancelled.createByteStream({ chunkBytes: 10 }); await stream.next(); controller.abort();
    await assert.rejects(() => stream.next(), { name: 'AbortError' }); await cancelled.release(); assert.equal(store.pins(), 0);
}
{
    const store = memoryStore({ settings: {}, conversations: {} });
    await assert.rejects(() => acquireRecordBackupSource(store, { ...defaults, head: store.head }), e => e.exportCode === 'EXPORT_SOURCE_UNAVAILABLE');
    assert.equal(store.pins(), 0, 'preparation failure leaked its pin');
    await assert.rejects(() => acquireRecordBackupSource(store, { ...defaults, head: store.head, presetLibraryReadOnly: undefined }), TypeError);
}
console.log('Record backup source: ' + cases + ' v4 policy differentials, filtering, duplicate order, unicode, leases, cancellation and scalar budget passed');

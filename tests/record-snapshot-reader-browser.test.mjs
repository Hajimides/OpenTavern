import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const names = ['record-value', 'record-generation-store', 'json-record-reader', 'json-record-tree', 'full-backup-stream', 'record-summary', 'record-snapshot-reader'];
const sources = new Map(names.map(name => ['/' + name + '.mjs', fs.readFileSync(new URL('../src/' + name + '.mjs', import.meta.url))]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', sources.has(req.url) ? 'text/javascript' : 'text/html');
    res.end(sources.get(req.url) || '<!doctype html><title>Lazy record snapshot</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore } = await import('/record-generation-store.mjs');
        const { createJsonRecordTreeWriter } = await import('/json-record-tree.mjs');
        const { openRecordSnapshot } = await import('/record-snapshot-reader.mjs');
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(fn, expected) {
            let error; try { await fn(); } catch (failure) { error = failure; }
            if (!error || (error.code !== expected && error.name !== expected)) throw Error('Expected ' + expected + ', got ' + (error?.code || error?.name));
        }
        const store = await openRecordGenerationStore({ databaseName: 'snapshot-reader-test' });
        await rejects(() => openRecordSnapshot(store), 'RECORD_MISSING');
        const stage = await store.createStaging({ expectedHead: null }), writer = createJsonRecordTreeWriter(stage);
        const body = '正'.repeat(1024 * 1024) + '😀';
        await writer.finish(await writer.value({ conversations: {
            a: { id: 'a', title: 'A', character: { name: 'card', description: body }, messages: Array.from({ length: 6 }, (_, n) =>
                ({ id: 'm-' + n, role: 'assistant', content: body + n, responseVersions: [{ id: 'v-' + n, message: { content: body + 'v' + n } }] })) },
            b: { id: 'b', title: 'B', messages: [] }, c: { id: 'c', messages: [] }
        }, conversationOrder: ['b', 'missing', 'b', 'a'], settings: { userName: 'before',
            previewCases: ['', 'ab', '😀x', '\ud800x', '\n"\\', '中文'], number: 42 }, characters: {}, worldBooks: {} }));
        const oldHead = await stage.publish();
        let allowBody = false, largeReads = 0;
        const guarded = { async openReader(head) {
            const reader = await store.openReader(head);
            return { ...reader, async *readRecord(key, options) {
                const large = (await reader.recordInfo(key)).bytes > 64 * 1024;
                if (large && !allowBody) throw Error('Unrequested body was loaded');
                if (large) largeReads++;
                yield* reader.readRecord(key, options);
            } };
        } };
        const snapshot = await openRecordSnapshot(guarded);
        const first = await snapshot.collection('conversations', { orderField: 'conversationOrder', limit: 1 });
        const rest = await snapshot.collection('conversations', { orderField: 'conversationOrder', offset: 1 });
        check(first.total === 3 && first.items[0].key === 'b' && rest.items.map(item => item.key).join() === 'a,c', 'directory order/deduplication');
        const conv = rest.items[0].handle;
        const header = await snapshot.readFields(conv, ['id', 'title', 'missing']);
        check(JSON.stringify(header.data) === '{"id":"a","title":"A"}' && header.present.join() === 'id,title', 'partial header changed');
        check(!('messages' in header.data) && !('messages' in conv) && Object.isFrozen(conv), 'partial view pretends to contain empty messages');
        const messages = await snapshot.field(conv, 'messages');
        const page = await snapshot.arrayPage(messages, { offset: 4, limit: 2 });
        check(page.total === 6 && page.offset === 4 && page.items.length === 2, 'message page');
        const msg = page.items[0], metadata = await snapshot.readFields(msg, ['id', 'role']);
        check(metadata.data.id === 'm-4', 'wrong paged message');
        const versions = await snapshot.field(msg, 'responseVersions'), version = (await snapshot.arrayPage(versions)).items[0];
        check((await snapshot.readFields(version, ['id'])).data.id === 'v-4', 'version metadata');
        const versionMessage = await snapshot.field(version, 'message'), content = await snapshot.field(versionMessage, 'content');
        check(largeReads === 0, 'directory/history/version browsing loaded bodies');
        check(await snapshot.scalarBytes(content) > 3 * 1024 * 1024 && !largeReads, 'Scalar sizing read the payload');
        const settings = await snapshot.field(snapshot.root, 'settings');
        const previews = (await snapshot.arrayPage(await snapshot.field(settings, 'previewCases'))).items;
        for (const [index, maxCodeUnits, text, truncated] of [[0, 0, '', false], [1, 2, 'ab', false], [1, 0, '', true],
            [2, 1, '', true], [2, 2, '😀', true], [3, 1, '\ud800', true], [4, 3, '\n"\\', false], [5, 1, '中', true]]) {
            const actual = await snapshot.textPreview(previews[index], { maxCodeUnits });
            check(actual.text === text && actual.truncated === truncated, 'Text preview boundary/escape mismatch');
        }
        await rejects(async () => snapshot.textPreview(await snapshot.field(settings, 'number')), 'TypeError');
        await rejects(() => snapshot.textPreview(previews[0], { maxCodeUnits: 65537 }), 'RangeError');
        const previewCancel = new AbortController(); previewCancel.abort();
        await rejects(() => snapshot.textPreview(previews[1], { signal: previewCancel.signal }), 'AbortError');
        const pendingPreview = snapshot.textPreview(previews[1]);
        await rejects(() => snapshot.close(), 'RECORD_BUSY'); await pendingPreview;
        for (const [index, value] of ['', 'ab', '😀x', '\ud800x', '\n"\\', '中文'].entries()) {
            check(await snapshot.textEquals(previews[index], value), 'Decoded string equality mismatch');
            check(await snapshot.textEquals(previews[index], previews[index]), 'Handle equality mismatch');
            check(!await snapshot.textEquals(previews[index], value + 'z'), 'Prefix incorrectly compared equal');
        }
        const number = await snapshot.field(settings, 'number');
        const hash = text => { let value = 2166136261; for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619); return (value >>> 0).toString(16).padStart(8, '0'); };
        const prefix = 'prefix😀\ud800\n';
        for (const [index, value] of ['', 'ab', '😀x', '\ud800x', '\n"\\', '中文'].entries()) {
            check((await snapshot.scalarTextFingerprint(previews[index], { prefix })).hash === hash(prefix + value), 'Fingerprint changed decoded UTF-16');
            for (const edgeCodeUnits of [1, 2, 80]) {
                const edge = await snapshot.scalarTextFingerprint(previews[index], { prefix, edgeCodeUnits });
                check(edge.codeUnits === value.length && edge.head === value.slice(0, edgeCodeUnits) && edge.tail === value.slice(-edgeCodeUnits), 'Fingerprint edges changed UTF-16 slicing');
                check(edge.hash === hash(prefix + value), 'Edges changed fingerprint hash');
            }
        }
        check((await snapshot.scalarTextFingerprint(number, { prefix })).hash === hash(prefix + '42'), 'Scalar coercion fingerprint changed');
        for (const [handle, expected] of [[number, '42'], [previews[2], '😀x'], [previews[3], '\ud800x']]) {
            let text = ''; for await (const part of snapshot.scalarTextWindows(handle)) text += part;
            check(text === expected, 'Decoded scalar window coercion changed');
        }
        await rejects(() => snapshot.scalarTextWindows(content, { maxBytes: 64 }).next(), 'RECORD_READ_BUDGET');
        await rejects(() => snapshot.scalarTextWindows(number, { signal: previewCancel.signal }).next(), 'AbortError');
        const decoded = snapshot.scalarTextWindows(previews[1]); await decoded.next();
        await rejects(() => snapshot.close(), 'RECORD_BUSY'); await decoded.return();
        const interrupted = new AbortController(), stream = snapshot.scalarTextWindows(previews[1], { signal: interrupted.signal });
        await stream.next(); interrupted.abort(); await rejects(() => stream.next(), 'AbortError');

        await rejects(() => snapshot.scalarTextFingerprint(content, { maxBytes: 64 }), 'RECORD_READ_BUDGET');
        check(largeReads === 0, 'Fingerprint budget read oversized payload');
        await rejects(() => snapshot.scalarTextFingerprint(number, { signal: previewCancel.signal }), 'AbortError');
        const pendingHash = snapshot.scalarTextFingerprint(previews[1]);
        await rejects(() => snapshot.close(), 'RECORD_BUSY'); await pendingHash;
        check(!await snapshot.textEquals(number, '42'), 'Non-string compared as text');
        await rejects(() => snapshot.textEquals(number, '42', { signal: previewCancel.signal }), 'AbortError');
        await rejects(() => snapshot.textEquals(previews[1], {}, {}), 'RECORD_FOREIGN_HANDLE');
        const pendingCompare = snapshot.textEquals(previews[1], 'ab');
        await rejects(() => snapshot.close(), 'RECORD_BUSY'); await pendingCompare;
        allowBody = true;
        check(await snapshot.read(content, { maxBytes: 4 * 1024 * 1024 }) === body + 'v4', 'explicit version body changed');
        check(largeReads === 1, 'explicit body read accessed other bodies');
        check(await snapshot.textEquals(content, body + 'v4'), 'Multi-chunk text equality changed Unicode');
        check(!await snapshot.textEquals(content, body + 'v5'), 'Final-chunk mismatch ignored');
        check((await snapshot.scalarTextFingerprint(content, { prefix })).hash === hash(prefix + body + 'v4'), 'Multi-chunk fingerprint changed');
        const edge = await snapshot.scalarTextFingerprint(content, { prefix, edgeCodeUnits: 80 });
        check(edge.codeUnits === (body + 'v4').length && edge.head === body.slice(0, 80) && edge.tail === (body + 'v4').slice(-80), 'Multi-chunk edges changed');
        await rejects(() => snapshot.scalarTextFingerprint(content, { edgeCodeUnits: 4097 }), 'RangeError');
        allowBody = false;
        await rejects(() => snapshot.readFields(msg, ['id', 'role'], { maxBytes: 10 }), 'RECORD_READ_BUDGET');
        await rejects(() => snapshot.arrayPage(messages, { limit: 201 }), 'RangeError');
        check((await snapshot.arrayPage(messages, { offset: 99 })).items.length === 0, 'out-of-range page is not empty');
        await rejects(() => snapshot.field({ kind: 'object' }, 'id'), 'RECORD_FOREIGN_HANDLE');
        const other = await openRecordSnapshot(store);
        await rejects(() => other.read(conv), 'RECORD_FOREIGN_HANDLE');
        await rejects(() => other.scalarTextFingerprint(content), 'RECORD_FOREIGN_HANDLE');
        await rejects(() => other.scalarTextWindows(content).next(), 'RECORD_FOREIGN_HANDLE');
        await rejects(() => other.objectEntries(settings), 'RECORD_FOREIGN_HANDLE'); await other.close();
        const replacement = await store.createStaging({ expectedHead: oldHead }), replacementWriter = createJsonRecordTreeWriter(replacement);
        // Preserve an unread body by reference without decoding it. This is the
        // primitive the upcoming explicit dirty-field writer must use.
        const shared = await snapshot.project(replacementWriter, content);
        await replacementWriter.finish(await replacementWriter.object([
            { key: 'settings', child: await replacementWriter.value({ userName: 'after' }) },
            { key: 'conversations', child: await replacementWriter.value({}) }, { key: 'shared', child: shared },
            { key: 'dictionary', child: await replacementWriter.object([
                { key: '10', child: await replacementWriter.value('ten') }, { key: '2', child: await replacementWriter.value('old') },
                { key: 'z', child: await replacementWriter.value('last') }, { key: '2', child: await replacementWriter.value('two') }
            ]) }
        ]));
        await replacement.publish();
        const oldSettings = await snapshot.field(snapshot.root, 'settings');
        check((await snapshot.readFields(oldSettings, ['userName'])).data.userName === 'before', 'snapshot drifted to new head');
        await rejects(() => store.collectGeneration(oldHead.generationId), 'RECORD_BUSY');
        allowBody = true;
        const chunks = snapshot.scalarChunks(content)[Symbol.asyncIterator](); await chunks.next();
        await rejects(() => snapshot.close(), 'RECORD_BUSY'); await chunks.return();
        await snapshot.close(); await snapshot.close();
        await rejects(() => snapshot.field(conv, 'messages'), 'RECORD_CLOSED');
        await store.collectGeneration(oldHead.generationId);
        const current = await openRecordSnapshot(store);
        const dictionary = await current.field(current.root, 'dictionary');
        const entries = await current.objectEntries(dictionary);
        check(entries.items.map(item => item.key).join() === '2,10,z' && await current.read(entries.items[0].handle) === 'two', 'Object keys lost numeric order or last duplicate value');
        await rejects(() => current.objectEntries(dictionary, { maxEntries: 2 }), 'RECORD_READ_BUDGET');
        await rejects(() => current.objectEntries(dictionary, { maxBytes: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => current.objectEntries(dictionary, { signal: previewCancel.signal }), 'AbortError');
        check(await current.read(await current.field(current.root, 'shared')) === body + 'v4', 'shared unread body lost after retiring source');
        const cancel = new AbortController(), cancelled = await openRecordSnapshot(store, { signal: cancel.signal });
        cancel.abort(); await rejects(() => cancelled.collection('conversations'), 'AbortError'); await cancelled.close();
        await current.close(); store.close();
        return { conversations: 3, messagePage: 2, unrequestedBodies: 0, versions: 1 };
    });
    assert.deepEqual(result, { conversations: 3, messagePage: 2, unrequestedBodies: 0, versions: 1 });
    console.log('Record snapshot reader: metadata-only directory/history/version paging, explicit body budget, stable generations, opaque handles, stream leases, cancellation and unread payload projection passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

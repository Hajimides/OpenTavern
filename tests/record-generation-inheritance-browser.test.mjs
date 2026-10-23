import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const source = fs.readFileSync(new URL('../src/record-generation-store.mjs', import.meta.url));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/store.mjs' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/store.mjs' ? source : '<!doctype html><title>Inherited generations</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    let page = await context.newPage(); await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open, MAX_RECORD_BASE_DEPTH: limit } = await import('/store.mjs');
        const check = (v, m) => { if (!v) throw Error(m); };
        async function rejects(fn, code) { let error; try { await fn(); } catch (e) { error = e; } check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name)); }
        const store = await open({ databaseName: 'record-inheritance' });
        const encoder = new TextEncoder(), bytes = value => [encoder.encode(value)];
        const read = async (reader, key) => { let result = ''; const decoder = new TextDecoder(); for await (const chunk of reader.readRecord(key)) result += decoder.decode(chunk, { stream: true }); return result + decoder.decode(); };
        const base = await store.createStaging({ expectedHead: null });
        let total = 0;
        for (const [key, value] of [['a', 'base-a'], ['same', 'base-same'], ['z', 'base-z']]) total += (await base.putRecord(key, bytes(value))).bytes;
        await base.seal({ records: 3, bytes: total }); const head = await base.publish();
        const reader = await store.openReader();
        const next = await store.createStaging({ expectedHead: head, baseReader: reader });
        check(next.baseGenerationId === head.generationId && next.inheritanceDepth === 1, 'missing base descriptor');
        check((await next.inheritRecord(reader, 'a')).bytes === 6, 'borrowed record metadata');
        const own = await next.putRecord('same', bytes('next-same'));
        await next.seal({ records: 1, bytes: own.bytes });
        const privateReader = await next.openReader();
        check(await read(privateReader, 'same') === 'next-same' && await read(privateReader, 'z') === 'base-z', 'sealed input inheritance');
        await privateReader.close(); const nextHead = await next.publish();
        check(await read(reader, 'same') === 'base-same', 'old reader saw override');
        await reader.close(); await rejects(() => store.collectGeneration(head.generationId), 'RECORD_BUSY');
        const inherited = await store.openReader();
        const keys = []; for await (const key of inherited.keys()) keys.push(key);
        check(keys.join() === 'a,same,z', 'keys are not sorted and deduplicated');
        const detached = await store.createStaging({ expectedHead: nextHead });
        const copied = await detached.copyRecord(inherited, 'z', 'copied');
        await detached.seal({ records: 1, bytes: copied.bytes });
        const detachedReader = await detached.openReader(); check(await read(detachedReader, 'copied') === 'base-z', 'copyRecord cannot resolve ancestor');
        await detachedReader.close(); await detached.discard();
        const cancelled = await store.createStaging({ expectedHead: nextHead, baseReader: inherited });
        await cancelled.putRecord('new', bytes('discard'));
        await cancelled.discard();
        await rejects(() => store.createStaging({ expectedHead: nextHead, baseReader: reader }), 'RECORD_READER');
        const foreignStore = await open({ databaseName: 'foreign-inheritance' }), foreignStage = await foreignStore.createStaging({ expectedHead: null });
        const foreignInfo = await foreignStage.putRecord('x', bytes('x')); await foreignStage.seal({ records: 1, bytes: foreignInfo.bytes }); await foreignStage.publish();
        const foreign = await foreignStore.openReader();
        await rejects(() => store.createStaging({ expectedHead: nextHead, baseReader: foreign }), 'RECORD_READER');
        await foreign.close(); foreignStore.close();
        const heads = [head, nextHead]; let current = nextHead, currentReader = inherited;
        for (let depth = 2; depth <= limit; depth++) {
            const stage = await store.createStaging({ expectedHead: current, baseReader: currentReader });
            const info = await stage.putRecord('key-' + depth, bytes('value-' + depth));
            await stage.seal({ records: 1, bytes: info.bytes }); current = await stage.publish(); heads.push(current);
            await currentReader.close(); currentReader = await store.openReader();
            check(currentReader.inheritanceDepth === depth && await read(currentReader, 'a') === 'base-a' && await read(currentReader, 'same') === 'next-same', 'deep inheritance failed');
        }
        await rejects(() => store.createStaging({ expectedHead: current, baseReader: currentReader }), 'RECORD_BASE_DEPTH');
        // Compact by copying only records the application's current graph needs.
        // Here all logical keys are reachable, so the generic test copies keys().
        const compact = await store.createStaging({ expectedHead: current }); let count = 0, size = 0;
        for await (const key of currentReader.keys()) { const info = await compact.copyRecord(currentReader, key); count++; size += info.bytes; }
        await compact.seal({ records: count, bytes: size }); const compactHead = await compact.publish();
        await currentReader.close();
        for (const old of heads.slice().reverse()) await store.collectGeneration(old.generationId);
        const raw = await new Promise((resolve, reject) => { const req = indexedDB.open('record-inheritance'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const getAll = table => new Promise((resolve, reject) => { const req = raw.transaction(table).objectStore(table).getAll(); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const generations = await getAll('generations'), payloads = await getAll('payloads');
        check(generations.length === 1 && generations[0].generationId === compactHead.generationId && generations[0].inheritanceDepth === 0, 'ancestry cleanup leaked generations');
        check(payloads.length === count && payloads.every(payload => payload.refs === 1), 'payload dependencies leaked or undercounted');
        raw.close(); store.close();
        return { limit, keys: count };
    });
    assert.deepEqual(result, { limit: 16, keys: 18 });
    await page.close(); page = await context.newPage(); await page.goto(origin);
    const restarted = await page.evaluate(async () => {
        const { openRecordGenerationStore: open } = await import('/store.mjs');
        const store = await open({ databaseName: 'record-inheritance' }), reader = await store.openReader();
        let text = ''; for await (const bytes of reader.readRecord('same')) text += new TextDecoder().decode(bytes);
        const result = { text, depth: reader.inheritanceDepth }; await reader.close(); store.close(); return result;
    });
    assert.deepEqual(restarted, { text: 'next-same', depth: 0 });
    console.log('Generation inheritance: sparse overrides, sealed reads, pinned bases, key merge, cross-base copy, discard, depth cap, compaction and dependency cleanup across restart passed');
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

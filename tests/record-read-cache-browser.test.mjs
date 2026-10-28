/** Record generation store read cache: shared lookups and small payloads stay correct across readers, generations and eviction. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';

const moduleSource = fs.readFileSync(new URL('../src/record-generation-store.mjs', import.meta.url));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/store.mjs' ? 'text/javascript' : 'text/html');
    res.end(req.url === '/store.mjs' ? moduleSource : '<!doctype html><title>Record read cache test</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const { openRecordGenerationStore: open, RECORD_CHUNK_BYTES: LIMIT } = await import('/store.mjs');
        const check = (value, message) => { if (!value) throw Error(message); };
        let transactions = 0;
        const original = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function(...args) { transactions++; return original.apply(this, args); };
        async function counted(work) { const before = transactions; const value = await work(); return { value, transactions: transactions - before }; }
        const encode = text => new TextEncoder().encode(text);
        async function contents(reader, key, mutate = false) {
            const parts = [];
            for await (const chunk of reader.readRecord(key)) { parts.push(new TextDecoder().decode(chunk)); if (mutate) chunk.fill(0); }
            return parts.join('');
        }
        async function rejectsMissing(work) {
            try { await work(); } catch (error) { check(error.code === 'RECORD_MISSING', 'Expected RECORD_MISSING, got ' + error.code); return; }
            throw Error('Expected a missing record');
        }
        const store = await open({ databaseName: 'record-read-cache' });
        const medium = 'm'.repeat(100 * 1024), big = 'b'.repeat(LIMIT + 1000);
        const first = await store.createStaging({ expectedHead: null });
        let bytes = 0;
        for (const [key, text] of [['small', 'one'], ['medium', medium], ['big', big], ['other', 'other']]) {
            const data = encode(text), parts = [];
            for (let offset = 0; offset < data.byteLength; offset += LIMIT) parts.push(data.slice(offset, offset + LIMIT));
            bytes += (await first.putRecord(key, parts)).bytes;
        }
        await first.seal({ records: 4, bytes }); const head1 = await first.publish();
        // The first reader fills the cache; a second reader on the same
        // generation reads the small record without any transaction.
        const a = await store.openReader(head1);
        check(await contents(a, 'small') === 'one', 'first read');
        const b = await store.openReader(head1);
        const cached = await counted(() => contents(b, 'small', true));
        check(cached.value === 'one' && cached.transactions === 0, 'cached small read used ' + cached.transactions + ' transactions');
        const info = await counted(() => b.recordInfo('small'));
        check(info.value.bytes === 3 && info.value.chunks === 1 && info.transactions === 0, 'cached record info');
        // A caller that overwrote its chunk cannot change what others read.
        check(await contents(a, 'small') === 'one', 'cached chunk was shared with a caller');
        check(await contents(a, 'other', true) === 'other' && await contents(b, 'other') === 'other', 'the filling read shared its chunk with the cache');
        // A large single chunk caches its lookup only; multi-chunk records read every chunk.
        check(await contents(a, 'medium') === medium, 'medium read');
        const mediumAgain = await counted(() => contents(b, 'medium'));
        check(mediumAgain.value === medium && mediumAgain.transactions === 1, 'medium second read used ' + mediumAgain.transactions + ' transactions');
        check(await contents(a, 'big') === big && await contents(b, 'big') === big, 'multi-chunk read');
        // Misses are never cached.
        await rejectsMissing(() => contents(a, 'absent'));
        await rejectsMissing(() => contents(b, 'absent'));
        // A new generation overrides one key and inherits the rest; each
        // reader keeps its own generation's values.
        const second = await store.createStaging({ expectedHead: head1, baseReader: a });
        const changed = await second.putRecord('small', [encode('two')]);
        await second.seal({ records: 1, bytes: changed.bytes });
        const staged = await second.openReader();
        const stagedReads = [await counted(() => contents(staged, 'small')), await counted(() => contents(staged, 'small'))];
        // A sealed stage never changes, so its lookups are cached like a published one's.
        check(stagedReads.every(read => read.value === 'two') && stagedReads[0].transactions === 1 && stagedReads[1].transactions === 0,
            'sealed staging lookups are cached: ' + stagedReads.map(read => read.transactions));
        await staged.close();
        const head2 = await second.publish();
        const c = await store.openReader(head2);
        check(await contents(c, 'small') === 'two', 'new generation read a cached older value');
        check(await contents(c, 'other') === 'other' && await contents(c, 'big') === big, 'inherited reads');
        check(await contents(a, 'small') === 'one' && await contents(b, 'small') === 'one', 'pinned reader lost its generation');
        // Eviction: more than the chunk budget of small records, then the
        // oldest is read again from IndexedDB with the same content.
        const third = await store.createStaging({ expectedHead: head2 });
        const piece = index => String(index).padStart(6, '0') + 'e'.repeat(60 * 1024);
        bytes = 0;
        for (let i = 0; i < 160; i++) bytes += (await third.putRecord('piece:' + i, [encode(piece(i))])).bytes;
        await third.seal({ records: 160, bytes }); const head3 = await third.publish();
        const d = await store.openReader(head3);
        for (let i = 0; i < 160; i++) check(await contents(d, 'piece:' + i) === piece(i), 'piece ' + i);
        const evicted = await counted(() => contents(d, 'piece:0'));
        const recent = await counted(() => contents(d, 'piece:159'));
        check(evicted.value === piece(0) && evicted.transactions === 1, 'evicted chunk read used ' + evicted.transactions + ' transactions');
        check(recent.value === piece(159) && recent.transactions === 0, 'recent chunk read used ' + recent.transactions + ' transactions');
        // Zero budgets disable both caches; invalid budgets are rejected.
        const uncached = await open({ databaseName: 'record-read-cache', readCache: { lookupEntries: 0, chunkBytes: 0 } });
        const e = await uncached.openReader(head3);
        const coldReads = [await counted(() => contents(e, 'piece:159')), await counted(() => contents(e, 'piece:159'))];
        check(coldReads.every(read => read.value === piece(159) && read.transactions === 1), 'zero budgets still cached a read');
        await e.close(); uncached.close?.();
        for (const readCache of [{ lookupEntries: -1 }, { chunkBytes: 1.5 }]) {
            let failure = null;
            try { await open({ databaseName: 'record-read-cache', readCache }); } catch (error) { failure = error; }
            check(failure instanceof TypeError, 'invalid read cache budget accepted');
        }
        for (const reader of [a, b, c, d]) await reader.close();
        IDBDatabase.prototype.transaction = original;
        store.close?.();
        return { cachedTransactions: cached.transactions, mediumTransactions: mediumAgain.transactions };
    });
    assert.deepEqual(result, { cachedTransactions: 0, mediumTransactions: 1 });
    console.log('record read cache:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)?.[1];
assert.ok(bundle, 'Record application must be linked into the actual distributable');
const versions = Object.fromEntries(['STATE_SCHEMA_VERSION', 'MESSAGE_HISTORY_VERSION'].map(name =>
    [name, Number(html.match(new RegExp('var ' + name + ' = (\\d+);'))[1])]));
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Bundled record application</title><script>' +
        'window.recordOpens = 0; const originalOpen = indexedDB.open; indexedDB.open = function(...args) { recordOpens++; return originalOpen.apply(this, args); };' +
        '</script><script>' + bundle + '</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    let page = await context.newPage(); await page.goto(origin);
    assert.equal(await page.evaluate(() => recordOpens), 0, 'Loading the bundle must not open storage');
    const initialized = await page.evaluate(async versions => {
        const { openRecordApplication: open } = OpenTavernRecords;
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(fn, code) {
            let found; try { await fn(); } catch (e) { found = typeof e.code === 'string' ? e.code : e.name; }
            check(found === code, 'Expected ' + code + ', got ' + found);
        }
        const seed = () => ({ stateSchemaVersion: versions.STATE_SCHEMA_VERSION, messageHistoryVersion: versions.MESSAGE_HISTORY_VERSION,
            conversations: {}, conversationOrder: [], activeConvId: null, characters: {}, worldBooks: {}, worldBookOrder: [],
            settings: { lang: 'zh-CN', uiTheme: 'new-light', privateSetting: 'not requested' } });
        let calls = 0;
        await rejects(() => open({ databaseName: 'app-unconfirmed', createInitialSnapshot() { calls++; return seed(); } }), 'RECORD_EMPTY_UNCONFIRMED');
        check(calls === 0, 'Unconfirmed empty startup invoked seed factory');
        await rejects(() => open({ databaseName: 'app-invalid', confirmedEmpty: true, createInitialSnapshot: () => ({ ...seed(), conversations: { imported: {} } }) }), 'RECORD_INITIAL_INVALID');
        const abort = new AbortController(); abort.abort(); const opens = recordOpens;
        await rejects(() => open({ databaseName: 'app-cancelled', signal: abort.signal }), 'AbortError');
        check(recordOpens === opens, 'Cancelled startup opened storage');
        const app = await open({ databaseName: 'app-empty', confirmedEmpty: true, createInitialSnapshot: seed, writerId: 'app-test' });
        check(app.status().migration.status === 'initialized' && app.status().head.writerId === 'app-test', 'Empty application not initialized');
        const view = await app.acquireStartup();
        check(view.conversations.total === 0 && view.characters.total === 0 && view.worldBooks.total === 0, 'Empty directory incorrect');
        check(view.settings.data.lang === 'zh-CN' && !Object.hasOwn(view.settings.data, 'privateSetting'), 'Startup read unrelated settings');
        check(view.metadata.data.stateSchemaVersion === versions.STATE_SCHEMA_VERSION, 'Startup lost version metadata');
        await rejects(() => app.close(), 'RECORD_BUSY');
        app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: view.revision });
        await rejects(() => app.maintain(), 'RECORD_BUSY');
        await view.release(); await view.release();
        await rejects(() => app.close(), 'RECORD_BUSY');
        await app.flush();
        const close = app.close(); check(app.close() === close, 'Application close not idempotent'); await close;
        await rejects(() => app.acquireStartup(), 'RECORD_CLOSED');
        const resumed = await open({ databaseName: 'app-empty', createInitialSnapshot() { throw Error('Existing store seeded again'); } });
        const next = await resumed.acquireStartup(); check(next.settings.data.lang === 'en', 'Saved setting lost across reopen');
        await next.release(); await resumed.close();

        const mutableSeed = seed(), add = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) {
            if (this.name === 'generations') { mutableSeed.settings.lang = 'unexpected'; mutableSeed.conversations.injected = { messages: [] }; }
            return add.apply(this, args);
        };
        let captured;
        try { captured = await open({ databaseName: 'app-captured', confirmedEmpty: true, createInitialSnapshot: () => mutableSeed }); }
        finally { IDBObjectStore.prototype.add = add; }
        const capturedView = await captured.acquireStartup();
        check(capturedView.settings.data.lang === 'zh-CN' && capturedView.conversations.total === 0, 'Initial snapshot changed after validation');
        await capturedView.release(); await captured.close();

        IDBObjectStore.prototype.add = function(...args) {
            if (this.name === 'chunks') throw new DOMException('initial disk full', 'QuotaExceededError');
            return add.apply(this, args);
        };
        try { await rejects(() => open({ databaseName: 'app-quota', confirmedEmpty: true, createInitialSnapshot: seed }), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.add = add; }
        const retry = await open({ databaseName: 'app-quota', confirmedEmpty: true, createInitialSnapshot: seed });
        check(retry.status().migration.status === 'initialized', 'Failed initialization published partial data'); await retry.close();

        let arrived = 0, resume;
        const gate = new Promise(resolve => { resume = resolve; });
        const racingSeed = async () => { if (++arrived === 2) resume(); await gate; return seed(); };
        const race = await Promise.allSettled([open({ databaseName: 'app-race', confirmedEmpty: true, createInitialSnapshot: racingSeed }),
            open({ databaseName: 'app-race', confirmedEmpty: true, createInitialSnapshot: racingSeed })]);
        check(race.filter(item => item.status === 'fulfilled').length === 1 && race.some(item => item.reason?.code === 'STORAGE_CONFLICT'), 'Concurrent initialization overwrote a committed seed');
        await race.find(item => item.status === 'fulfilled').value.close();
        return { confirmedOnly: true, saved: true };
    }, versions);
    assert.deepEqual(initialized, { confirmedOnly: true, saved: true });

    const migrated = await page.evaluate(async versions => {
        const { openRecordApplication: open } = OpenTavernRecords;
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(fn, code) { let found; try { await fn(); } catch (e) { found = typeof e.code === 'string' ? e.code : e.name; } check(found === code, 'Expected ' + code + ', got ' + found); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const body = '按需正文😀'.repeat(120000), preset = '预设'.repeat(200000), cover = 'data:image/png;base64,' + 'a'.repeat(1024 * 1024);
        const conversations = {}, order = [];
        for (let i = 0; i < 120; i++) {
            const id = 'c-' + i; order.unshift(id);
            conversations[id] = { id, title: '会话 ' + i, messages: i ? [] : [{ id: 'm', role: 'assistant', content: body,
                responseVersions: [{ id: 'v', message: { id: 'm', content: body } }], activeResponseVersion: 0 }] };
        }
        const req = indexedDB.open('app-migration', 2); req.onupgradeneeded = () => req.result.createObjectStore('snapshots');
        const seed = await request(req);
        await new Promise((resolve, reject) => {
            const tx = seed.transaction('snapshots', 'readwrite'); tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
            tx.objectStore('snapshots').put({ data: { stateSchemaVersion: versions.STATE_SCHEMA_VERSION, messageHistoryVersion: versions.MESSAGE_HISTORY_VERSION,
                conversations, conversationOrder: order, activeConvId: 'c-0', characters: { card: { name: 'Card', avatar: cover } },
                worldBooks: { book: { name: 'Book', entries: [{ content: body }] } }, worldBookOrder: ['book'],
                settings: { lang: 'zh-TW', uiTheme: 'new-light', startupView: 'library', sillyTavernPresetLibrary: { opaque: preset } } } }, 'main');
        }); seed.close();
        let app = await open({ databaseName: 'app-migration', createInitialSnapshot() { throw Error('Legacy data replaced with defaults'); } });
        check(app.status().migration.status === 'migrated', 'Legacy startup did not migrate'); await app.close();
        const raw = await request(indexedDB.open('app-migration'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const large = new Set(payloads.filter(value => value.bytes > 65536));
        // Payload IDs are keys, not embedded values.
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const largeIds = new Set(keys.filter((_, index) => payloads[index].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'snapshots' && key === 'main') throw Error('Existing record startup cloned old main');
            if (this.name === 'chunks' && largeIds.has(key[0])) { largeReads++; throw Error('Startup decoded a large field'); }
            return get.call(this, key);
        };
        try {
            const cursor = IDBObjectStore.prototype.openCursor;
            IDBObjectStore.prototype.openCursor = function(...args) {
                if (this.name === 'generations') throw new Error('injected maintenance failure');
                return cursor.apply(this, args);
            };
            try { app = await open({ databaseName: 'app-migration' }); }
            finally { IDBObjectStore.prototype.openCursor = cursor; }
            check(app.status().maintenanceError?.message === 'injected maintenance failure', 'Readable startup hid maintenance failure');
            const view = await app.acquireStartup();
            check(view.metadata.data.activeConvId === 'c-0' && view.conversations.total === 120 && view.conversations.items.length === 50 && view.conversations.items[0].key === 'c-119', 'Startup directories or active selection changed');
            check(view.settings.data.lang === 'zh-TW' && view.settingsHandle.kind === 'object', 'Startup settings not explicit');
            check(!Object.hasOwn(view.conversations.items[0], 'messages'), 'Partial entity invented empty history');
            const tail = await view.snapshot.collection('conversations', { orderField: 'conversationOrder', offset: 100, limit: 50 });
            const conversation = tail.items.at(-1).handle;
            const header = await view.snapshot.readFields(conversation, ['id', 'title']);
            check(header.data.title === '会话 0', 'Paged directory read wrong header');
            const messages = await view.snapshot.field(conversation, 'messages'), page = await view.snapshot.arrayPage(messages, { limit: 1 });
            check(page.total === 1 && (await view.snapshot.readFields(page.items[0], ['id', 'role'])).data.id === 'm', 'Message metadata required body decoding');
            await rejects(() => app.acquireStartup({ settingsFields: ['sillyTavernPresetLibrary'], maxSettingsBytes: 64 }), 'RECORD_READ_BUDGET');
            check(app.status().activeLeases === 1, 'Failed startup projection leaked reader');
            const remove = IDBObjectStore.prototype.delete;
            IDBObjectStore.prototype.delete = function(...args) {
                if (this.name === 'readers') throw new DOMException('pin cleanup failure', 'QuotaExceededError');
                return remove.apply(this, args);
            };
            try { await rejects(() => app.acquireStartup({ settingsFields: ['sillyTavernPresetLibrary'], maxSettingsBytes: 64 }), 'RECORD_READ_BUDGET'); }
            finally { IDBObjectStore.prototype.delete = remove; }
            check(app.status().pendingLeaseReleases === 1 && app.status().activeLeases === 2, 'Failed private release not retained for retry');
            check(await app.retryCleanup() && app.status().activeLeases === 1 && app.status().pendingLeaseReleases === 0, 'Private lease retry failed');
            app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: view.revision });
            await app.flush();
            const latest = await app.acquireStartup(); check(latest.settings.data.lang === 'en' && view.settings.data.lang === 'zh-TW', 'Startup view moved across saved revision');
            await rejects(() => app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'fr' }], { expectedRevision: view.revision }), 'RECORD_STALE_VIEW');
            await latest.release(); await view.release();
            check(!largeReads, 'Directory startup accessed large fields');
        } finally { IDBObjectStore.prototype.get = get; }
        // Explicit caller verification precedes retiring the old main copy.
        const verified = await app.acquireRead(), snapshot = verified.snapshot;
        const c = await snapshot.field(await snapshot.field(snapshot.root, 'conversations'), 'c-0');
        const message = (await snapshot.arrayPage(await snapshot.field(c, 'messages'), { limit: 1 })).items[0];
        check(await snapshot.read(await snapshot.field(message, 'content')) === body, 'Migration changed body');
        await verified.release();
        const maintenance = await app.maintain({ retireLegacy: true });
        check(maintenance.legacy.removed && !app.status().migration.legacyRetained, 'Application maintenance did not retire main');
        check(await request(raw.transaction('readers').objectStore('readers').count()) === 0, 'Application left pins after maintenance');
        await app.close(); raw.close();
        return { conversations: 120, largeFields: large.size, largeReads, verifiedBytes: maintenance.legacy.verifiedBytes };
    }, versions);
    assert.equal(migrated.largeReads, 0); assert.ok(migrated.largeFields >= 4);
    await page.close(); page = await context.newPage(); await page.goto(origin);
    const reopened = await page.evaluate(async () => {
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'app-migration' });
        const view = await app.acquireStartup();
        const result = { count: view.conversations.total, lang: view.settings.data.lang, legacy: app.status().migration.legacyRetained };
        await view.release(); await app.close(); return result;
    });
    assert.deepEqual(reopened, { count: 120, lang: 'en', legacy: false });
    console.log('Bundled record application: explicit empty startup, migration, paged bootstrap, dirty saves, leases, maintenance and restart passed', JSON.stringify(migrated));
} finally { await context.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); }

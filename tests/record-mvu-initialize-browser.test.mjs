import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(html.slice(start + 10));
    return html.slice(start, start + 10 + end.index);
}
const functions = ['isPlainObject', 'cloneJsonData', 'canonicalizeCommunityCardNewlines', 'getMvuRuntimeState',
    'getActiveMvuMessageContent', 'getActiveMvuManualData', 'getActiveMvuSwipeIndex', 'calculateMvuSnapshotAt',
    'invalidateMvuRuntime', 'initializeMvuConversation', 'ensureMvuConversation', 'enqueueRecordMvuInitialization',
    'collectMvuWorldBookEntries', 'getConversationCharacters', 'passesConversationCharacterFilter', 'passesCharacterFilter',
    'hashFrontendText', 'getMvuEntryLabel', 'normalizeWorldBookBindingIds', 'isSafeStorageId', 'getGlobalWorldBookIds',
    'getEffectiveWorldBookIds', 'getGroupMembers', 'isGroupChat', 'getCharacterTavernHelperScriptRecords',
    'getCharacterTavernHelperVariables', 'seedConversationTavernHelperVariables', 'isHostProtocolTavernHelperScript',
    'tavernHelperScriptHasRemoteImport', 'tavernHelperScriptDedupeKey'].map(extract).join('\n');
const interpreter = html.slice(html.indexOf('var MVU_STATE_VERSION ='), html.indexOf('function emitMvuUpdateEvents(')) + '\n' +
    html.slice(html.indexOf('function mergeParsedMvuInit('), html.indexOf('var MVU_CHECKPOINT_INTERVAL =')); 
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + interpreter + '\n' + functions + '\nvar MVU_CHECKPOINT_INTERVAL = 100; var state;</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const canonical = value => JSON.stringify(value, function(key, item) { return item && !Array.isArray(item) && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item; });
        const idb = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-mvu-init', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const tag = obj => '<initvar>' + JSON.stringify(obj) + '</initvar>';
        const delta = n => '<JSONPatch>' + JSON.stringify([{ op: 'delta', path: '/score', value: n }]) + '</JSONPatch>';
        const entry = (score, extra = {}) => ({ comment: '[InitVar]', content: JSON.stringify({ score }), ...extra });
        function fixture() { return { ...structuredClone(empty), settings: { globalWorldBookIds: ['global', 'local', 'missing'] },
            conversations: { chat: { id: 'chat', updated: 100, worldBookIds: ['local'], character: { name: 'Alpha', tags: ['hero'],
                character_book: { entries: [entry(3)] }, extensions: { mvu: { initvar: '{"score":5}' }, tavern_helper: { variables: { same: 1, direct: true } } },
                rawCard: { data: { character_book: { entries: [entry(4)] }, extensions: { mvu: { initvar: '{"score":6}' }, TavernHelper: { variables: { same: 2, raw: true } } } } },
                first_mes: tag({ score: 70 }) }, stLocalVars: { same: 9 },
                worldInfo: { name: 'Chat book', entries: [entry(2.5)] }, messages: [
                    { id: 'a', role: 'assistant', content: tag({ score: 7 }) + delta(1) },
                    { id: 'u', role: 'user', content: delta(100) }, { id: 'b', role: 'assistant', content: delta(2) }
                ] } }, worldBooks: { local: { name: 'Local', entries: [entry(1, { enabled: false, disable: true })] },
                global: { name: 'Global', entries: [entry(2, { characterFilter: { tags: ['HERO'] } })] } } }; }
        async function install(input) {
            app.enqueue(Object.entries(input).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush();
        }
        async function persisted() { const lease = await app.acquireRead(); try { return (await lease.snapshot.readFields(lease.snapshot.root, ['conversations'], { maxBytes: 8 * 1024 * 1024 })).data.conversations.chat; } finally { await lease.release(); } }
        const options = extra => ({ conversationKey: 'chat', expectedRevision: app.status().revision, now: 12345, ...extra });
        const scenarios = [];
        function add(name, edit = () => {}, force = false) { const input = fixture(); edit(input, input.conversations.chat); scenarios.push({ name, input, force }); }
        function minimal(s, c) { s.settings = {}; s.worldBooks = {}; delete c.worldInfo; c.worldBookIds = []; c.character = { name: 'Alpha' }; c.messages = []; }
        add('ordered-all-sources');
        add('disabled-initvar-still-seeds', (s, c) => { c.character = {}; c.messages = []; delete c.worldInfo; });
        add('global-filter-excludes', (s, c) => { s.worldBooks.global.entries[0].characterFilter = { names: ['Alpha'], isExclude: true }; c.character.extensions = {}; c.character.rawCard = {}; delete c.worldInfo; c.messages = []; });
        add('local-bypasses-filter', s => s.worldBooks.local.entries[0].characterFilter = { names: ['Nobody'] });
        add('dedup-earliest-fingerprint', (s, c) => { c.character.extensions = {}; c.character.rawCard = {}; c.character.character_book = {}; c.messages = []; c.worldInfo.entries = [entry(1)]; s.worldBooks.global.entries = [entry(1)]; });
        add('dictionary-entry-order', (s, c) => { s.worldBooks.local.entries = { 10: entry(10), 2: entry(20) }; c.character = {}; c.messages = []; delete c.worldInfo; s.settings = {}; });
        add('content-tag-without-label', (s, c) => { minimal(s, c); c.worldInfo = { entries: [{ content: tag({ score: 31 }) }] }; });
        add('raw-outer-fallback', (s, c) => { c.character.rawCard = { data: [], extensions: { mvu: { initvar: '{"outer":true}' } } }; });
        add('raw-data-overrides-outer', (s, c) => { c.character.rawCard.extensions = { mvu: { initvar: '{"wrong":true}' } }; });
        add('muted-group-order', (s, c) => { const first = c.character; c.group = { members: [{ order: 2, character: first }, { order: 1, muted: true, character: {
            name: 'Beta', first_mes: tag({ group: true }), extensions: { tavern_helper: { variables: { direct: false, beta: true } }, mvu: { initvar: '{"score":33}' } }
        } }] }; c.messages = []; });
        add('greeting-selected-swipe', (s, c) => Object.assign(c.messages[0], { swipes: [tag({ score: 11 }), tag({ score: 12 }) + delta(1)], swipe_id: '1' }));
        add('greeting-invalid-swipe-owner-preserved', (s, c) => Object.assign(c.messages[0], { swipes: [tag({ score: 11 })], swipe_id: 'invalid' }));
        add('greeting-case-insensitive-role', (s, c) => c.messages[0].role = 'ASSISTANT');
        add('first-assistant-only-fallback', (s, c) => { c.messages[0].content = 'hello'; c.messages[2].content = tag({ score: 999 }); });
        add('alternate-greeting-first-nonempty', (s, c) => { c.messages = []; c.character.first_mes = '<initvar> </initvar>'; c.character.alternate_greetings = ['hello', tag({ score: 81 }), tag({ score: 82 })]; });
        add('group-only-greeting', (s, c) => { c.messages = []; c.character.first_mes = ''; c.character.alternate_greetings = ['']; c.character.group_only_greetings = [tag({ score: 91 })]; c.group = { members: [{ order: 0, character: c.character }, { order: 1, character: { name: 'Other' } }] }; });
        add('single-ignores-group-greeting', (s, c) => { c.messages = []; c.character.first_mes = ''; c.character.group_only_greetings = [tag({ wrong: true })]; });
        add('manual-checkpoint-replay', (s, c) => { c.messages[1].mvuManualData = { stat_data: { score: 50 } }; c.messages[2].swipes = [delta(3), delta(4)]; c.messages[2].swipe_id = 1; c.messages[2].mvuManualData = { stat_data: { score: 90 } }; c.messages[2].mvuManualSwipeId = 0; });
        add('empty-message-slots', (s, c) => { c.messages.unshift(null); c.messages.push(null); });
        add('no-markers-no-seeding', (s, c) => { minimal(s, c); c.character.first_mes = tag({ alone: true }); c.character.extensions = { tavern_helper: { variables: { shouldNotSeed: true } } }; });
        add('empty-explicit-force', minimal, true);
        add('force-replaces-existing', (s, c) => { c.mvu = { version: 1, initial: { stat_data: { score: -1 } }, current: { stat_data: { score: -2 } }, extra: true }; }, true);
        add('force-repairs-scalar-mvu', (s, c) => { c.mvu = 'broken'; }, true);
        add('force-repairs-array-mvu', (s, c) => { c.mvu = [1, 2]; }, true);
        add('valid-existing-noop', (s, c) => { c.mvu = { version: 1, initial: { stat_data: { score: -1 } }, current: { stat_data: { score: -2 } }, extra: true }; });
        add('upgrade-existing-keeps-extra', (s, c) => { c.mvu = { version: 0, initial: { score: 80 }, current: null, initializedAt: 12, extra: true }; });
        add('missing-initial-rebuild', (s, c) => { c.mvu = { version: 0, current: { score: 999 } }; });
        add('false-mvu-no-markers', (s, c) => { minimal(s, c); c.mvu = false; });
        function scriptOnly(s, c) { minimal(s, c); c.character.extensions = { tavern_helper: { scripts: [
            { id: 'schema', content: "registerMvuSchema(z.object({ score: z.number().default(5), nested: z.object({ name: z.string().default('x') }) }));" }
        ] } }; }
        add('zod-defaults', scriptOnly);
        add('zod-disabled-register-is-marker', (s, c) => { scriptOnly(s, c); c.character.extensions.tavern_helper.scripts[0].enabled = false; });
        add('zod-without-register-not-marker', (s, c) => { scriptOnly(s, c); c.character.extensions.tavern_helper.scripts[0].content = 'z.object({ score: z.number().default(5) })'; });
        add('zod-without-register-force', (s, c) => { scriptOnly(s, c); c.character.extensions.tavern_helper.scripts[0].content = 'z.object({ score: z.number().default(5) })'; }, true);
        add('zod-dedup-direct-before-raw', (s, c) => { scriptOnly(s, c); c.character.rawCard = { extensions: { tavern_helper: { scripts: [{ id: 'schema', content: 'registerMvuSchema(z.object({ wrong: z.number().default(99) }))' }] } } }; });
        add('zod-fallback-suppressed-by-greeting', (s, c) => { scriptOnly(s, c); c.character.first_mes = tag({ score: 12 }); });
        add('inactive-swipe-marker', (s, c) => { minimal(s, c); c.messages = [{ role: 'assistant', content: '', swipes: ['plain', '<JSONPatch>[]</JSONPatch>'], swipe_id: 0 }]; });
        add('user-message-marker', (s, c) => { minimal(s, c); c.messages = [{ role: 'user', content: tag({ ignored: true }) }]; });
        let events = [];
        window.emitTavernEvent = (name, detail) => events.push({ name, detail });
        for (const { name, input, force } of scenarios) {
            const expectedInput = structuredClone(input); state = expectedInput; events = [];
            if (force) initializeMvuConversation(expectedInput.conversations.chat, true); else ensureMvuConversation(expectedInput.conversations.chat);
            const expected = expectedInput.conversations.chat, expectedEvents = structuredClone(events); events = [];
            if (expected.mvu?.initializedAt && expected.mvu.initializedAt !== 12) expected.mvu.initializedAt = 12345;
            await install(input); state = new Proxy({}, { get() { throw Error('Record initialization read old state'); } });
            const change = await enqueueRecordMvuInitialization(app, options({ force }));
            check(events.length === 0, 'Precommit event: ' + name); await app.flush();
            const actual = await persisted();
            check(canonical(actual) === canonical(expected), name + ' mismatch\n' + JSON.stringify(actual) + '\n' + JSON.stringify(expected));
            const event = change.effects.mvuInitialized;
            if (event) emitTavernEvent('mag_variable_initialized', event);
            check(JSON.stringify(events) === JSON.stringify(expectedEvents), 'Event mismatch: ' + name);
            check(app.status().activeLeases === 0, 'Leaked lease: ' + name);
        }
        await install(fixture());
        const revision = app.status().revision;
        for (const limits of [{ maxReadBytes: 10 }, { maxStateBytes: 10 }, { maxScan: 1 }, { worldInfo: { maxContentBytes: 1 } }, { replay: { maxScan: 1 } }]) {
            await rejects(() => enqueueRecordMvuInitialization(app, options(limits)), 'RECORD_READ_BUDGET');
            check(app.status().revision.revision === revision.revision && app.status().pendingBatches === 0, 'Budget accepted partial initialization');
        }
        const aborted = new AbortController(); aborted.abort();
        await rejects(() => enqueueRecordMvuInitialization(app, options({ signal: aborted.signal })), 'AbortError');
        const stale = options(); app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision });
        await rejects(() => enqueueRecordMvuInitialization(app, stale), 'RECORD_STALE_VIEW'); await app.flush();
        const pinned = await app.acquireRead(), change = await enqueueRecordMvuInitialization(app, options());
        const db = await idb(indexedDB.open('record-mvu-init'));
        const head = await idb(db.transaction('control').objectStore('control').get('active'));
        const addChunk = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return addChunk.apply(this, args); };
        try { await rejects(() => app.flush(), 'QuotaExceededError'); } finally { IDBObjectStore.prototype.add = addChunk; }
        check(JSON.stringify(head) === JSON.stringify(await idb(db.transaction('control').objectStore('control').get('active'))) && app.status().pendingBatches === 1, 'Partial initialization published');
        await app.flush(); check((await persisted()).mvu.current.stat_data.score === 10, 'Retry did not save initialization');
        check(!(await pinned.snapshot.readFields(pinned.snapshot.root, ['conversations'], { maxBytes: 65536 })).data.conversations.chat.mvu, 'Pinned snapshot changed');
        await pinned.release(); db.close();
        const stableRevision = app.status().revision;
        const noop = await enqueueRecordMvuInitialization(app, options());
        check(!noop.changed && app.status().revision.revision === stableRevision.revision, 'Repeated ensure wrote again');
        // Initialization cannot hydrate avatars, attachments, arbitrary card data,
        // unrelated conversations or unselected response bodies.
        const large = fixture(), largeConv = large.conversations.chat;
        largeConv.character.avatar = 'avatar'.repeat(120000);
        largeConv.character.rawCard.data.unused = 'raw'.repeat(240000);
        largeConv.messages[0].attachments = [{ dataUrl: 'image'.repeat(150000) }];
        largeConv.messages[0].swipes = [tag({ score: 7 }) + delta(1), 'inactive'.repeat(100000)];
        largeConv.messages[0].swipe_id = 0;
        large.conversations.other = { messages: [{ content: 'other'.repeat(150000) }] };
        await install(large);
        const guardDb = await idb(indexedDB.open('record-mvu-init'));
        const payloads = await idb(guardDb.transaction('payloads').objectStore('payloads').getAll());
        const keys = await idb(guardDb.transaction('payloads').objectStore('payloads').getAllKeys());
        const huge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536));
        const get = IDBObjectStore.prototype.get; let forbiddenReads = 0;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && huge.has(key[0])) { forbiddenReads++; throw Error('Unneeded large initialization payload read'); }
            return get.call(this, key);
        };
        try { await enqueueRecordMvuInitialization(app, options({ maxReadBytes: 16384 })); await app.flush(); }
        finally { IDBObjectStore.prototype.get = get; guardDb.close(); }
        check(forbiddenReads === 0 && (await persisted()).mvu.current.stat_data.score === 10, 'Unbounded initialization read');
        // Large unselected lore/scripts must be scanned as windows, not loaded
        // against the much smaller selected-source read budget.
        const streamed = fixture(), streamedConv = streamed.conversations.chat;
        minimal(streamed, streamedConv);
        streamedConv.worldInfo = { entries: [entry(0, { content: '{}' }), { comment: 'ordinary', content: 'lore'.repeat(180000) }] };
        streamedConv.character.extensions = { tavern_helper: { scripts: [{ id: 'ordinary', content: 'script'.repeat(120000) }] } };
        await install(streamed);
        await rejects(() => enqueueRecordMvuInitialization(app, options({ maxScanBytes: 100 })), 'RECORD_READ_BUDGET');
        await enqueueRecordMvuInitialization(app, options({ maxReadBytes: 4096, worldInfo: { maxContentBytes: 4096 } })); await app.flush();
        check(Object.keys((await persisted()).mvu.initial.stat_data).length === 0, 'Streaming scan changed defaults');
        const inactiveMarker = fixture(), markerConv = inactiveMarker.conversations.chat;
        minimal(inactiveMarker, markerConv);
        markerConv.messages = [{ role: 'assistant', swipes: ['plain', 'x'.repeat(700000) + '<initvar>'], swipe_id: 0 }];
        await install(inactiveMarker);
        await enqueueRecordMvuInitialization(app, options({ maxReadBytes: 4096 })); await app.flush();
        check(Boolean((await persisted()).mvu), 'Large inactive-swipe marker was missed');
        markerConv.messages[0].swipes[1] = 'x'.repeat(700000) + '<initvariable>';
        await install(inactiveMarker);
        check(!(await enqueueRecordMvuInitialization(app, options({ maxReadBytes: 4096 }))).changed, 'Marker word boundary matched initvariable');
        await install(fixture());
        const request = options(), initialization = enqueueRecordMvuInitialization(app, request);
        request.conversationKey = 'other'; request.force = true; request.now = 999;
        const captured = await initialization; captured.effects.mvuInitialized.variables.stat_data.score = 999;
        await app.flush(); check((await persisted()).mvu.current.stat_data.score === 10 && (await persisted()).mvu.initializedAt === 12345, 'Mutable request/effect changed accepted plan');
        // A release error rejects admission and retains a cleanup handle.
        await install(fixture()); const beforeRelease = app.status().revision;
        const remove = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function(...args) { if (this.name === 'readers') throw new DOMException('release fault', 'QuotaExceededError'); return remove.apply(this, args); };
        try { await rejects(() => enqueueRecordMvuInitialization(app, options()), 'QuotaExceededError'); }
        finally { IDBObjectStore.prototype.delete = remove; }
        check(app.status().revision.revision === beforeRelease.revision && app.status().pendingLeaseReleases === 1, 'Release fault accepted initialization');
        await app.retryCleanup(); check(app.status().activeLeases === 0, 'Initialization lease cleanup failed');
        await enqueueRecordMvuInitialization(app, options()); await app.flush();
        await app.close();
        const reopened = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-mvu-init' });
        const lease = await reopened.acquireRead();
        check((await lease.snapshot.readFields(lease.snapshot.root, ['conversations'], { maxBytes: 65536 })).data.conversations.chat.mvu.current.stat_data.score === 10, 'Reopen lost initialization');
        await lease.release(); await reopened.close();
        return { scenarios: scenarios.length, retries: true, isolation: true, reopen: true, effect: change.effects.mvuInitialized.chatId, forbiddenReads, streamingSources: true, cleanupRetry: true };
    });
    console.log('record MVU initialization:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

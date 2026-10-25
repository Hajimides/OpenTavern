import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name); const end = /\r?\n}\r?\n/.exec(html.slice(start));
    assert.ok(end, name); return html.slice(start, start + end.index + end[0].length);
}
const functions = ['defaultSillyTavernPreset', 'presetHasContent', 'countSubstantialSnapshotParts', 'makeBuiltinPresetLibrary',
    'normalizePresetLibrary', 'makePresetLibraryFromLegacy', 'ensureSillyTavernPresetLibrary', 'getPresetById', 'getActiveSillyTavernPreset',
    'normalizeRuntimeSillyTavernPreset', 'normalizePromptRole', 'normalizeSillyTavernMarkerId', 'isSillyTavernDynamicMarker',
    'isSillyTavernSystemPromptIdentifier', 'normalizeSillyTavernInjectionTrigger', 'normalizeSillyTavernOrderItems',
    'pickSillyTavernPromptOrderGroup', 'applySillyTavernPresetOrderGroup', 'prepareRecordPromptPreset'].map(extract).join('\n');
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '\n' + functions +
        '\nvar validatedPresetLibraryRef = null, unsupportedPresetLibraryRef = null, unsupportedPresetFallback = null, presetLibraryMigrated = false;</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 2200) + '\n' + String(JSON.stringify(b)).slice(0, 2200));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        let app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-preset', confirmedEmpty: true, createInitialSnapshot: () => empty });
        window.makeId = () => crypto.randomUUID();
        async function install(settings) { app.enqueue([{ op: 'set', path: ['settings'], value: settings }], { expectedRevision: app.status().revision }); await app.flush(); }
        const preset = (name = 'active') => ({ name, importedAt: 42, squashSystemMessages: 1, wiFormat: 3, unknown: { retained: true },
            regexScripts: [{ findRegex: 'a', replaceString: 'b' }], regexScriptsEnabled: true, assistantPrefill: 'prefill',
            promptOrderCharacterId: 100001,
            promptOrderGroups: [{ characterId: 100000, items: [{ identifier: 'main', enabled: true }] },
                { characterId: 100001, items: [{ identifier: 'main', enabled: false }, { identifier: 'chatHistory', enabled: true }] }],
            prompts: [{ id: 'main', role: '2', content: 'main', enabled: true, injection_trigger: [' NORMAL ', 'continue'], injection_depth: 3 },
                { identifier: 'chatHistory', marker: true, name: 'history' }, { id: 'extra', role: 'unknown', content: 3 }] });
        const library = () => ({ version: 1, activeId: 'active', items: [{ id: 'builtin', preset: {} }, { id: 'active', preset: preset() }] });
        function oracle(settings) {
            window.state = { settings: structuredClone(settings) }; validatedPresetLibraryRef = null; unsupportedPresetLibraryRef = null; unsupportedPresetFallback = null;
            const result = normalizeRuntimeSillyTavernPreset(getActiveSillyTavernPreset());
            window.state = new Proxy({}, { get() { throw Error('Legacy state read'); } }); return result;
        }
        const cases = [
            ['absent', {}], ['false-library', { sillyTavernPresetLibrary: false }], ['empty-legacy', { sillyTavernPreset: defaultSillyTavernPreset() }],
            ['whitespace-legacy', { sillyTavernPreset: { name: '  ', importedAt: '\n' } }], ['legacy', { sillyTavernPreset: preset() }],
            ['legacy-unknown-only', { sillyTavernPreset: { future: true } }],
            ['future', { sillyTavernPresetLibrary: { version: 9, items: [] } }], ['array-library', { sillyTavernPresetLibrary: [] }],
            ['malformed-item', { sillyTavernPresetLibrary: { version: 1, items: [null] } }],
            ['malformed-preset', { sillyTavernPresetLibrary: { version: 1, items: [{ id: 'builtin', preset: [] }] } }]
        ];
        const add = (name, change = () => {}) => { const value = library(); change(value); cases.push([name, { sillyTavernPresetLibrary: value }]); };
        add('active'); add('builtin', l => { l.activeId = 'builtin'; l.items[0].preset = preset('builtin'); });
        add('missing-active', l => { l.activeId = 'missing'; }); add('missing-builtin', l => { l.items.shift(); });
        add('empty-library', l => { l.items = []; });
        add('duplicate-active', l => { l.items.push({ id: 'active', preset: preset('duplicate ignored') }); });
        add('duplicate-builtin', l => { l.activeId = 'builtin'; l.items.push({ id: 'builtin', preset: preset('duplicate builtin') }); });
        add('group-index', l => { l.items[1].preset.promptOrderCharacterId = 'group-0'; });
        add('unknown-group', l => { l.items[1].preset.promptOrderCharacterId = 'missing'; });
        add('legacy-order-only', l => { delete l.items[1].preset.promptOrderGroups; l.items[1].preset.promptOrder = ['main', { id: 'extra', enabled: false }]; });
        add('unknown-fields', l => { l.items[1].preset.customMetadata = { text: 'preserved' }; });
        add('paged-library', l => { l.items.splice(1, 0, ...Array.from({ length: 205 }, (_, i) => ({ id: 'unused-' + i, preset: {} }))); });
        let comparisons = 0;
        for (const [name, config] of cases) {
            const expected = oracle(config); await install(config); const before = app.status().revision.revision, view = await app.acquireConversationView();
            const actual = await prepareRecordPromptPreset(view).catch(error => { error.message = name + ': ' + error.message; throw error; }); equal(actual.preset, expected, 'Active preset mismatch ' + name);
            check(actual.outputBytes === new TextEncoder().encode(JSON.stringify(actual.preset)).byteLength, 'Prepared output budget incorrect');
            check(app.status().revision.revision === before && !app.status().pendingBatches, 'Read normalized live settings');
            actual.preset.name = 'local mutation'; equal((await prepareRecordPromptPreset(view)).preset, expected, 'Projection mutation changed store');
            if (name === 'active') equal((await view.readPromptPreset()).preset, config.sillyTavernPresetLibrary.items[1].preset, 'Normalization persisted into raw preset');
            await view.release(); comparisons++;
        }
        // A bad later item makes the entire library unsupported, even when an
        // earlier selected preset exists. Its body must never be read first.
        const huge = 'inactive😀'.repeat(50000), large = library();
        large.items.push({ id: 'inactive', preset: { prompts: [{ content: huge }], extra: huge } });
        const config = { sillyTavernPresetLibrary: large, sillyTavernPreset: { text: huge }, apiKey: huge, userDescription: huge };
        await install(config);
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const db = await request(indexedDB.open('record-prompt-preset'));
        const payloads = await request(db.transaction('payloads').objectStore('payloads').getAll()), keys = await request(db.transaction('payloads').objectStore('payloads').getAllKeys());
        const blocked = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)), get = IDBObjectStore.prototype.get; let unusedReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && blocked.has(key[0])) { unusedReads++; throw Error('Inactive preset/settings body loaded'); } return get.call(this, key); };
        let view;
        try {
            view = await app.acquireConversationView(); equal((await prepareRecordPromptPreset(view)).preset, oracle(config), 'Inactive huge preset changed selection');
            for (const options of [{ maxMetadataBytes: 1 }, { maxPresetBytes: 1 }, { maxScan: 1 }, { maxRows: 1 }, { maxOutputBytes: 1 }]) await rejects(() => prepareRecordPromptPreset(view, options), 'RECORD_READ_BUDGET');
            const abort = new AbortController(); abort.abort(); await rejects(() => prepareRecordPromptPreset(view, { signal: abort.signal }), 'AbortError');
            const during = new AbortController(), pending = prepareRecordPromptPreset(view, { signal: during.signal });
            await rejects(() => view.release(), 'RECORD_BUSY'); during.abort(); await rejects(() => pending, 'AbortError');
            await rejects(() => view.readPromptPreset({ preparePreset: async () => ({}) }), 'TypeError');
            const mutate = new AbortController(); await rejects(() => view.readPromptPreset({ signal: mutate.signal, preparePreset: raw => { mutate.abort(); return raw; } }), 'AbortError');
            const options = { maxScan: 10000 }, captured = prepareRecordPromptPreset(view, options); options.maxScan = 1;
            equal((await captured).preset, oracle(config), 'Options changed during read');
        } finally { IDBObjectStore.prototype.get = get; db.close(); }
        const changed = library(); changed.items[1].preset.name = 'new selection'; await install({ sillyTavernPresetLibrary: changed });
        check((await prepareRecordPromptPreset(view)).preset.name === 'active', 'Pinned preset moved'); await view.release();
        view = await app.acquireConversationView(); check((await prepareRecordPromptPreset(view)).preset.name === 'new selection', 'Fresh preset stale'); await view.release();
        const malformed = library(); malformed.items[1].preset = { text: huge }; malformed.items.push({ id: 'bad', preset: null });
        await install({ sillyTavernPresetLibrary: malformed }); view = await app.acquireConversationView();
        check((await prepareRecordPromptPreset(view, { maxPresetBytes: 1 })).status === 'unsupported', 'Selected body read before whole library shape check'); await view.release();
        const badId = library(); badId.items[1].id = {}; await install({ sillyTavernPresetLibrary: badId }); view = await app.acquireConversationView();
        await rejects(() => prepareRecordPromptPreset(view), 'RECORD_NORMALIZATION_REQUIRED'); await view.release();
        await install({ sillyTavernPreset: ['legacy'] }); view = await app.acquireConversationView();
        await rejects(() => prepareRecordPromptPreset(view), 'RECORD_NORMALIZATION_REQUIRED'); await view.release();
        await install({ sillyTavernPresetLibrary: changed }); check(app.status().activeLeases === 0, 'Preset leases leaked'); await app.close();
        app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-prompt-preset' }); view = await app.acquireConversationView();
        check((await prepareRecordPromptPreset(view)).preset.name === 'new selection', 'Reopen lost active preset'); await view.release(); await app.close();
        return { comparisons, unusedLargeReads: unusedReads, pinnedPreset: true, defaultsAndUnsupportedPreserved: true, noReadWrites: true,
            budgetsAndCancellation: true, optionCapture: true, reopened: true, leases: 0 };
    });
    console.log('record prompt preset:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

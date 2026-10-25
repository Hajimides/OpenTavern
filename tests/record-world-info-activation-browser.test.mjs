import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import * as phase2 from '../src/prompt-phase2.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
// The oracle is the activation implementation before the explicit-core split.
const baseline = execFileSync('git', ['show', process.env.OT_WI_BASELINE || 'b7a4eca:index.html'], { cwd: new URL('..', import.meta.url), maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
const bundle = ['ot-record-application', 'ot-phase2-core'].map(id => html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'))[1]).join('\n');
function extract(source, name) {
    let start = source.indexOf('async function ' + name + '(');
    if (start < 0) start = source.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(source.slice(start)); assert.ok(end, name);
    return source.slice(start, start + end.index + end[0].length);
}
const common = ['normalizeWIEntry', 'normalizeWorldInfoActivationOverride', 'getWorldInfoActivationOverride', 'applyWorldInfoActivationOverride',
    'buildScanText', 'entryMatchesKeys', 'entryMatchesSecondary', 'escapeRegex', 'passesCharacterFilter', 'passesConversationCharacterFilter',
    'passesProbability', 'hashSillyTavernPickSeed', 'processTimedEffects', 'applyWorldInfoBudget', 'estimateTokens', 'getCharacterDepthPrompt',
    'normalizeCharacterDepthPrompt', 'mapSillyTavernNoteRole'];
const positions = '\nvar WI_POS = {BEFORE_CHAR:0,AFTER_CHAR:1,BEFORE_EX:2,AFTER_EX:3,TOP_AN:4,BOTTOM_AN:5,AT_DEPTH:6,OUTLET:7};';
const legacyScript = [...common, 'getActivatedWorldInfo', 'getEffectiveWorldBookIds', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds',
    'isSafeStorageId', 'getConversationCharacters', 'isGroupChat', 'getGroupMembers', 'getConversationMessageCount'].map(name => extract(baseline, name)).join('\n') + positions;
const recordScript = [...common, 'getWorldInfoScanRowCount', 'prepareRecordWorldInfoActivation', 'appendWorldInfoActivationEntries',
    'computeWorldInfoActivation'].map(name => extract(html, name)).join('\n') + positions;
// The refactored legacy wrapper must equal the baseline as well.
const currentScript = [...common, 'getActivatedWorldInfo', 'appendWorldInfoActivationEntries', 'computeWorldInfoActivation', 'getEffectiveWorldBookIds',
    'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'isSafeStorageId', 'getConversationCharacters', 'isGroupChat', 'getGroupMembers',
    'getConversationMessageCount'].map(name => extract(html, name)).join('\n') + positions;

const big = 'B'.repeat(200000);
function fixture() {
    const entry = (uid, extra) => ({ uid, comment: 'entry ' + uid, content: 'content ' + uid, ...extra });
    return {
        settings: { userName: 'Reader', userDescription: 'Persona knows moonstone', globalWorldBookIds: ['global', 'local', 'bad id', 'missing'],
            worldInfoBudgetEnabled: false, worldInfoBudget: 2048 },
        worldBooks: {
            local: { name: 'Local', entries: {
                10: entry(10, { key: ['dragon'], order: 3, position: 'after_char' }),
                2: entry(2, { keys: ['castle'], secondary_keys: ['gate', 'moat'], selective: true, extensions: { selectiveLogic: 1 } }),
                a: entry('a', { key: ['/sw(or)d/i'], position: 4, order: 1 }),
                b: entry(undefined, { key: ['Hero'], caseSensitive: true, matchWholeWords: true, position: 'at_depth', depth: 2, role: 1 }),
                c: entry('c', { constant: true, content: 'always on', position: 5 }),
                d: entry('d', { key: ['moonstone'], matchPersonaDescription: true, scanDepth: 1 }),
                e: entry('e', { key: ['scales'], matchCharacterDescription: true }),
                f: entry('f', { key: ['secret'], matchCharacterDepthPrompt: true, extensions: { position: 'outlet', outlet_name: 'Lore' } }),
                g: entry('g', { key: ['content 10'], position: 0 }),
                h: entry('h', { key: ['dragon'], preventRecursion: true, extensions: { group: 'g1', group_weight: 5 }, order: 7 }),
                i: entry('i', { key: ['dragon'], extensions: { group: 'g1' }, order: 9 }),
                j: entry('j', { key: ['always'], extensions: { delay_until_recursion: true } }),
                k: entry('k', { enabled: false, key: ['dragon'] }),
                l: entry('l', { key: ['dragon'], characterFilter: { names: ['Beta'], tags: [] } }),
                m: entry('m', { key: ['dragon'], characterFilter: { isExclude: true, names: [], tags: ['villain'] } }),
                n: entry('n', { key: ['dragon'], useProbability: true, probability: 40 }),
                o: entry('o', { key: ['ancient'], scanDepth: -1 }),
                p: entry('p', { key: ['dragon'], sticky: 2, cooldown: 1, order: 11 }),
                q: entry('q', { key: ['dragon'], delay: 9 })
            } },
            global: { name: 'Global', entries: [entry('g0', { key: ['DRAGON'], extensions: { case_sensitive: true } }), null, 'text',
                entry('g2', { key: ['knight'], scanDepth: '2' })] },
            unused: { entries: { u: entry('u', { constant: true, content: big }) } }
        },
        conversations: { chat: { id: 'chat', worldBookIds: ['local', 'local'], character: { name: 'Alpha', tags: ['hero'],
            description: 'Alpha has scales', personality: 'brave', scenario: 'castle', creator_notes: 'notes',
            extensions: { depth_prompt: { prompt: 'a secret depth' }, unrelated: big } },
        worldInfo: { entries: { x: { uid: 1, key: ['dragon'], content: 'conversation lore' } } },
        _wiTimedEffects: { stale: { lastActivatedTurn: 0, stickyUntil: 0, cooldownUntil: 0 } },
        messages: [{ role: 'user', content: 'ancient ' + big }, { role: 'assistant', content: 'old reply' }, { role: 'system', content: 'dragon in system' },
            { role: 'user', content: 'A dragon near the castle gate and moat' }, { role: 'assistant', stage: 'second', content: 'Hero swords' },
            { role: 'user', content: 'knight' }] } },
        activeConvId: 'chat', conversationOrder: ['chat'], characters: {}, worldBookOrder: []
    };
}
const local = f => f.worldBooks.local.entries, chat = f => f.conversations.chat;
const scenarios = [
    ['base'], ['preview', () => {}, { preview: true }], ['seeded', () => {}, { seed: 'seed-a' }], ['seeded-b', () => {}, { seed: 'seed-b' }],
    ['override-constant', f => { chat(f).worldInfoActivationOverride = 'constant'; }],
    ['override-off', f => { chat(f).worldInfoActivationOverride = 'off'; }],
    ['group', f => { chat(f).group = { members: [{ order: 2, character: { name: 'Beta', tags: ['villain'] } }, { order: 1, muted: true, character: { name: 'Gamma' } }] }; }],
    ['single-no-character', f => { chat(f).character = null; }],
    ['budget', f => { f.settings.worldInfoBudgetEnabled = true; f.settings.worldInfoBudget = '6'; local(f).c.extensions = { ignore_budget: true }; }],
    ['budget-default', f => { f.settings.worldInfoBudgetEnabled = true; f.settings.worldInfoBudget = 'x'; local(f).a.content = 'x'.repeat(9000); }],
    ['sticky-restore', f => { chat(f)._wiTimedEffects = { [JSON.stringify(['book:local', 'p'])]: { lastActivatedTurn: 1, stickyUntil: 4, cooldownUntil: 5 } };
        chat(f).messages[3].content = 'quiet'; }],
    ['cooldown', f => { chat(f)._wiTimedEffects = { [JSON.stringify(['book:local', 'p'])]: { lastActivatedTurn: 1, stickyUntil: 1, cooldownUntil: 4 } }; }],
    ['same-turn', f => { chat(f)._wiTimedEffects = { [JSON.stringify(['book:local', 'p'])]: { lastActivatedTurn: 3, stickyUntil: 5, cooldownUntil: 6 } }; }],
    ['group-scoring', f => { local(f).h.extensions.use_group_scoring = true; local(f).i.keysecondary = ['castle']; local(f).i.selective = true; }],
    ['scan-depths', f => { local(f).d.scanDepth = 0; local(f)[10].scanDepth = 0.5; local(f).e.scanDepth = '1'; local(f)[2].scanDepth = 2.7; }],
    ['scan-all-negative', f => { local(f)[10].scanDepth = -5; }],
    ['scan-large', f => { local(f)[10].scanDepth = 100; }],
    ['recursion', f => { local(f).j.key = ['content 10']; local(f).g.excludeRecursion = true; local(f).h.content = 'mentions castle'; }],
    ['no-books', f => { chat(f).worldBookIds = []; f.settings.globalWorldBookIds = []; delete chat(f).worldInfo; }],
    ['legacy-array-book', f => { chat(f).worldBookIds = []; f.settings.globalWorldBookIds = []; chat(f).worldInfo.entries = [{ key: ['knight'], content: 'array legacy' }]; }],
    ['secondary-logic', f => { [0, 2, 3, 9].forEach((logic, i) => { local(f)['s' + i] = { uid: 's' + i, key: ['dragon'], keysecondary: ['moat', 'missing'], selective: true, selectiveLogic: logic, content: 's' + i }; }); }],
    ['falsy-book', f => { f.worldBooks.local = 0; }],
    ['shallow-scan', f => { delete local(f).o; }]
];
function legacy(input, options, script) {
    const conv = input.conversations.chat;
    const runtime = { state: input, console, JSON, structuredClone, OpenTavernPromptPhase2: phase2, activePromptAssemblySeed: options.seed || null,
        Math: Object.assign(Object.create(Math), { random: () => 0.33 }) };
    vm.createContext(runtime); vm.runInContext(script, runtime);
    const result = runtime.getActivatedWorldInfo(conv, { preview: options.preview === true });
    return JSON.parse(JSON.stringify({ result, timed: conv._wiTimedEffects, warning: !!conv._wiBudgetWarning }));
}
const cases = [];
for (const [name, configure = () => {}, options = {}] of scenarios) {
    const input = fixture(); configure(input);
    const expected = legacy(structuredClone(input), options, legacyScript);
    assert.deepEqual(legacy(structuredClone(input), options, currentScript), expected, 'refactored legacy wrapper differs: ' + name);
    cases.push({ name, input, options, expected });
}
const page = '<!doctype html><script>' + bundle + '\n' + recordScript.replace(/<\/script/gi, '<\\/script') + '</script>';
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + String(JSON.stringify(a)).slice(0, 3000) + '\n' + String(JSON.stringify(b)).slice(0, 3000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code + ': ' + error?.message); }
        for (const key of ['state', 'activePromptAssemblySeed', 'getConversationMessageCount', 'getActiveConv', 'getEffectiveWorldBookIds', 'getConversationCharacters']) {
            Object.defineProperty(window, key, { get() { throw Error('Implicit world info dependency: ' + key); } });
        }
        Math.random = () => 0.33;
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-world-info-activation', confirmedEmpty: true, createInitialSnapshot: () => empty });
        async function install(value) {
            app.enqueue(Object.entries(value).map(([key, item]) => ({ op: 'set', path: [key], value: item })), { expectedRevision: app.status().revision });
            await app.flush();
        }
        const get = IDBObjectStore.prototype.get, stats = {};
        for (const item of cases) {
            await install(item.input);
            const raw = await request(indexedDB.open('record-world-info-activation'));
            const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
            const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys()); raw.close();
            const largeIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)); let largeReads = 0;
            IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && largeIds.has(key[0])) largeReads++; return get.call(this, key); };
            const view = await app.acquireConversationView(), before = app.status().revision.revision;
            let actual;
            try { actual = await prepareRecordWorldInfoActivation(view, 'chat', item.options); } finally { IDBObjectStore.prototype.get = get; }
            equal(actual.result, item.expected.result, 'Activation mismatch ' + item.name);
            const committed = actual.commitTimed ? actual.timed : item.input.conversations.chat._wiTimedEffects;
            equal(committed, item.expected.timed, 'Timed state mismatch ' + item.name);
            check(actual.budgetWarning === item.expected.warning, 'Budget warning mismatch ' + item.name);
            check(app.status().revision.revision === before && !app.status().pendingBatches, 'Activation wrote storage');
            stats[item.name] = { largeReads, scanMessages: actual.scanMessages };
            await view.release();
        }
        // The big first message is read only when some entry scans all rows.
        check(stats.base.largeReads > 0 && stats['scan-large'].largeReads > 0 && stats.base.scanMessages === 5, 'Base reads ' + JSON.stringify(stats));
        check(stats['shallow-scan'].largeReads === 0 && stats['shallow-scan'].scanMessages === 4 && stats['no-books'].largeReads === 0 &&
            stats['override-off'].largeReads === 0 && stats['override-off'].scanMessages === 0, 'Unneeded reads ' + JSON.stringify(stats));
        await install(cases[0].input);
        const view = await app.acquireConversationView();
        await rejects(() => prepareRecordWorldInfoActivation(view, 'chat', { sources: { maxBytes: 64 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordWorldInfoActivation(view, 'chat', { sources: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordWorldInfoActivation(view, 'chat', { scan: { maxBytes: 1024 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordWorldInfoActivation(view, 'chat', { scan: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        await rejects(() => prepareRecordWorldInfoActivation(view, 'chat', { turns: { maxScan: 1 } }), 'RECORD_READ_BUDGET');
        const cancelled = new AbortController(); cancelled.abort();
        await rejects(() => prepareRecordWorldInfoActivation(view, 'chat', { signal: cancelled.signal }), 'AbortError');
        const first = await prepareRecordWorldInfoActivation(view, 'chat');
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 5, 'content'], value: 'nothing' }], { expectedRevision: app.status().revision }); await app.flush();
        equal((await prepareRecordWorldInfoActivation(view, 'chat')).result, first.result, 'Pinned view changed after save');
        const fresh = await app.acquireConversationView();
        check(JSON.stringify((await prepareRecordWorldInfoActivation(fresh, 'chat')).result) !== JSON.stringify(first.result), 'Fresh view missed saved history');
        await fresh.release(); await view.release();
        check(app.status().activeLeases === 0, 'Activation leaked leases'); await app.close();
        return { cases: cases.length, stats };
    }, { cases });
    assert.equal(result.cases, cases.length);
    console.log('record world info activation:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

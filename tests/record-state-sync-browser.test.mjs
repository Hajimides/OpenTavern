import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async () => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        // Top-level order is rebuilt by every legacy save; nested order must match.
        const sorted = value => Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
        const equal = (a, b, message) => {
            a = sorted(a); b = sorted(b);
            if (JSON.stringify(a) === JSON.stringify(b)) return;
            const keys = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter(key => JSON.stringify(a?.[key]) !== JSON.stringify(b?.[key]));
            throw Error(message + ' at ' + JSON.stringify(keys) + ' order ' + JSON.stringify([Object.keys(a || {}), Object.keys(b || {})]) + '\n' +
                keys.map(key => String(JSON.stringify(a?.[key])).slice(0, 600) + ' | ' + String(JSON.stringify(b?.[key])).slice(0, 600)).join('\n'));
        };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; } check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code); }
        const big = 'A'.repeat(300000);
        const data = { stateSchemaVersion: 2, messageHistoryVersion: 1, lastSaved: 1, activeConvId: 'chat', conversationOrder: ['chat'], worldBookOrder: ['w1'],
            charactersMigrated: true,
            settings: { lang: 'en', userName: 'Reader', sillyTavernPresetLibrary: { version: 1, items: [{ id: 'builtin', preset: { prompts: [{ content: big }] } }] } },
            characters: { alpha: { name: 'Alpha', avatar: 'data:' + big }, beta: { name: 'Beta' } },
            worldBooks: { w1: { name: 'One', entries: { a: { content: big } } }, w2: { name: 'Two', entries: {} } },
            conversations: { chat: { id: 'chat', title: 'Chat', mvu: { current: { big } }, messages: [{ role: 'user', content: 'x' }] } } };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-state-sync', confirmedEmpty: true, createInitialSnapshot: () => empty });
        app.enqueue(Object.entries(data).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush();
        const sync = OpenTavernRecords.createRecordStateSync({ plain: ['stateSchemaVersion', 'messageHistoryVersion', 'activeConvId', 'conversationOrder',
            'worldBookOrder', 'charactersMigrated'], maps: ['settings', 'characters', 'worldBooks'],
            nested: [{ section: 'conversations', exclude: ['messages', 'summaries', 'mvu'] }] });
        sync.prime(structuredClone(data));
        const live = structuredClone(data);
        // lastSaved and the normalization marker are maintained by the store.
        const sections = value => { const copy = structuredClone(value); delete copy.lastSaved; delete copy.recordNormalizationVersion; return copy; };
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot;
            const out = await snapshot.read(snapshot.root, { maxBytes: 64 * 1024 * 1024 });
            await lease.release(); return out;
        }
        async function save(expect) {
            const plan = sync.plan(sections(live));
            check(plan.operations.length === expect, 'Operation count ' + plan.operations.length + ' != ' + expect + ' ' + JSON.stringify(plan.operations.map(o => [o.op, o.path])));
            app.enqueue(plan.operations, { expectedRevision: app.status().revision }); await app.flush(); plan.commit();
            const value = sections(await stored());
            equal(value, sections(live), 'Stored sections mismatch');
        }
        const steps = [
            [() => {}, 0],
            [() => { live.settings.userName = 'Writer'; }, 1],
            [() => { live.settings.newKey = { a: 1 }; delete live.settings.lang; }, 2],
            [() => { live.characters.beta.description = 'edited'; }, 1],
            [() => { live.characters.gamma = { name: 'Gamma' }; delete live.characters.alpha; }, 2],
            [() => { live.worldBooks.w2.entries.b = { content: 'new' }; live.worldBookOrder.push('w2'); }, 2],
            [() => { live.activeConvId = null; live.conversationOrder = []; delete live.charactersMigrated; }, 3],
            [() => { live.characters = {}; }, 2],
            [() => { delete live.worldBooks; }, 1],
            [() => { live.worldBooks = { w3: { name: 'Three' } }; }, 1],
            [() => { live.conversations.chat.title = 'Renamed'; live.conversations.chat.authorsNote = { text: 'n' }; }, 2],
            [() => { live.conversations.made = { id: 'made', title: 'New', messages: [{ role: 'assistant', content: 'greeting' }] }; live.conversationOrder.unshift('made'); }, 2],
            [() => { delete live.conversations.chat.authorsNote; }, 1]
        ];
        for (const [edit, expect] of steps) { edit(); await save(expect); }
        // Shells without their excluded fields never erase stored messages; a
        // planner's direct commit is adopted with refresh().
        const shell = structuredClone(live.conversations.chat); delete shell.messages; delete shell.mvu; live.conversations.chat = shell;
        await savePartial(0);
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'messages', 0, 'content'], value: 'planner' }, { op: 'set', path: ['conversations', 'chat', 'updated'], value: 7 }],
            { expectedRevision: app.status().revision }); await app.flush();
        live.conversations.chat.updated = 7; sync.refresh('conversations', 'chat', { ...shell, updated: 7 });
        await savePartial(0);
        live.conversations.made.title = 'Made'; delete live.conversations.made.messages; await savePartial(1);
        const lease = await app.acquireRead(), snap = lease.snapshot, convs = await snap.read(await snap.field(snap.root, 'conversations'), { maxBytes: 64 * 1024 * 1024 }); await lease.release();
        check(convs.chat.messages[0].content === 'planner' && convs.chat.mvu.current.big === big && convs.made.messages.length === 1 && convs.made.title === 'Made', 'Shell sync erased excluded fields');
        delete live.conversations.made; await savePartial(1);
        async function savePartial(expect) {
            const plan = sync.plan(sections(live));
            check(plan.operations.length === expect, 'Partial operation count ' + plan.operations.length + ' != ' + expect + ' ' + JSON.stringify(plan.operations.map(o => [o.op, o.path])));
            app.enqueue(plan.operations, { expectedRevision: app.status().revision }); await app.flush(); plan.commit();
        }
        // A failed save keeps the old baseline, so the next plan repeats it.
        live.settings.userName = 'Retry';
        const failed = sync.plan(sections(live)), stale = app.status().revision;
        app.enqueue([{ op: 'set', path: ['messageHistoryVersion'], value: 3 }], { expectedRevision: stale }); await app.flush(); live.messageHistoryVersion = 3;
        await rejects(async () => app.enqueue(failed.operations, { expectedRevision: stale }), 'RECORD_STALE_VIEW');
        await savePartial(2); // userName retried; messageHistoryVersion 3 was never in the baseline
        const after = await stored(); check(after.settings.userName === 'Retry' && after.messageHistoryVersion === 3, 'Retried save missing');
        await rejects(async () => sync.plan({ characters: [] }), 'TypeError');
        await rejects(async () => OpenTavernRecords.createRecordStateSync({ maps: ['__proto__'] }), 'TypeError');
        check(app.status().activeLeases === 0, 'Sync leaked leases'); await app.close();
        return { steps: steps.length };
    });
    console.log('record state sync:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

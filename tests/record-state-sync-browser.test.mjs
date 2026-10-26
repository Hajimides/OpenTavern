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
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + JSON.stringify(a).slice(0, 2000) + '\n' + JSON.stringify(b).slice(0, 2000));
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; } check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + error?.code); }
        const big = 'A'.repeat(300000);
        const data = { stateSchemaVersion: 2, messageHistoryVersion: 1, lastSaved: 1, activeConvId: 'chat', conversationOrder: ['chat'], worldBookOrder: ['w1'],
            charactersMigrated: true,
            settings: { lang: 'en', userName: 'Reader', sillyTavernPresetLibrary: { version: 1, items: [{ id: 'builtin', preset: { prompts: [{ content: big }] } }] } },
            characters: { alpha: { name: 'Alpha', avatar: 'data:' + big }, beta: { name: 'Beta' } },
            worldBooks: { w1: { name: 'One', entries: { a: { content: big } } }, w2: { name: 'Two', entries: {} } },
            conversations: { chat: { id: 'chat', messages: [{ role: 'user', content: 'x' }] } } };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-state-sync', confirmedEmpty: true, createInitialSnapshot: () => empty });
        app.enqueue(Object.entries(data).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush();
        const sync = OpenTavernRecords.createRecordStateSync({ plain: ['stateSchemaVersion', 'messageHistoryVersion', 'activeConvId', 'conversationOrder',
            'worldBookOrder', 'charactersMigrated'], maps: ['settings', 'characters', 'worldBooks'] });
        sync.prime(structuredClone(data));
        const live = structuredClone(data);
        const sections = value => { const copy = structuredClone(value); delete copy.conversations; delete copy.lastSaved; return copy; };
        async function stored() {
            const lease = await app.acquireRead(), snapshot = lease.snapshot, out = {};
            for (const key of Object.keys(data)) { const handle = await snapshot.field(snapshot.root, key); if (handle) out[key] = await snapshot.read(handle, { maxBytes: 64 * 1024 * 1024 }); }
            await lease.release(); return out;
        }
        async function save(expect) {
            const plan = sync.plan(sections(live));
            check(plan.operations.length === expect, 'Operation count ' + plan.operations.length + ' != ' + expect + ' ' + JSON.stringify(plan.operations.map(o => [o.op, o.path])));
            app.enqueue(plan.operations, { expectedRevision: app.status().revision }); await app.flush(); plan.commit();
            const value = await stored(); delete value.conversations; delete value.lastSaved;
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
            [() => { live.conversations.chat.messages.push({ role: 'assistant', content: 'ignored' }); }, 0]
        ];
        for (const [edit, expect] of steps) { edit(); await save(expect); }
        // A failed save keeps the old baseline, so the next plan repeats it.
        live.settings.userName = 'Retry';
        const failed = sync.plan(sections(live)), stale = app.status().revision;
        app.enqueue([{ op: 'set', path: ['messageHistoryVersion'], value: 3 }], { expectedRevision: stale }); await app.flush(); live.messageHistoryVersion = 3;
        await rejects(async () => app.enqueue(failed.operations, { expectedRevision: stale }), 'RECORD_STALE_VIEW');
        await save(2); // userName retried; messageHistoryVersion 3 was never in the baseline
        await rejects(async () => sync.plan({ characters: [] }), 'TypeError');
        await rejects(async () => OpenTavernRecords.createRecordStateSync({ maps: ['__proto__'] }), 'TypeError');
        check(app.status().activeLeases === 0, 'Sync leaked leases'); await app.close();
        return { steps: steps.length };
    });
    console.log('record state sync:', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

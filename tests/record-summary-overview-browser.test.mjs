import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
import * as phase2 from '../src/prompt-phase2.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(html.slice(start)); assert.ok(end, name);
    return html.slice(start, start + end.index + end[0].length);
}
const legacyScript = ['autoSummarize', 'getSummaryCandidateMessages', 'getSummaryMessageImages', 'getSummaryMessageRevision', 'getValidSummaryCoverage',
    'summaryPreviewExcerpt'].map(extract).join('\n');
const msg = (id, role, content, extra = {}) => ({ id, role, content, ...extra });
const long = n => 'x'.repeat(n);
function history(count, extra = () => ({})) {
    return Array.from({ length: count }, (_, i) => msg('m' + i, i % 2 ? 'assistant' : 'user', 'turn ' + i + ' ' + long(i * 7), extra(i)));
}
function fixture(messages, summaries) {
    return { id: 'chat', title: 'T', updated: 1, messages, ...(summaries ? { summaries } : {}) };
}
const revision = (messages, id) => phase2.summaryMessageRevision(messages.find(m => m.id === id));
const sources = (messages, ids) => ids.map(id => ({ id, revision: revision(messages, id) }));
const scenarios = [];
{
    const m = history(20);
    scenarios.push(['plain', fixture(m), 12]);
    scenarios.push(['threshold-high', fixture(m), 21]);
    scenarios.push(['threshold-low', fixture(m), 3]);
}
{
    const m = history(24);
    scenarios.push(['covered-prefix', fixture(m, [{ id: 's1', text: 'S', summaryVersion: 2, status: 'valid', sourceMessages: sources(m, ['m0', 'm1', 'm2', 'm3']) }]), 12]);
    scenarios.push(['unverified-breaks', fixture(m, [{ id: 'u1', text: 'U', summaryVersion: 2, status: 'unverified', sourceMessages: sources(m, ['m8', 'm9']) }]), 6]);
    scenarios.push(['unverified-stale', fixture(m, [{ id: 'u1', text: 'U', summaryVersion: 2, status: 'unverified', sourceMessages: [{ id: 'm8', revision: 'old' }] }]), 6]);
    scenarios.push(['superseded-and-invalid', fixture(m, [{ id: 'a', text: 'A', summaryVersion: 2, status: 'superseded', sourceMessages: sources(m, ['m0', 'm1']) },
        { id: 'b', text: ' ', summaryVersion: 2, status: 'valid', sourceMessages: sources(m, ['m2', 'm3']) },
        { id: 'c', text: 'C', summaryVersion: 2, status: 'valid', sourceMessages: sources(m, ['m4', 'm6']) },
        { id: 'd', text: 'D', summaryVersion: 2, status: 'valid', sourceMessages: sources(m, ['m10', 'm11']) },
        { id: 'e', text: 'E', summaryVersion: 2, status: 'valid', sourceMessages: sources(m, ['m11', 'm12']) },
        { id: 'legacy', text: 'L', coveredStart: 0, coveredEnd: 3 }]), 6]);
}
{
    const m = history(30, i => i === 9 ? { attachments: [{ type: 'image', dataUrl: 'data:image/png;base64,AA' }] } : {});
    m.splice(5, 0, msg('sys', 'system', 'system note'), msg('sec', 'assistant', 'second', { stage: 'second', parentId: 'm4' }), msg('empty', 'assistant', '   '));
    m.push(msg('arr', 'assistant', [{ type: 'text', text: 'array ' + long(80) }]));
    scenarios.push(['image-boundary', fixture(m), 6]);
    scenarios.push(['image-boundary-large', fixture(m), 14]);
}
scenarios.push(['short', fixture(history(4)), 2]);
scenarios.push(['no-messages', fixture([]), 12]);
function legacy(conv, threshold) {
    let selected = null;
    const runtime = { state: { settings: { summaryEnabled: true, summaryThreshold: threshold } }, OpenTavernPromptPhase2: phase2, console,
        getActiveConv: () => conv, backupAccessCoordinator: { write: fn => fn() }, renderTokenBar() {},
        flattenMultimodalContentToText: content => content.map(part => part.text || '').join('') };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    runtime.performSummarization = subset => { selected = subset.map(item => conv.messages.indexOf(item)); };
    runtime.autoSummarize();
    const candidates = runtime.getSummaryCandidateMessages(conv);
    return { candidates: candidates.map(item => ({ index: conv.messages.indexOf(item), id: item.id, role: item.role })),
        validIds: runtime.getValidSummaryCoverage(conv).summaries.map(item => item.summary.id), autoIndices: selected,
        summaries: conv.summaries || [], excerpts: candidates.slice(0, 20).map(item => runtime.summaryPreviewExcerpt(item)),
        excerptIndices: candidates.slice(0, 20).map(item => conv.messages.indexOf(item)) };
}
const cases = scenarios.map(([name, conv, threshold]) => ({ name, conv, threshold, expected: legacy(structuredClone(conv), threshold) }));
assert.ok(cases.some(c => c.expected.autoIndices) && cases.some(c => !c.expected.autoIndices), 'fixtures cover selected and empty ranges');
const page = '<!doctype html><script>' + bundle + '</script>';
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const equal = (a, b, message) => check(JSON.stringify(a) === JSON.stringify(b), message + '\n' + JSON.stringify(a).slice(0, 3000) + '\n' + JSON.stringify(b).slice(0, 3000));
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-summary-overview', confirmedEmpty: true, createInitialSnapshot: () => empty });
        for (const item of cases) {
            app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: item.conv } }], { expectedRevision: app.status().revision });
            await app.flush();
            const view = await app.acquireConversationView();
            try {
                const overview = await view.readSummaryOverview('chat', { threshold: item.threshold });
                equal(overview.candidates, item.expected.candidates, 'Candidates ' + item.name);
                equal(overview.validIds, item.expected.validIds, 'Valid ids ' + item.name);
                equal(overview.autoIndices, item.expected.autoIndices, 'Auto range ' + item.name);
                equal(overview.summaries, item.expected.summaries, 'Summaries ' + item.name);
                equal(await view.readSummaryExcerpts('chat', item.expected.excerptIndices), item.expected.excerpts, 'Excerpts ' + item.name);
                check((await view.readSummaryOverview('chat')).autoIndices === null, 'No threshold, no range ' + item.name);
            } finally { await view.release(); }
        }
        check(app.status().activeLeases === 0, 'Overview leaked leases'); await app.close();
        return cases.length;
    }, { cases });
    assert.equal(result, cases.length);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
console.log('record summary overview:', JSON.stringify({ cases: cases.length, selected: cases.filter(c => c.expected.autoIndices).length }));

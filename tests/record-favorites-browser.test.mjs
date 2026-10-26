import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) {
    const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(html.slice(start)); assert.ok(end, name);
    return html.slice(start, start + end.index + end[0].length);
}
const legacyScript = ['listConversationFavoriteEntries', 'pruneConversationFavorites', 'ensureConversationFavorites', 'getMessageFavoriteId', 'getFavoritePreviewText'].map(extract).join('\n');
const msg = (id, role, content, extra = {}) => ({ ...(id ? { id } : {}), role, content, ...extra });
const scenarios = [
    ['basic', [msg('g', 'assistant', 'Greeting'), msg('u1', 'user', 'Hello <b>there</b>\n  friend'), msg('a1', 'assistant', 'Reply', { speaker: 'Ada' })], ['a1', 'u1']],
    ['system-rows', [msg('s', 'system', 'note'), msg('u1', 'user', 'one'), msg('s2', 'system', 'x'), msg('a1', 'assistant', 'two')], ['a1', 's2']],
    ['long-and-empty', [msg('u1', 'user', 'w'.repeat(200)), msg('a1', 'assistant', '<div></div>  '), msg('a2', 'assistant', '')], ['u1', 'a1', 'a2']],
    ['duplicates-and-stale', [msg('u1', 'user', 'one'), msg('a1', 'assistant', 'two')], ['a1', 'a1', '', 'gone', 'u1']],
    ['array-content', [msg('u1', 'user', [{ type: 'text', text: 'pic' }, { type: 'image_url', image_url: { url: 'data:x' } }])], ['u1']],
    ['no-favorites', [msg('u1', 'user', 'one')], []],
    ['speaker-group', [msg('u1', 'user', 'hi'), msg('a1', 'assistant', 'from Bo', { speaker: 'Bo' }), msg('a2', 'assistant', 'from Cy', { speaker: 'Cy' })], ['a2', 'a1']]
];
function legacy(conv) {
    const runtime = { console, ensureMessageIdentity: m => m, t: key => key === 'favorite_empty_preview' ? '' : key, getMessageSenderName: m => (m.role === 'user' ? 'You' : m.speaker || 'Assistant') };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    return JSON.parse(JSON.stringify(runtime.listConversationFavoriteEntries(conv)));
}
const cases = scenarios.map(([name, messages, favoriteMessageIds]) => {
    const conv = { id: 'chat', messages, favoriteMessageIds };
    return { name, conv, expected: legacy(structuredClone(conv)) };
});
assert.ok(cases.some(c => c.expected.length > 1));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-favorites', confirmedEmpty: true, createInitialSnapshot: () => empty });
        for (const item of cases) {
            app.enqueue([{ op: 'set', path: ['conversations'], value: { chat: item.conv } }], { expectedRevision: app.status().revision });
            await app.flush();
            const view = await app.acquireConversationView();
            try {
                const rows = await view.readFavoriteEntries('chat');
                // The host maps role/speaker through getMessageSenderName.
                const mapped = rows.map(row => ({ id: row.id, actualIdx: row.index, bubbleNo: row.bubbleNo, role: row.role,
                    sender: row.role === 'user' ? 'You' : row.speaker || 'Assistant', preview: row.preview }));
                check(JSON.stringify(mapped) === JSON.stringify(item.expected), 'Favorite entries ' + item.name + '\n' + JSON.stringify(mapped) + '\n' + JSON.stringify(item.expected));
                let budget = null;
                try { await view.readFavoriteEntries('chat', { maxPreviewBytes: 1 }); } catch (error) { budget = error.code; }
                check(!item.expected.length || budget === 'RECORD_READ_BUDGET', 'Preview budget ' + item.name);
            } finally { await view.release(); }
        }
        check(app.status().activeLeases === 0, 'Favorites leaked leases'); await app.close();
        return cases.length;
    }, { cases });
    assert.equal(result, cases.length);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
console.log('record favorites:', JSON.stringify({ cases: cases.length }));

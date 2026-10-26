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
const legacyScript = ['collectMessageSearchResults', 'searchConversationBubbles', 'getMessageSearchText', 'buildMessageSearchPreview', 'normalizeMessageSearchQuery',
    'isMessageHiddenForContinue'].map(extract).join('\n');
const msg = (id, role, content, extra = {}) => ({ ...(id ? { id } : {}), role, content, ...extra });
const long = 'Lorem ipsum dolor sit amet '.repeat(12);
const conversations = {
    a: { id: 'a', title: 'Alpha', character: { name: 'Ada' }, messages: [msg('g', 'assistant', 'Greeting dragon'), msg('s', 'system', 'dragon note'),
        msg('u1', 'user', 'I saw a <b>Dragon</b>\n today'), msg('a1', 'assistant', long + 'DRAGON fire ' + long, { speaker: 'Ada' }), msg(null, 'user', 'nameless dragon', { messageId: 'legacy-id' })] },
    b: { id: 'b', title: 'Beta', character: null, _continueHideMsgId: 'b2', messages: [msg('b1', 'user', 'dragons everywhere'), msg('b2', 'assistant', 'hidden dragon'),
        msg('b3', 'assistant', [{ type: 'text', text: 'array dragon' }]), msg('b4', 'assistant', '<p></p>')] },
    c: { id: 'c', title: 'Gamma', messages: [msg('c1', 'user', 'nothing here')] }
};
const scenarios = [
    ['all', { query: 'dragon', scope: 'all', order: ['b', 'a', 'c'] }],
    ['all-keys', { query: 'dragon', scope: 'all', order: [] }],
    ['current', { query: '  Dragon  ', scope: 'current', current: 'a' }],
    ['max-results', { query: 'dragon', scope: 'all', order: ['a', 'b'], maxResults: 3 }],
    ['missing-order-key', { query: 'dragon', scope: 'all', order: ['zzz', 'b'] }],
    ['no-match', { query: 'unicorn', scope: 'all', order: ['a', 'b', 'c'] }],
    ['empty', { query: '   ', scope: 'all', order: ['a'] }],
    ['multiword', { query: 'saw a dragon', scope: 'all', order: ['a'] }]
];
function legacy(options) {
    const runtime = { console, getMessageSenderName: (m, conv) => m.role === 'user' ? 'You' : m.speaker || (conv.character && conv.character.name) || 'Assistant' };
    vm.createContext(runtime); vm.runInContext(legacyScript, runtime);
    const data = structuredClone(conversations);
    return JSON.parse(JSON.stringify(runtime.collectMessageSearchResults(options.query, { scope: options.scope, conversation: data[options.current],
        conversations: data, conversationOrder: options.order, maxResults: options.maxResults })));
}
const cases = scenarios.map(([name, options]) => ({ name, options, expected: legacy(options) }));
assert.ok(cases.some(c => c.expected.length > 3) && cases.some(c => !c.expected.length));
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const tab = await browser.newPage(); await tab.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await tab.evaluate(async ({ cases, conversations }) => {
        const check = (ok, message) => { if (!ok) throw Error(message); };
        const empty = { conversations: {}, conversationOrder: [], characters: {}, settings: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-search', confirmedEmpty: true, createInitialSnapshot: () => empty });
        app.enqueue([{ op: 'set', path: ['conversations'], value: conversations }, { op: 'set', path: ['conversationOrder'], value: Object.keys(conversations) }], { expectedRevision: app.status().revision });
        await app.flush();
        const view = await app.acquireConversationView();
        try {
            for (const item of cases) {
                const o = item.options;
                // The page passes the same conversations in the same order.
                let keys = o.scope === 'current' ? [o.current] : (o.order.length ? o.order : Object.keys(conversations));
                keys = keys.filter(key => conversations[key]);
                const hidden = {}; keys.forEach(key => { if (conversations[key]._continueHideMsgId) hidden[key] = conversations[key]._continueHideMsgId; });
                const rows = await view.searchMessages({ keys, query: o.query, hidden, ...(o.maxResults ? { maxResults: o.maxResults } : {}) });
                const mapped = rows.map(row => { const conv = conversations[row.convKey];
                    return { convId: conv.id, convTitle: conv.title || '', charName: (conv.character && conv.character.name) || '', actualIdx: row.index, bubbleNo: row.bubbleNo,
                        role: row.role, sender: row.role === 'user' ? 'You' : row.speaker || (conv.character && conv.character.name) || 'Assistant', messageId: row.messageId,
                        preview: row.preview, matchIndex: row.matchIndex }; });
                check(JSON.stringify(mapped) === JSON.stringify(item.expected), 'Search ' + item.name + '\n' + JSON.stringify(mapped).slice(0, 3000) + '\n' + JSON.stringify(item.expected).slice(0, 3000));
            }
            let budget = null;
            try { await view.searchMessages({ keys: ['a'], query: 'dragon', maxTextBytes: 8 }); } catch (error) { budget = error.code; }
            check(budget === 'RECORD_READ_BUDGET', 'Search text budget');
            let invalid = null;
            try { await view.searchMessages({ keys: ['__proto__'], query: 'x' }); } catch (error) { invalid = error.name; }
            check(invalid === 'TypeError', 'Unsafe key accepted');
        } finally { await view.release(); }
        check(app.status().activeLeases === 0, 'Search leaked leases'); await app.close();
        return cases.length;
    }, { cases, conversations });
    assert.equal(result, cases.length);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
console.log('record search:', JSON.stringify({ cases: cases.length, results: cases.map(c => c.expected.length) }));

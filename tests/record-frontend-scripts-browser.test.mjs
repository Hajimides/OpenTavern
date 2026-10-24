import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) { const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0); return html.slice(start, html.indexOf('\nfunction ', start + 10)); }
const legacy = ['isPlainObject', 'tavernHelperScriptDedupeKey', 'getCharacterTavernHelperScriptRecords',
    'tavernHelperScriptHasRemoteImport', 'isHostProtocolTavernHelperScript', 'frontendScriptByteLength', 'selectFrontendPinnedCardScripts'].map(extract).join('\n');
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '\n' + legacy + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name)); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-frontend-scripts', confirmedEmpty: true, createInitialSnapshot: () => empty });
        function card(scripts, raw = []) { return { name: 'Card', extensions: { tavern_helper: { scripts } }, rawCard: { data: { extensions: { TavernHelper: { scripts: raw } } } } }; }
        function input(character) { return { ...empty, conversations: { chat: { id: 'chat', character, messages: [{ id: 'm0', role: 'assistant', content: 'hello' }] } }, conversationOrder: ['chat'] }; }
        async function install(value) { app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); }
        async function open() { const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat', maxBodyBytes: 64 })).items[0]; return { view, context: await view.displayContext(row) }; }
        const cases = [
            card([{ content: 'a' }, { content: 'b' }], [{ content: 'a' }, { content: 'c' }]),
            card([{ id: 'same', enabled: false, content: 'skip' }, { id: 'same', content: 'skip2' }, { content: 'visible' }]),
            card([[], null, false, {}, { type: 'folder', content: 'ignored' }, { content: 'ok' }]),
            card([{ content: 'a', enabled: false }, { content: 'b', type: false }, { id: 0, content: 42 }, { id: false, content: { x: 1 } }]),
            card([{ content: "import 'https://x/MagVarUpdate'" }, { content: 'registerMvuSchema(); mvu_zod' }, { content: 'HTML_B64 CHARACTER_MESSAGE_RENDERED' }, { content: 'ok' }]),
            card([{ content: ' '.repeat(9000) + 'ok' + '\u2000'.repeat(9000) }, { content: '\uFEFF\n\t' }]),
            card([{ content: '😀\ud800X\udc00中文'.repeat(40) }, { content: 'small' }]),
            card([{ content: 'a'.repeat(80) }, { content: 'b'.repeat(80) }, { content: 'c'.repeat(80) }, { content: 'd' }]),
            card([{ content: 'a' }, { content: 'b'.repeat(500) }, { content: 'c' }]),
            card([{ name: 'duplicate', content: 'p'.repeat(80) + 'middleA' + 's'.repeat(80), enabled: false },
                { name: 'duplicate', content: 'p'.repeat(80) + 'middleB' + 's'.repeat(80) }, { content: 'after' }]),
            null
        ];
        const budgets = [{ perScriptLimit: 100, totalLimit: 150, countLimit: 2 }, { perScriptLimit: 3000, totalLimit: 4000, countLimit: 1 }];
        let comparisons = 0;
        for (const character of cases) for (const options of budgets) {
            window.FRONTEND_L2_MAX_MODULE_BYTES = options.perScriptLimit; window.FRONTEND_L2_MAX_CARD_SCRIPT_BYTES = options.totalLimit; window.FRONTEND_L2_MAX_CARD_SCRIPTS = options.countLimit;
            const expected = selectFrontendPinnedCardScripts(character);
            await install(input(character)); const { view, context } = await open();
            const actual = await view.readFrontendScripts(context, options);
            check(JSON.stringify({ selected: actual.selected, skipped: actual.skipped, totalBytes: actual.totalBytes }) === JSON.stringify(expected), 'Selection mismatch ' + comparisons + ': ' + JSON.stringify({ actual, expected }));
            await view.release(); comparisons++;
        }
        const giant = 'start😀' + 'x'.repeat(1100000) + '\ud800end', unrelated = 'NEVER_READ'.repeat(150000);
        const largeCard = card([{ id: 'big', content: giant }, { id: 'padded', content: ' '.repeat(1100000) + 'ok😀' + '\n'.repeat(1100000) },
            { id: 'host', content: 'registerMvuSchema' + 'x'.repeat(1100000) + 'variable_zod' },
            { id: 'widget', content: 'HTML_B64' + 'x'.repeat(1100000) + 'CHARACTER_MESSAGE_RENDERED' },
            { id: 'disabled', enabled: false, type: unrelated, content: unrelated }, { id: 'disabled', type: unrelated, content: unrelated }, { id: 'folder', type: 'folder', content: unrelated }, { id: 'small', content: 'small()' }]);
        largeCard.description = unrelated; const big = input(largeCard); big.conversations.chat.messages[0].content = unrelated;
        await install(big);
        const raw = await request(indexedDB.open('record-frontend-scripts'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const unrelatedSize = new TextEncoder().encode(JSON.stringify(unrelated)).byteLength;
        const otherIds = new Set(keys.filter((_, i) => payloads[i].bytes === unrelatedSize));
        const largeIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536 && !otherIds.has(keys[i])));
        const get = IDBObjectStore.prototype.get, parse = JSON.parse;
        let largeReads = 0, unrelatedReads = 0, cancelDuringRead, denyLarge = true;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && otherIds.has(key[0])) { unrelatedReads++; throw Error('Unrequested frontend payload'); }
            if (this.name === 'chunks' && largeIds.has(key[0])) { largeReads++; if (denyLarge) throw Error('Read before scan budget check'); cancelDuringRead?.abort(); }
            return get.call(this, key);
        };
        JSON.parse = function(value, ...args) { if (typeof value === 'string' && value.length > 65536) throw Error('Whole large script decoded'); return parse.call(this, value, ...args); };
        let streamedReads;
        try {
            const { view, context } = await open(), limits = { perScriptLimit: 100, totalLimit: 200, countLimit: 10 };
            await rejects(() => view.readFrontendScripts(context, { ...limits, maxSourceScanBytes: 100 }), 'RECORD_READ_BUDGET');
            check(largeReads === 0, 'Scan budget read large payload'); denyLarge = false;
            const pending = view.readFrontendScripts(context, limits); await rejects(() => view.release(), 'RECORD_BUSY');
            const result = await pending; streamedReads = largeReads;
            check(JSON.stringify(result.selected.map(s => s.id)) === '["padded","small"]', 'Large scan lost selected scripts');
            check(result.selected[0].source === 'ok😀' && result.selected[0].bytes === 6, 'Trimmed UTF-8 source changed');
            check(result.skipped.length === 1 && result.skipped[0].id === 'big' && result.skipped[0].bytes === new TextEncoder().encode(giant).byteLength, 'Oversized script diagnostics changed');
            check(result.bytesRead < 4096 && largeReads > 0, 'Large source was materialized or not scanned');
            await rejects(() => view.readFrontendScripts(context, { ...limits, maxBytes: 1 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readFrontendScripts(context, { ...limits, maxScripts: 1 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readFrontendScripts(context, { countLimit: 0 }), 'RangeError');
            const cancel = new AbortController(); cancel.abort(); await rejects(() => view.readFrontendScripts(context, { signal: cancel.signal }), 'AbortError');
            cancelDuringRead = new AbortController(); await rejects(() => view.readFrontendScripts(context, { ...limits, signal: cancelDuringRead.signal }), 'AbortError'); cancelDuringRead = null;
            app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'character', 'extensions', 'tavern_helper', 'scripts'], value: [{ content: 'new()' }] }], { expectedRevision: app.status().revision }); await app.flush();
            const fresh = await open(); await rejects(() => fresh.view.readFrontendScripts(context), 'RECORD_FOREIGN_HANDLE');
            check((await fresh.view.readFrontendScripts(fresh.context)).selected[0].source === 'new()', 'Fresh view stale');
            check((await view.readFrontendScripts(context, limits)).selected[0].id === 'padded', 'Old view drifted');
            await fresh.view.release(); await view.release(); await rejects(() => view.readFrontendScripts(context), 'RECORD_CLOSED');
        } finally { IDBObjectStore.prototype.get = get; JSON.parse = parse; raw.close(); }
        check(app.status().activeLeases === 0 && unrelatedReads === 0, 'Leaked view or unrelated read'); await app.close();
        return { comparisons, streamedReads, unrelatedReads };
    });
    console.log('Record frontend scripts: legacy selection, streamed UTF-8/trim/classification, skip diagnostics and pinned view guards passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

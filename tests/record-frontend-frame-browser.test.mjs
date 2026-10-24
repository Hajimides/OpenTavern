import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) { let start = html.indexOf('async function ' + name + '('); if (start < 0) start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name); const end = /\n(?:async )?function /.exec(html.slice(start + 10)); return html.slice(start, start + 10 + end.index); }
const functions = ['isPlainObject', 'escapeHtml', 'hashFrontendText', 'tavernHelperScriptDedupeKey', 'getCharacterTavernHelperScriptRecords',
    'tavernHelperScriptHasRemoteImport', 'isHostProtocolTavernHelperScript', 'frontendScriptByteLength', 'selectFrontendPinnedCardScripts',
    'getCharacterRegexScripts', 'getRegexScriptReplacement', 'extractRegexRemoteHtmlLoadUrl', 'collectRegexRemoteHtmlUrlsFromText',
    'collectCharacterRegexRemoteHtmlUrls', 'rewriteRegexRemoteHtmlReplacement', 'getMessageDomId', 'normalizeFrontendPinnedUrl',
    'extractFrontendNetworkDomains', 'collectFrontendL3TargetOrigins', 'isFrontendL3PlatformAllowed', 'isFrontendLoopbackHost',
    'getConfiguredFrontendL3RuntimeUrl', 'frontendTrustKey', 'createFrontendFrameToken', 'displayResourceLimit',
    'stringifyFrontendScriptsWithBudget', 'createExplicitRegexRemoteHtmlRewriter', 'prepareRecordFrontendFrameFactory',
    'buildFrontendFrameEntry', 'getFrontendRpcContext', 'renderFrontendFramePlaceholder', 'renderPreparedFrontendFramePlaceholder'].map(extract).join('\n');
const legacy = fs.readFileSync(new URL('./fixtures/legacy-frontend-frame-placeholder.js', import.meta.url), 'utf8');
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><script>' + bundle + '\n' + functions + '\n' + legacy + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name)); }
        window.FRONTEND_L2_ABI_VERSION = 'opentavern-l2-pinned-thirdparty@2';
        window.frontendFrameSources = Object.create(null); window.frontendRegexRemoteHtmlCache = Object.create(null);
        const empty = { conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null };
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-frame', confirmedEmpty: true, createInitialSnapshot: () => empty });
        const url = 'https://example.invalid/widget.html', extraUrl = 'https://example.invalid/extra.html';
        const load = value => "$('body').load('" + value + "')";
        const cache = window.frontendRegexRemoteHtmlCache; cache[url] = '<div>cached</div><script src="https://cdn.example.invalid/app.js"></script>';
        const baseCard = { name: 'Card', regexScriptsEnabled: false, extensions: { tavern_helper: { scripts: [
            { content: 'fetch("https://api.example.invalid/send")' }, { enabled: false, content: 'ignored' }, { id: 'script-3', name: '😀', content: 'small()' }
        ] }, regex_scripts: [ { replaceString: load(url), promptOnly: true, placement: [1] }, { replacement: load(extraUrl), minDepth: 100 },
            { replaceString: '', replacement: load('https://ignored.invalid') }, { replace: load(url) }, { replaceString: load('https://disabled.invalid'), disabled: true }] } };
        async function install(input) { app.enqueue(Object.entries(input).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); }
        function input(character, message = { id: 'm:1', role: 'assistant', content: 'hello' }) {
            return { ...empty, conversations: { chat: { id: 'conv-original', character, messages: [message] } }, conversationOrder: ['chat'] };
        }
        const cases = [input(baseCard), input(null), input(baseCard, { messageId: 'legacy:id', role: 'assistant' }),
            input(baseCard, { id: 0, messageId: 'zero-fallback', role: 'assistant' }), input(baseCard, { role: 'assistant' })];
        const group = input(baseCard); const other = { name: 'Other', extensions: { tavern_helper: { scripts: [{ content: 'other()' }] }, regex_scripts: [{ replace: load(extraUrl) }] } };
        group.conversations.chat.group = { members: [{ order: 0, character: baseCard }, { order: 1, character: other }] };
        group.conversations.chat.messages[0].speaker = 'Other'; cases.push(group);
        const source = '<script>' + load(url) + '; jQuery("body").load("https://source.example.invalid/s.html");</script>';
        let comparisons = 0;
        function comparable(entry) {
            const { token, recordIdentity, ...rest } = entry;
            function ordered(value) {
                if (value instanceof URL) return value.href;
                if (Array.isArray(value)) return value.map(ordered);
                if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
                return value;
            }
            return JSON.stringify(ordered(rest));
        }
        for (const value of cases) for (const runtime of ['', 'https://runtime.example.invalid/index.html#ignored', 'http://bad.example.invalid/']) {
            window.__OT_L3_RUNTIME_URL__ = runtime;
            await install(value); const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat' })).items[0];
            row.metadata.data.id = 'tampered';
            const factory = await prepareRecordFrontendFrameFactory(view, row, { rewriteReplacement: createExplicitRegexRemoteHtmlRewriter(cache) });
            const conv = value.conversations.chat, msg = conv.messages[0], character = conv.group ? other : conv.character;
            for (const autorun of [false, true]) {
                const context = { conv, msg, character, actualIdx: 0 };
                const oldHtml = legacyRenderFrontendFramePlaceholder(source, context, { autorun });
                const oldToken = oldHtml.match(/data-ot-frontend-token="([^"]+)"/)[1], old = frontendFrameSources[oldToken];
                const currentHtml = renderFrontendFramePlaceholder(source, context, { autorun });
                const currentToken = currentHtml.match(/data-ot-frontend-token="([^"]+)"/)[1], current = frontendFrameSources[currentToken];
                check(comparable(current) === comparable(old), 'Legacy entry refactor changed');
                check(currentHtml.replaceAll(currentToken, 'TOKEN') === oldHtml.replaceAll(oldToken, 'TOKEN'), 'Legacy placeholder changed');
                const entry = factory.createEntry(source, { autorun }), rendered = renderPreparedFrontendFramePlaceholder(entry);
                check(comparable(entry) === comparable(old), 'Record entry changed: ' + JSON.stringify({ entry, old }));
                check(rendered.replaceAll(entry.token, 'TOKEN') === oldHtml.replaceAll(oldToken, 'TOKEN'), 'Record placeholder changed');
                check(!frontendFrameSources[entry.token], 'Unready record runtime registered through old registry');
                delete frontendFrameSources[oldToken]; delete frontendFrameSources[currentToken]; comparisons++;
            }
            await view.release();
            check(factory.createEntry(source).messageId === getMessageDomId(msg, 0), 'Released factory lost stable identity');
        }
        window.__OT_L3_RUNTIME_URL__ = '';
        await install(input(baseCard)); const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat' })).items[0], display = await view.displayContext(row);
        const urls = await view.readFrontendUrls(display, { extractUrl: extractRegexRemoteHtmlLoadUrl });
        check(JSON.stringify(urls.urls) === JSON.stringify([url, extraUrl]), 'Remote URLs incorrectly followed regex applicability');
        const options = { rewriteReplacement: createExplicitRegexRemoteHtmlRewriter(cache) };
        const factory = await prepareRecordFrontendFrameFactory(view, row, options);
        const before = factory.createEntry(source);
        for (const key of ['state', 'selectFrontendPinnedCardScripts', 'collectCharacterRegexRemoteHtmlUrls', 'getMessageDomId', 'rewriteRegexRemoteHtmlReplacement']) {
            window[key] = key === 'state' ? new Proxy({}, { get() { throw Error('Implicit state'); } }) : () => { throw Error('Implicit frame read: ' + key); };
        }
        cache[url] = 'changed'; options.rewriteReplacement = () => 'changed';
        const after = factory.createEntry(source); check(comparable(before) === comparable(after), 'Factory retained mutable resource options');
        await rejects(() => getFrontendRpcContext(after), 'RECORD_RUNTIME_REQUIRED');
        await rejects(() => prepareRecordFrontendFrameFactory(view, row, {}), 'TypeError');
        await rejects(() => prepareRecordFrontendFrameFactory(view, row, { ...options, maxManifestCodeUnits: 2 }), 'RECORD_READ_BUDGET');
        const bounded = await prepareRecordFrontendFrameFactory(view, row, { rewriteReplacement: text => text, maxSourceCodeUnits: 10 });
        await rejects(() => bounded.createEntry('x'.repeat(11)), 'RECORD_READ_BUDGET');
        const asyncRewrite = await prepareRecordFrontendFrameFactory(view, row, { rewriteReplacement: () => Promise.resolve('later') });
        await rejects(() => asyncRewrite.createEntry('x'), 'TypeError');
        const expanded = await prepareRecordFrontendFrameFactory(view, row, { rewriteReplacement: () => 'x'.repeat(11), maxSourceCodeUnits: 10 });
        await rejects(() => expanded.createEntry('x'), 'RECORD_READ_BUDGET');
        await rejects(() => view.readFrontendUrls(display, { extractUrl: () => Promise.resolve('later') }), 'TypeError');
        await rejects(() => view.readFrontendUrls(display, { extractUrl: extractRegexRemoteHtmlLoadUrl, maxBytes: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => view.readFrontendUrls(display, { extractUrl: extractRegexRemoteHtmlLoadUrl, maxScripts: 1 }), 'RECORD_READ_BUDGET');
        await rejects(() => view.readFrontendIdentity(row, { maxBytes: 1 }), 'RECORD_READ_BUDGET');
        const cancel = new AbortController(); cancel.abort(); await rejects(() => prepareRecordFrontendFrameFactory(view, row, { ...options, signal: cancel.signal }), 'AbortError');
        const midway = new AbortController(); await rejects(() => view.readFrontendUrls(display, { signal: midway.signal, extractUrl: text => { midway.abort(); return extractRegexRemoteHtmlLoadUrl(text); } }), 'AbortError');
        const pending = view.readFrontendIdentity(row); await rejects(() => view.release(), 'RECORD_BUSY'); await pending;
        app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'id'], value: 'changed-conv' },
            { op: 'set', path: ['conversations', 'chat', 'messages', 0, 'id'], value: 'changed-msg' }], { expectedRevision: app.status().revision }); await app.flush();
        const fresh = await app.acquireConversationView(), newRow = (await fresh.messagePage({ conversationKey: 'chat' })).items[0];
        check((await view.readFrontendIdentity(row)).conversationId === 'conv-original', 'Old identity drifted');
        check((await fresh.readFrontendIdentity(newRow)).messageDomId === 'changed-msg', 'Fresh identity stale');
        await rejects(() => fresh.readFrontendIdentity(row), 'RECORD_FOREIGN_HANDLE');
        await rejects(() => fresh.readFrontendUrls(display, { extractUrl: extractRegexRemoteHtmlLoadUrl }), 'RECORD_FOREIGN_HANDLE');
        await fresh.release(); await view.release(); await rejects(() => view.readFrontendIdentity(row), 'RECORD_CLOSED');
        const giant = 'unrequested'.repeat(60000), largeInput = input({ ...baseCard, description: giant,
            extensions: { regex_scripts: [
                { disabled: true, replaceString: giant }, { enabled: false, replaceString: giant },
                { replaceString: load(url), replacement: giant, findRegex: giant, unknown: giant },
                { replaceString: null, replacement: load(extraUrl), replace: giant }
            ] } });
        largeInput.conversations.chat.messages[0].content = giant;
        await install(largeInput);
        const get = IDBObjectStore.prototype.get, parse = JSON.parse;
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const raw = await request(indexedDB.open('record-frame'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const bigIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536)); let largeReads = 0;
        IDBObjectStore.prototype.get = function(key) { if (this.name === 'chunks' && bigIds.has(key[0])) { largeReads++; throw Error('Unrequested frame payload'); } return get.call(this, key); };
        try {
            const largeView = await app.acquireConversationView(), largeRow = (await largeView.messagePage({ conversationKey: 'chat', maxBodyBytes: 32 })).items[0];
            const largeContext = await largeView.displayContext(largeRow);
            check(JSON.stringify((await largeView.readFrontendUrls(largeContext, { extractUrl: extractRegexRemoteHtmlLoadUrl })).urls) === JSON.stringify([url, extraUrl]), 'Alias precedence or disabled filtering changed');
            await largeView.readFrontendIdentity(largeRow); await largeView.release();
        } finally { IDBObjectStore.prototype.get = get; raw.close(); }
        check(largeReads === 0, 'Frame metadata read large unrelated fields');
        check(app.status().activeLeases === 0, 'Factory leaked view'); await app.close();
        const strings = ['quote"\\\n\ud800', 'a'.repeat(4095) + '😀' + '\u0000'.repeat(100), ''];
        for (const text of strings) {
            const scripts = [{ id: text, name: text, source: text }], native = JSON.stringify(scripts);
            check(stringifyFrontendScriptsWithBudget(scripts, native.length) === native, 'Manifest JSON changed Unicode/escapes');
            await rejects(() => stringifyFrontendScriptsWithBudget(scripts, native.length - 1), 'RECORD_READ_BUDGET');
        }
        return { comparisons, pinnedIdentity: true, unregistered: true, largeReads };
    });
    console.log('Record frontend frame: frozen legacy entry/HTML parity, actual resources, identities, manifest budgets and pinned views passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

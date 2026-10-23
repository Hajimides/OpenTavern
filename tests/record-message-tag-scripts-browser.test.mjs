import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
import { displayMacroFunctions } from './helpers/display-macro-functions.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
function extract(name) { const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name); return html.slice(start, html.indexOf('\nfunction ', start + 1)); }
const functions = ['tavernHelperScriptDedupeKey', 'getCharacterTavernHelperScriptRecords', 'collectCharacterMessageTagWidgets',
    'collectMessageTagWidgetsFromScripts', 'decodeBase64Utf8', 'displayResourceLimit', 'createExplicitRegexRemoteHtmlRewriter',
    'extractRegexRemoteHtmlLoadUrl', 'applyMessageTagWidgetHtmlWithBudget', 'createExplicitMessageTagWidgetRenderer'].map(extract).join('\n');
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><script>' + bundle + '\n' + displayMacroFunctions({ regex: true }) + '\n' + functions + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(work, code) { let error; try { await work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name)); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const script = (name, extra = {}) => ({ name, content: 'const HTML_B64 = "' + btoa('<h1>' + name + '</h1>') + '"; /<tile>(.*?)<\\/tile>/', ...extra });
        const card = () => ({ name: 'Card', extensions: { tavern_helper: { scripts: [script('local', { id: 'local' })] } },
            rawCard: { data: { extensions: { TavernHelper: { scripts: [script('raw', { id: 'raw' })] } } } } });
        const input = character => ({ conversations: { chat: { id: 'chat', character,
            messages: [{ id: 'm0', role: 'assistant', content: 'hello' }] } }, conversationOrder: ['chat'],
            characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: 'chat' });
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'record-tag-scripts', confirmedEmpty: true,
            createInitialSnapshot: () => ({ conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], settings: {}, activeConvId: null }) });
        async function install(value) { app.enqueue(Object.entries(value).map(([key, value]) => ({ op: 'set', path: [key], value })), { expectedRevision: app.status().revision }); await app.flush(); }
        async function open() { const view = await app.acquireConversationView(), row = (await view.messagePage({ conversationKey: 'chat', maxBodyBytes: 64 })).items[0];
            return { view, context: await view.displayContext(row) }; }
        const cases = [];
        function add(name, change) { const value = card(); change?.(value); cases.push({ name, value }); }
        add('both-bags');
        add('raw-root', c => { c.rawCard = c.rawCard.data; });
        add('raw-data-wins', c => { c.rawCard.extensions = { tavern_helper: { scripts: [script('ignored')] } }; });
        add('array-data-falls-back', c => { c.rawCard = { data: [], extensions: c.rawCard.data.extensions }; });
        add('lower-helper-wins-even-empty', c => { c.rawCard.data.extensions.tavern_helper = {}; });
        add('nonobject-lower-helper', c => { c.rawCard.data.extensions.tavern_helper = []; });
        add('disabled-id-dedupes', c => { c.extensions.tavern_helper.scripts = [script('disabled', { id: 'same', enabled: false }), script('hidden', { id: 'same' }), script('visible')]; });
        add('zero-id-and-coercion', c => { c.extensions.tavern_helper.scripts = [script('zero', { id: 0 }), script('string-zero', { id: '0' }), script('false', { id: false }), script('string-false', { id: 'false' })]; });
        add('body-signature', c => { const s = script('duplicate'); c.extensions.tavern_helper.scripts = [{ ...s, enabled: false }, { ...s, enabled: true }, script('visible')]; });
        add('middle-difference-still-dedupes', c => { const content = 'a'.repeat(80) + 'middleA' + 'z'.repeat(80); c.extensions.tavern_helper.scripts = [{ name: 'same', content, enabled: false }, { name: 'same', content: content.replace('middleA', 'middleB') }]; });
        add('nonstring-fields', c => { c.extensions.tavern_helper.scripts = [null, false, 'skip', [], {}, { content: 42 }, { content: false }, { content: ['x','y'] }, { name: 0, content: { x: true } }, script('kept', { enabled: 0 })]; });
        add('no-script-array', c => { c.extensions.tavern_helper.scripts = {}; delete c.rawCard; });
        add('array-extensions', c => { c.extensions = []; delete c.rawCard; });
        cases.push({ name: 'no-character', value: null });
        for (const item of cases) {
            await install(input(item.value));
            const { view, context } = await open(), read = await view.readMessageTagScripts(context);
            const expected = getCharacterTavernHelperScriptRecords(item.value).filter(s => s.enabled !== false).map(s => {
                const result = {}; for (const key of ['id', 'name', 'enabled', 'content']) if (Object.hasOwn(s, key)) result[key] = s[key]; return result;
            });
            check(JSON.stringify(read.scripts) === JSON.stringify(expected), item.name + ': script projection differed');
            check(JSON.stringify(collectMessageTagWidgetsFromScripts(read.scripts)) === JSON.stringify(collectCharacterMessageTagWidgets(item.value)), item.name + ': actual widget parser differed');
            await view.release();
        }
        // Real adapters, record scripts, macro preparation and the actual formatter.
        const widgetCard = card(), widgetHtml = '<script>var PLAYER_NAMES = null;</script>';
        widgetCard.extensions.tavern_helper.scripts = [script('names', { content: 'const HTML_B64 = "' + btoa(widgetHtml) + '"; /<tile>(.*?)<\\/tile>/' })];
        delete widgetCard.rawCard;
        const resourceInput = input(widgetCard), remoteUrl = 'https://example.invalid/widget.html';
        resourceInput.settings = { regexScriptsEnabled: true, regexScripts: [
            { findRegex: '<tile>.*?</tile>', replaceString: '', placement: [2] },
            { findRegex: 'REMOTE', replaceString: "$('body').load('" + remoteUrl + "')", placement: [2] }
        ] };
        await install(resourceInput);
        const resources = await open(), resourceRow = (await resources.view.messagePage({ conversationKey: 'chat' })).items[0];
        const loadedWidgets = collectMessageTagWidgetsFromScripts((await resources.view.readMessageTagScripts(resources.context)).scripts);
        const remoteCache = { [remoteUrl]: '<div>{{char}}</div>' };
        const renderEmptyMatch = createExplicitMessageTagWidgetRenderer(loadedWidgets), rewriteReplacement = createExplicitRegexRemoteHtmlRewriter(remoteCache);
        window.frontendRegexRemoteHtmlCache = new Proxy({}, { get() { throw Error('Implicit remote cache access'); } });
        for (const name of ['state', 'getMessageTagWidgetHtml', 'rewriteRegexRemoteHtmlReplacement']) {
            Object.defineProperty(window, name, { configurable: true, get() { throw Error('Implicit resource access: ' + name); } });
        }
        const prepared = await prepareRecordMessageRegexContext(resources.view, resourceRow, { renderEmptyMatch, rewriteReplacement });
        remoteCache[remoteUrl] = 'changed'; loadedWidgets[0].html = 'changed';
        const text = '<tile>A，B</tile> REMOTE', expectedText = '```html\n<script>var PLAYER_NAMES = ["A","B"];</script>\n``` ```html\n<div>Card</div>\n```';
        check(formatMessage(text, prepared) === expectedText, 'Actual resource/regex/macro chain changed output');
        await resources.view.release();
        check(formatMessage(text, prepared) === expectedText, 'Prepared resources depended on released view');
        // The display context chooses the message speaker, not the current card.
        const group = input(card()), chosen = card(); chosen.extensions.tavern_helper.scripts = [script('speaker')]; delete chosen.rawCard; chosen.name = 'Other';
        group.conversations.chat.group = { members: [{ order: 0, character: group.conversations.chat.character }, { order: 1, character: chosen }] };
        group.conversations.chat.messages[0].speaker = 'Other'; await install(group);
        let opened = await open(); check((await opened.view.readMessageTagScripts(opened.context)).scripts[0].name === 'speaker', 'Used current card instead of message speaker'); await opened.view.release();
        const large = 'a'.repeat(79) + '😀' + '中\n"\\\ud800'.repeat(30000) + '😀' + 'z'.repeat(79);
        const unrelated = 'Unread field'.repeat(60000);
        const bigCard = card(); bigCard.description = unrelated;
        bigCard.extensions.tavern_helper.scripts = [
            { id: 'skip', content: unrelated, enabled: false, unknown: unrelated },
            { id: 'skip', content: large + 'unread' },
            { name: 'no-id', content: large, enabled: false },
            { name: 'no-id', content: large }, script('visible')
        ];
        bigCard.rawCard.data.extensions.TavernHelper.scripts = [script('visible'), script('raw')];
        const big = input(bigCard); big.conversations.chat.messages[0].content = unrelated; await install(big);
        const raw = await request(indexedDB.open('record-tag-scripts'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const signatureSize = new TextEncoder().encode(JSON.stringify(large)).byteLength;
        const signatureIds = new Set(keys.filter((_, i) => payloads[i].bytes === signatureSize));
        const otherLarge = new Set(keys.filter((_, i) => payloads[i].bytes > 65536 && !signatureIds.has(keys[i])));
        const get = IDBObjectStore.prototype.get, parse = JSON.parse;
        let largeReads = 0, unrelatedReads = 0, cancelDuringRead, denyLarge = true;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && otherLarge.has(key[0])) { unrelatedReads++; throw Error('Unrequested large field read'); }
            if (this.name === 'chunks' && signatureIds.has(key[0])) {
                largeReads++; if (denyLarge) throw Error('Large payload read before fingerprint budget rejection');
                if (cancelDuringRead) cancelDuringRead.abort();
            }
            return get.call(this, key);
        };
        JSON.parse = function(text, ...rest) { if (typeof text === 'string' && text.length > 65536) throw Error('Whole large script decoded'); return parse.call(this, text, ...rest); };
        let streamedReads;
        try {
            const { view, context } = await open();
            await rejects(() => view.readMessageTagScripts(context, { maxFingerprintBytes: 64 }), 'RECORD_READ_BUDGET');
            check(largeReads === 0, 'Small fingerprint budget still read payload');
            denyLarge = false;
            const pending = view.readMessageTagScripts(context); await rejects(() => view.release(), 'RECORD_BUSY');
            const read = await pending; streamedReads = largeReads;
            check(JSON.stringify(read.scripts.map(s => s.name)) === '["visible","raw"]', 'Disabled or duplicate script survived');
            check(read.fingerprintBytes > large.length && read.bytesRead < 4096, 'Large script body materialized as selected fields');
            check(largeReads > 0, 'No-id fingerprint did not stream');
            await rejects(() => view.readMessageTagScripts(context, { maxBytes: 8 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readMessageTagScripts(context, { maxScripts: 1 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readMessageTagScripts(context, { maxBytes: 0 }), 'RangeError');
            const cancel = new AbortController(); cancel.abort(); await rejects(() => view.readMessageTagScripts(context, { signal: cancel.signal }), 'AbortError');
            cancelDuringRead = new AbortController(); await rejects(() => view.readMessageTagScripts(context, { signal: cancelDuringRead.signal }), 'AbortError'); cancelDuringRead = null;
            app.enqueue([{ op: 'set', path: ['conversations', 'chat', 'character', 'extensions', 'tavern_helper', 'scripts'], value: [script('new')] }], { expectedRevision: app.status().revision }); await app.flush();
            const fresh = await open();
            await rejects(() => fresh.view.readMessageTagScripts(context), 'RECORD_FOREIGN_HANDLE');
            check((await fresh.view.readMessageTagScripts(fresh.context)).scripts[0].name === 'new', 'Fresh view missed new scripts');
            check((await view.readMessageTagScripts(context)).scripts[0].name === 'visible', 'Old view drifted');
            await fresh.view.release(); await view.release();
            await rejects(() => view.readMessageTagScripts(context), 'RECORD_CLOSED');
        } finally { IDBObjectStore.prototype.get = get; JSON.parse = parse; raw.close(); }
        // An enabled unique large body must fail the content budget, not disappear.
        const enabled = input({ name: 'Card', extensions: { tavern_helper: { scripts: [{ id: 'large', content: large }] } } });
        await install(enabled); opened = await open(); await rejects(() => opened.view.readMessageTagScripts(opened.context, { maxBytes: 4096 }), 'RECORD_READ_BUDGET'); await opened.view.release();
        check(app.status().activeLeases === 0, 'Script reader leaked views'); await app.close();
        check(unrelatedReads === 0, 'Unrequested large fields were read');
        return { cases: cases.length, streamedReads, unrelatedReads, parserParity: true };
    });
    console.log('Record message tag scripts: legacy dedupe/parser parity, streamed signatures, budgets, cancellation and pinned views passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

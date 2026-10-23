import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>Record conversation windows</title><div id="directory"></div><script>' + bundle + '</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
    const result = await page.evaluate(async () => {
        const check = (value, message) => { if (!value) throw Error(message); };
        async function rejects(fn, code) { let found; try { await fn(); } catch (e) { found = typeof e.code === 'string' ? e.code : e.name; } check(found === code, 'Expected ' + code + ', got ' + found); }
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'conversation-view', confirmedEmpty: true,
            createInitialSnapshot: () => ({ conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null, settings: {} }) });
        const large = '正文😀'.repeat(150000), title = 'a'.repeat(255) + '😀' + 'z'.repeat(600000);
        const history = Array.from({ length: 87 }, (_, n) => ({ id: 'm-' + n, role: n % 7 === 0 ? 'system' : n % 2 ? 'user' : 'assistant',
            content: n === 80 ? large : '内容😀 ' + n, createdAt: n + 1,
            ...(n === 83 ? { cot: large, userVersions: [{ id: 'u0', content: 'before', createdAt: 1 }, { id: 'u1', content: large, createdAt: 2 }], activeUserVersion: 1 } : {}),
            ...(n === 80 ? { responseVersions: [{ id: 'r0', createdAt: 1, message: { content: large + ' old', cot: 'thought' } },
                { id: 'r1', createdAt: 2, message: { content: 'new' } }], activeResponseVersion: 0, attachments: [{ url: large }] } : {}) }));
        let token = app.status().revision;
        token = app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: { id: 'chat', title, created: 1,
            character: { name: 'Card', avatar: large }, messages: history } },
            { op: 'set', path: ['conversationOrder'], value: ['chat'] }], { expectedRevision: token });
        await app.flush();
        const raw = await request(indexedDB.open('conversation-view'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll());
        const keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const largeIds = new Set(keys.filter((_, i) => payloads[i].bytes > 65536));
        // Identify the single long title without reading its value.
        const titleBytes = new TextEncoder().encode(JSON.stringify(title)).length;
        const titleIds = new Set(keys.filter((_, i) => payloads[i].bytes === titleBytes));
        const get = IDBObjectStore.prototype.get; let titleReads = 0, largeReads = 0, allowLarge = false;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && largeIds.has(key[0])) {
                if (titleIds.has(key[0])) titleReads++;
                else { largeReads++; if (!allowLarge) throw Error('Window loaded deferred body/version/attachment'); }
            }
            return get.call(this, key);
        };
        let view, bodyRow, userRow, oldVersion;
        try {
            view = await app.acquireConversationView();
            const directory = await view.directoryPage();
            check(directory.items.length === 1 && directory.items[0].messageCount === 87, 'Directory count mismatch');
            check(directory.items[0].title.text === 'a'.repeat(255) && directory.items[0].title.truncated, 'Preview split surrogate pair or read entire title');
            check(titleReads <= 2, 'Title preview consumed all chunks');
            const escapeHtml = text => String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
            const labels = { chatWith: 'Chat with ', newChat: 'New chat', noCharacter: 'None', rename: 'Rename', export: 'Export', delete: 'Delete' };
            document.getElementById('directory').innerHTML = OpenTavernRecords.renderConversationDirectoryRows(directory.items, { activeId: 'chat', labels, escapeHtml, icon: () => '' });
            check(document.querySelector('.conv-item.active')?.dataset.convId === 'chat', 'Record directory did not render through shared page renderer');
            check(document.querySelector('.conv-item p').textContent === 'a'.repeat(255) + '…', 'Truncated label not explicit');
            document.getElementById('directory').innerHTML = OpenTavernRecords.renderConversationDirectoryRows([{ key: 'x" onclick="evil', title: { text: '<img src=x onerror=evil>', truncated: false }, characterName: { text: 'Card', truncated: false } }], { labels, escapeHtml, icon: () => '' });
            check(!document.querySelector('#directory img') && !document.querySelector('#directory [onclick]'), 'Directory content escaped into HTML');
            document.getElementById('directory').innerHTML = OpenTavernRecords.renderConversationMessageRow({ index: 80,
                id: 'm" onclick="evil', isUser: false, headerHtml: '<span>Speaker</span>', cotHtml: '<details>Thinking</details>',
                bubbleHtml: '<div class="msg-bubble">Body</div>', actionsHtml: '<button data-action="edit">Edit</button>', metaHtml: '<small>Usage</small>' }, { escapeHtml });
            const rendered = document.querySelector('#directory .ot-message');
            check(rendered.dataset.mesid === '80' && rendered.dataset.messageId === 'm" onclick="evil' && !rendered.hasAttribute('onclick'), 'Message identity escaped its attribute');
            check(rendered.querySelector('.msg-wrapper > .msg-bubble').textContent === 'Body' && rendered.querySelector('.msg-actions > button').dataset.action === 'edit', 'Shared message row layout changed');
            await rejects(() => OpenTavernRecords.renderConversationMessageRow({ index: -1, isUser: true }, { escapeHtml }), 'TypeError');
            const pending = view.messagePage({ conversationKey: 'chat', limit: 10, maxBodyBytes: 128, hiddenMessageId: 'm-85' });
            await rejects(() => view.release(), 'RECORD_BUSY');
            const window = await pending;
            const expected = history.map((m, index) => ({ ...m, index })).filter(m => m.role !== 'system' && m.id !== 'm-85').slice(-10).map(m => m.index);
            check(JSON.stringify(window.items.map(row => row.index)) === JSON.stringify(expected), 'Visible window skipped or included wrong raw index');
            check(window.bodyBytes <= 128 && window.metadataBytes <= 256 * 1024, 'Page exceeded configured budgets');
            for (const row of window.items) {
                for (const name of row.body.present) check(row.body.data[name] === history[row.index][name], 'Loaded body differs');
                for (const name of row.body.deferred) check(!Object.hasOwn(row.body.data, name), 'Deferred body became an empty placeholder');
            }
            bodyRow = window.items.find(row => row.index === 80); userRow = window.items.find(row => row.index === 83);
            check(bodyRow.body.deferred.includes('content') && bodyRow.attachmentsHandle.kind === 'array', 'Large content or attachments loaded eagerly');
            const response = await view.versionPage(bodyRow, { limit: 1 }); oldVersion = response.items[0];
            check(response.total === 2 && response.items[0].metadata.data.id === 'r0', 'Response version metadata mismatch');
            const users = await view.versionPage(userRow, { kind: 'user', offset: 1, limit: 1 });
            check(users.total === 2 && users.items[0].metadata.data.id === 'u1', 'User version metadata mismatch');
            await rejects(() => view.readBody(oldVersion, { maxBytes: 16 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.versionPage(bodyRow, { offset: -1 }), 'RangeError');
            await rejects(() => view.messagePage({ conversationKey: 'chat', before: 88 }), 'RangeError');
            const other = await app.acquireConversationView();
            await rejects(() => other.readBody(bodyRow), 'RECORD_FOREIGN_HANDLE');
            await rejects(() => other.readRegexDepth(bodyRow), 'RECORD_FOREIGN_HANDLE'); await other.release();
            const depth = await view.readRegexDepth(bodyRow);
            check(depth.depth === history.slice(81).filter(m => m.role === 'user' || m.role === 'assistant').length && depth.scanned === 7,
                'Regex depth counted system messages or used window-relative position');
            await rejects(() => view.readRegexDepth(bodyRow, { maxScan: 6 }), 'RECORD_READ_BUDGET');
            await rejects(() => view.readRegexDepth(bodyRow, { maxBytes: 8 }), 'RECORD_READ_BUDGET');
            const depthAbort = new AbortController(); depthAbort.abort();
            await rejects(() => view.readRegexDepth(bodyRow, { signal: depthAbort.signal }), 'AbortError');
            // Tiny raw scan windows, including all-system windows, always advance.
            let before, combined = [], rounds = 0;
            do {
                const part = await view.messagePage({ conversationKey: 'chat', before, limit: 2, maxScan: 3, maxBodyBytes: 1 });
                check(part.nextBefore < (before ?? history.length) || part.nextBefore === 0, 'Window cursor stalled');
                combined = part.items.map(row => row.index).concat(combined); before = part.nextBefore;
                if (++rounds > 100) throw Error('Window loop');
            } while (before);
            check(JSON.stringify(combined) === JSON.stringify(history.map((m, i) => m.role !== 'system' ? i : -1).filter(i => i >= 0)), 'Paged scan lost or duplicated messages');
            // Metadata exhaustion also retries the unconsumed index precisely.
            before = undefined; combined = [];
            do {
                const part = await view.messagePage({ conversationKey: 'chat', before, limit: 50, maxMetadataBytes: 80, maxBodyBytes: 1 });
                combined = part.items.map(row => row.index).concat(combined); before = part.nextBefore;
            } while (before);
            check(combined.length === history.filter(m => m.role !== 'system').length && new Set(combined).size === combined.length, 'Metadata budget skipped a row');
            check(largeReads === 0, 'Metadata operation read a large payload');
            check((await view.readBody(userRow, { fields: ['content'], maxBytes: 64 })).data.content === history[83].content, 'Content-only read loaded the unrelated large cot');
            await rejects(() => view.readBody(userRow, { fields: ['attachments'] }), 'TypeError');
            check(largeReads === 0, 'Selective editor read loaded large cot/history');
            allowLarge = true;
            const preview = await view.previewBody(bodyRow, { maxCodeUnits: 4 });
            check(preview.text === '正文😀' && preview.truncated, 'Body preview failed');
            check((await view.readBody(oldVersion)).data.content === large + ' old', 'Explicit response version body changed');
            check((await view.readBody(users.items[0])).data.content === large, 'Explicit user version body changed');
            const abort = new AbortController(); abort.abort();
            await rejects(() => view.previewBody(bodyRow, { signal: abort.signal }), 'AbortError');
            token = app.enqueue([{ op: 'splice', path: ['conversations', 'chat', 'messages'], index: 0, deleteCount: 0,
                items: [{ id: 'new-first', role: 'user', content: 'new' }] },
                { op: 'set', path: ['conversations', 'chat', 'messages', 87, 'role'], value: 'system' }], { expectedRevision: token }); await app.flush();
            check((await view.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 1 })).total === 87, 'Pinned view moved after save');
            const fresh = await app.acquireConversationView();
            check((await fresh.messagePage({ conversationKey: 'chat', limit: 1, maxBodyBytes: 1 })).total === 88, 'New view did not see append');
            const freshBodyRow = (await fresh.messagePage({ conversationKey: 'chat', before: 82, limit: 1, maxBodyBytes: 1 })).items[0];
            check((await view.readRegexDepth(bodyRow)).depth === depth.depth && (await fresh.readRegexDepth(freshBodyRow)).depth === depth.depth - 1,
                'Depth did not use its pinned message roles');
            await rejects(() => app.enqueue([], { expectedRevision: view.revision }), 'RECORD_STALE_VIEW');
            await fresh.release();
        } finally { IDBObjectStore.prototype.get = get; }
        const release = view.release();
        await rejects(() => view.directoryPage(), 'RECORD_CLOSED');
        await release; await view.release();
        await rejects(() => view.directoryPage(), 'RECORD_CLOSED');
        check(app.status().activeLeases === 0, 'View did not release application lease');
        raw.close(); await app.close();
        return { messages: 87, titleReads, explicitLargeChunkReads: largeReads, revisionsStable: true };
    });
    assert.equal(result.messages, 87); assert.equal(result.revisionsStable, true);
    console.log('Record conversation views: bounded title/body reads, raw cursors, hidden/system filtering, versions, shared directory rendering and pinned revisions passed', JSON.stringify(result));
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

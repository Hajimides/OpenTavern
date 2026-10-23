import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
import { normalizeLegacyMessageHistory } from './helpers/legacy-message-history.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = html.match(/<script id="ot-record-application">([\s\S]*?)<\/script>/)[1];
const fixture = normalizeLegacyMessageHistory({ id: 'chat', title: 'Conversation', created: 1, updated: 2,
    messages: [
        { id: 'u0', role: 'user', content: 'first', userVersions: [{ id: 'prior', content: 'earlier input', createdAt: 1 }, { id: 'current', content: 'first', createdAt: 2 }], activeUserVersion: 1 },
        { id: 'a0', role: 'assistant', content: 'original reply' },
        { id: 'second', role: 'assistant', stage: 'second', parentId: 'a0', content: 'second reply' },
        { id: 'sys0', role: 'system', content: 'hidden' },
        { id: 'u1', role: 'user', content: 'middle question' },
        { id: 'a1', role: 'assistant', content: 'middle reply' },
        { id: 'sys1', role: 'system', content: 'hidden' },
        { id: 'u2', role: 'user', content: 'recent question' },
        { id: 'a2', role: 'assistant', content: 'large reply' },
        { id: 'u3', role: 'user', content: 'last question' }
    ] }).result;
fixture.messages[1].responseVersions.push({ id: 'other-reply', createdAt: 3,
    message: { id: 'a0', role: 'assistant', stage: 'main', content: 'older reply' }, linkedMessages: [],
    userMessageId: 'u0', userVersionId: 'prior', userContent: 'earlier input' });
const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><meta charset="utf-8"><div id="pane"></div><script>' + bundle + '</script>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true }), context = await browser.newContext();
const origin = `http://127.0.0.1:${server.address().port}`;
try {
    const page = await context.newPage(); await page.goto(origin);
    await page.evaluate(async fixture => {
        window.errors = []; window.effects = []; window.effectAttempts = []; window.confirmed = false; window.allowed = true;
        window.failEffects = false; window.failRefresh = false;
        const request = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const app = window.app = await OpenTavernRecords.openRecordApplication({ databaseName: 'controller-pane', confirmedEmpty: true,
            createInitialSnapshot: () => ({ conversations: {}, conversationOrder: [], characters: {}, worldBooks: {}, worldBookOrder: [], activeConvId: null, settings: {} }) });
        const huge = 'large body 😀'.repeat(150000);
        fixture.messages[8].content = huge; fixture.messages[8].responseVersions[0].message.content = huge;
        fixture.messages[8].attachments = [{ url: huge }]; fixture.messages[9].cot = huge;
        window.install = async () => {
            app.enqueue([{ op: 'set', path: ['conversations', 'chat'], value: fixture }, { op: 'set', path: ['conversations', 'other'], value: { ...fixture, id: 'other', title: 'Other conversation' } }], { expectedRevision: app.status().revision });
            await app.flush();
        };
        await install();
        const raw = await request(indexedDB.open('controller-pane'));
        const payloads = await request(raw.transaction('payloads').objectStore('payloads').getAll()), keys = await request(raw.transaction('payloads').objectStore('payloads').getAllKeys());
        const largeIds = new Set(keys.filter((key, i) => payloads[i].bytes > 65536)); raw.close();
        const get = IDBObjectStore.prototype.get; window.largeReads = 0;
        IDBObjectStore.prototype.get = function(key) {
            if (this.name === 'chunks' && largeIds.has(key[0])) { window.largeReads++; throw Error('Unrequested large body/cot/attachment read'); }
            return get.call(this, key);
        };
        window.restoreGet = () => { IDBObjectStore.prototype.get = get; };
        const seen = new Set();
        const facade = { ...app, async acquireConversationView() {
            const view = await app.acquireConversationView();
            return { ...view, async messagePage(options) {
                if (window.failRefresh) { window.failRefresh = false; throw Error('refresh read failure'); }
                return view.messagePage(options);
            } };
        } };
        const controller = window.controller = OpenTavernRecords.createRecordConversationController({ app: facade,
            runMutation: work => work(), canMutate: () => window.allowed,
            confirmTruncate: info => { window.confirmation = info; if (window.blockAfterConfirm) window.allowed = false; return window.confirmed; },
            onCommitted: receipt => {
                window.effectAttempts.push(receipt.id);
                if (!seen.has(receipt.id)) { seen.add(receipt.id); window.effects.push(receipt.effects); }
                if (window.failEffects) throw Error('effect acknowledgement failure');
                if (window.requestRefreshFailure) { window.requestRefreshFailure = false; window.failRefresh = true; }
            },
            pageOptions: { limit: 3, maxScan: 4, maxBodyBytes: 64 }, maxRows: 4, maxBodyBytes: 128, editorMaxBytes: 1024 });
        const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
        window.pane = OpenTavernRecords.mountRecordConversationPane({ controller, container: document.getElementById('pane'),
            onError: e => errors.push(e.code || e.name),
            renderFragments: ({ row, body }) => ({ headerHtml: '<span>' + esc(row.metadata.data.role) + '</span>',
                bubbleHtml: '<div class="msg-bubble">' + (body.present.includes('content') ? esc(body.data.content) : '') + '</div>' }),
            renderBody: ({ body }) => '<pre>' + esc(body.data.content || '') + '</pre>' });
        await pane.open('chat');
    }, fixture);
    const idle = () => page.waitForFunction(() => !controller.current().busy && document.querySelector('#pane')?.getAttribute('aria-busy') !== 'true');
    const indexes = () => page.locator('.record-message-window > .ot-message').evaluateAll(nodes => nodes.map(n => Number(n.dataset.mesid)));
    assert.deepEqual(await indexes(), [7, 8, 9]);
    assert.equal(await page.locator('[data-mesid="8"] .record-deferred-content').count(), 1);
    await page.getByRole('button', { name: 'Load earlier messages', exact: true }).click(); await idle();
    assert.deepEqual(await indexes(), [4, 5, 7, 8]);
    await page.getByRole('button', { name: 'Load earlier messages', exact: true }).click(); await idle();
    assert.deepEqual(await indexes(), [0, 1, 2, 4]);
    await page.getByRole('button', { name: 'Latest messages', exact: true }).click(); await idle();
    // A budget failure must not open an empty/truncated editor or read the huge payload.
    await page.locator('[data-mesid="8"] .edit-btn').click(); await idle();
    assert.equal(await page.locator('.msg-edit-textarea').count(), 0);
    assert.equal(await page.evaluate(() => errors.at(-1)), 'RECORD_READ_BUDGET');
    // User content editing must not load an unrelated huge cot on the same row.
    await page.locator('[data-mesid="9"] .edit-btn').click(); await idle();
    assert.equal(await page.locator('.msg-edit-textarea').inputValue(), 'last question');
    await page.locator('.msg-edit-textarea').fill('edited only');
    await page.evaluate(() => {
        const add = IDBObjectStore.prototype.add;
        window.restoreAdd = () => { IDBObjectStore.prototype.add = add; };
        IDBObjectStore.prototype.add = function(...args) { if (this.name === 'chunks') throw new DOMException('disk full', 'QuotaExceededError'); return add.apply(this, args); };
    });
    await page.getByRole('button', { name: 'Save only', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => controller.current().pending.phase), 'save');
    assert.equal(await page.locator('.msg-edit-textarea').inputValue(), 'edited only');
    assert.equal(await page.locator('.msg-edit-textarea').getAttribute('readonly'), '');
    assert.equal(await page.evaluate(() => effects.length), 0);
    await page.evaluate(() => restoreAdd());
    await page.getByRole('button', { name: 'Retry save', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => effects.length), 1);
    assert.equal(await page.evaluate(() => effects[0].regenerate), false);
    assert.equal(await page.locator('.msg-edit-textarea').count(), 0);
    assert.match(await page.locator('[data-mesid="9"] .msg-bubble').textContent(), /edited only/);
    assert.equal(await page.evaluate(() => controller.current().rows.find(r => r.index === 9).userVersions.count), 2);
    // Ctrl/Cmd+Enter retains regenerate, while the save-only button is distinct.
    await page.locator('[data-mesid="9"] .edit-btn').click(); await idle();
    await page.locator('.msg-edit-textarea').fill('edited and regenerate');
    await page.locator('.msg-edit-textarea').press('Control+Enter'); await idle();
    assert.equal(await page.evaluate(() => effects.at(-1).regenerate), true);
    // Saved-but-unacknowledged effects cannot cause a duplicate edit or an automatic replay.
    await page.locator('[data-mesid="9"] .edit-btn').click(); await idle();
    await page.locator('.msg-edit-textarea').fill('effect failure');
    await page.evaluate(() => { window.failEffects = true; });
    await page.getByRole('button', { name: 'Save only', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => controller.current().pending.phase), 'effects-failed');
    const attempts = await page.evaluate(() => effectAttempts.length);
    assert.equal(await page.evaluate(async () => { try { await controller.retrySave(); } catch (e) { return e.code; } }), 'RECORD_EFFECTS_PENDING');
    assert.equal(await page.evaluate(() => effectAttempts.length), attempts);
    await page.evaluate(() => { window.failEffects = false; });
    await page.getByRole('button', { name: 'Retry follow-up action', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => effects.length), 3);
    assert.equal(await page.evaluate(() => effectAttempts.at(-1) === effectAttempts.at(-2)), true);
    // Refresh failure retries the read, not post-save effects or the edit.
    await page.locator('[data-mesid="9"] .edit-btn').click(); await idle();
    await page.locator('.msg-edit-textarea').fill('refresh failure');
    await page.evaluate(() => { window.requestRefreshFailure = true; });
    await page.getByRole('button', { name: 'Save only', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => controller.current().pending.phase), 'refresh');
    await page.getByRole('button', { name: 'Retry save', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => effects.length), 4);
    // Explicit cancellation preserves the user draft and later turns.
    await page.getByRole('button', { name: 'Load earlier messages', exact: true }).click(); await idle();
    await page.getByRole('button', { name: 'Load earlier messages', exact: true }).click(); await idle();
    await page.locator('[data-mesid="0"] .edit-btn').click(); await idle();
    await page.locator('.msg-edit-textarea').fill('first edited');
    await page.getByRole('button', { name: 'Save and regenerate', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => controller.current().window.total), 10);
    assert.equal(await page.locator('.msg-edit-textarea').inputValue(), 'first edited');
    assert.equal(await page.evaluate(() => confirmation.count), 7);
    assert.equal(await page.evaluate(async () => { try { await pane.open('other'); } catch (e) { return e.code; } }), 'RECORD_DRAFT_ACTIVE');
    await page.evaluate(() => { window.confirmed = true; window.blockAfterConfirm = true; });
    await page.getByRole('button', { name: 'Save and regenerate', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => errors.at(-1)), 'RECORD_MUTATION_BLOCKED');
    assert.equal(await page.evaluate(() => controller.current().window.total), 10);
    await page.evaluate(() => { window.allowed = true; window.blockAfterConfirm = false; });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    // Real history controls perform version selection and show the reloaded row.
    await page.locator('[data-mesid="1"] .history-btn').click(); await idle();
    await page.locator('[data-version-index="1"]').getByRole('button', { name: 'Read version', exact: true }).click(); await idle();
    assert.equal(await page.locator('#pane pre').textContent(), 'older reply');
    await page.locator('[data-version-index="1"]').getByRole('button', { name: 'Use version', exact: true }).click(); await idle();
    assert.match(await page.locator('[data-mesid="1"] .msg-bubble').textContent(), /older reply/);
    assert.match(await page.locator('[data-mesid="0"] .msg-bubble').textContent(), /earlier input/);
    assert.equal(await page.evaluate(() => effects.at(-1).openReplyHistory), true);
    assert.equal(await page.evaluate(() => controller.current().window.total), 9);
    // An external local edit invalidates the displayed token, retaining the draft.
    await page.locator('[data-mesid="0"] .edit-btn').click(); await idle();
    await page.locator('.msg-edit-textarea').fill('stale draft');
    await page.evaluate(async () => { app.enqueue([{ op: 'set', path: ['settings', 'lang'], value: 'en' }], { expectedRevision: app.status().revision }); await app.flush(); });
    await page.getByRole('button', { name: 'Save only', exact: true }).click(); await idle();
    assert.equal(await page.evaluate(() => errors.at(-1)), 'RECORD_STALE_VIEW');
    assert.equal(await page.locator('.msg-edit-textarea').inputValue(), 'stale draft');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.equal(await page.evaluate(() => largeReads), 0);
    await page.evaluate(async () => {
        await pane.close(); restoreGet();
        if (app.status().activeLeases) throw Error('Pane leaked its read lease'); await app.close();
    });
    // Reopen the committed data in a new page, independently of controller state.
    const fresh = await context.newPage(); await fresh.goto(origin);
    const persisted = await fresh.evaluate(async () => {
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'controller-pane' }), view = await app.acquireConversationView();
        const page = await view.messagePage({ conversationKey: 'chat', before: 2 });
        const info = await view.conversationInfo('chat'); await view.release(); await app.close();
        return { count: info.messageCount, content: page.items.map(r => r.body.data.content) };
    });
    assert.deepEqual(persisted, { count: 9, content: ['earlier input', 'older reply'] });
    // Navigation cancellation and cleanup failures use real owned IDB readers.
    const races = await fresh.evaluate(async () => {
        const app = await OpenTavernRecords.openRecordApplication({ databaseName: 'controller-pane' });
        let entered, resume, pause = true;
        const reached = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { resume = resolve; });
        const facade = { ...app, async acquireConversationView() { const view = await app.acquireConversationView(); if (pause) { pause = false; entered(); await gate; } return view; } };
        const controller = OpenTavernRecords.createRecordConversationController({ app: facade, runMutation: work => work(), canMutate: () => true, onCommitted() {}, pageOptions: { maxBodyBytes: 64 } });
        const first = controller.open('chat').catch(e => e.name); await reached;
        const second = controller.open('other'); resume();
        if (await first !== 'AbortError') throw Error('Superseded navigation completed'); await second;
        if (controller.current().conversation.key !== 'other' || app.status().activeLeases !== 1) throw Error('Navigation retained wrong view/lease');
        const del = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function(...args) { if (this.name === 'readers') throw Error('cleanup failure'); return del.apply(this, args); };
        try { await controller.open('chat'); } finally { IDBObjectStore.prototype.delete = del; }
        if (controller.current().conversation.key !== 'chat' || controller.current().cleanupPending !== 1) throw Error('Failed old release rolled back new view');
        await controller.retryCleanup(); await controller.close();
        if (app.status().activeLeases) throw Error('Cleanup retry leaked reader'); await app.close();
        return true;
    });
    assert.equal(races, true);
    console.log('Record conversation controller and DOM pane: bounded windows, deferred bodies, full-text draft, quota/effect/refresh retries, confirmation, shortcuts, version selection, navigation races, cleanup and new-page persistence passed');
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }

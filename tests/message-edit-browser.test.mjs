/** User edits: save without generation, history/context integrity, and existing edit actions. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const original = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = /(\r?\n\}\)\(\);\r?\n<\/script>\r?\n<\/body>)/;
assert.match(original, tail);
// Access the real closure only in the served test page; ship no test hooks.
const html = original.replace(tail, '\nwindow.__editTest = { state, appStore, StorageService, backupAccessCoordinator, switchResponseVersion, switchGreetingSwipe, deleteMessage, toggleMessageFavorite, persistState, newConversation, loadConversation, getActiveConv, normalizeConversation, syncActiveResponseVersion, renderAll, renderTokenBar, captureSummarySources, getActivatedWorldInfo, normalizeImportedWorldInfo, createEmptyMvuData, rebuildMvuSnapshots, applyTranslations, buildMessagesForAPI, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); res.end(); return;
    }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' :
        ['.js', '.mjs'].includes(ext) ? 'text/javascript; charset=utf-8' :
            ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? html : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/index.html`;
const screenshots = path.join(root, 'tmp', 'message-edit');
fs.mkdirSync(screenshots, { recursive: true });
let browser;
let releaseResponse;

async function load(page) {
    const ready = page.waitForEvent('console', {
        predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 20000
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    if (await page.locator('#announceModal').isVisible()) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }
    await page.evaluate(() => {
        window.__editEvents = [];
        window.__editUpdates = [];
        for (const name of ['MESSAGE_SENT', 'GENERATION_STARTED', 'MESSAGE_UPDATED']) {
            document.addEventListener(name, event => {
                window.__editEvents.push(name);
                if (name === 'MESSAGE_UPDATED') window.__editUpdates.push(event.detail);
            });
        }
    });
}

async function fixture(page, { group = false, lang = 'zh-CN', summary = true, history = false } = {}) {
    await page.evaluate(async ({ group, lang, summary, history }) => {
        const api = window.__editTest;
        Object.assign(api.state.settings, {
            lang, apiEndpoint: 'https://edit.example.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', streamEnabled: false, saveApiKey: false,
            summaryEnabled: false, twoStageEnabled: false, requestCotEnabled: false,
            startupView: 'last-chat', contextLength: 50, globalWorldBookIds: []
        });
        api.applyTranslations();
        const ada = { name: 'Ada', description: 'Fixture character Ada' };
        const bea = { name: 'Bea', description: 'Fixture character Bea' };
        api.newConversation(group ? [ada, bea] : ada);
        const conv = api.getActiveConv();
        conv.messages = [
            { id: 'u1', role: 'user', content: 'OLD_RED original user' },
            { id: 'a1', role: 'assistant', stage: 'main', speaker: 'Ada',
                content: "FIRST_REPLY <UpdateVariable>_.set('score', 0, 7);</UpdateVariable>" },
            { id: 's1', role: 'assistant', stage: 'second', parentId: 'a1', speaker: 'Ada', content: '<options><option><title>SECOND_REPLY</title></option></options>' },
            { id: 'u2', role: 'user', content: 'LATER_USER image caption', attachments: [{
                type: 'image', source: 'user', name: 'pixel.png',
                dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
            }] },
            { id: 'a2', role: 'assistant', stage: 'main', speaker: group ? 'Bea' : 'Ada', content: 'LATER_REPLY' }
        ];
        conv.summaries = [];
        api.normalizeConversation(conv);
        if (history) {
            const secondary = conv.messages[2];
            const alternateSecond = structuredClone(secondary.responseVersions[0]);
            alternateSecond.id += '-alternate';
            alternateSecond.message.content = '<options><option><title>ALTERNATE_SECOND</title></option></options>';
            secondary.responseVersions.push(alternateSecond);
            api.syncActiveResponseVersion(conv, secondary);
            const main = conv.messages[1];
            api.syncActiveResponseVersion(conv, main);
            const alternateMain = structuredClone(main.responseVersions[0]);
            alternateMain.id += '-alternate';
            alternateMain.message.content = 'ALTERNATE_MAIN';
            main.responseVersions.push(alternateMain);
        }
        if (summary) conv.summaries.push({
            id: 'edit-summary', text: 'STALE_SUMMARY', status: 'valid', summaryVersion: 2,
            sourceMessages: api.captureSummarySources(conv.messages.slice(0, 2))
        });
        const initial = api.createEmptyMvuData();
        initial.stat_data.score = 0;
        conv.mvu = { version: 1, initial, current: initial };
        api.rebuildMvuSnapshots(conv);
        // A rebuild after an edit must discard this deliberately stale derived value.
        conv.mvu.current.stat_data.score = 99;
        api.state.worldBooks['edit-book'] = { id: 'edit-book', name: 'Edit lore', entries: api.normalizeImportedWorldInfo({ entries: {
            0: { uid: 0, key: ['OLD_RED'], content: 'OLD_LORE', scanDepth: 50, order: 100, sticky: 2 },
            1: { uid: 1, key: ['NEW_BLUE'], content: 'NEW_LORE', scanDepth: 50, order: 100 }
        } }).entries };
        conv.worldBookIds = ['edit-book'];
        conv._wiCache = null;
        conv._wiTimedEffects = {};
        api.getActivatedWorldInfo(conv);
        conv._lastRenderedVisibleCount = 0;
        api.renderAll();
        document.getElementById('messageInput').value = '';
        window.__editEvents = [];
        window.__editUpdates = [];
        await api.persistState(true);
    }, { group, lang, summary, history });
    await page.locator('#chatView:not(.hidden)').waitFor();
}

const message = (page, id) => page.locator(`#messagesContainer [data-message-id="${id}"]`);
async function edit(page, id = 'u1') {
    const bubble = message(page, id);
    await bubble.locator('.msg-wrapper').hover();
    await bubble.locator('.msg-action-btn[data-action="edit"]').click();
    await bubble.locator('.msg-edit-textarea').waitFor();
    return bubble.locator('.msg-edit-textarea');
}
async function snapshot(page) {
    return page.evaluate(() => {
        const conv = window.__editTest.getActiveConv();
        return {
            id: conv.id, messages: conv.messages, summaries: conv.summaries,
            updated: conv.updated, pending: !!conv._pendingResponseRegeneration,
            generating: window.__editTest.state.isGenerating,
            timed: conv._wiTimedEffects, cache: conv._wiCache, score: conv.mvu.current.stat_data.score,
            events: window.__editEvents, updates: window.__editUpdates
        };
    });
}
async function idle(page) {
    await page.waitForFunction(() => !window.__editTest.state.isGenerating && !document.querySelector('.msg-edit-form'));
}
function assertReplyRebound(previous, next, user) {
    const { responseVersions: oldVersions, ...oldMessage } = previous;
    const { responseVersions: versions, ...newMessage } = next;
    assert.deepEqual(newMessage, oldMessage, 'reply content, identity and selected version stay unchanged');
    assert.equal(versions.length, oldVersions.length, 'saving does not create a generated reply');
    const active = versions[next.activeResponseVersion];
    assert.equal(active.id, oldVersions[previous.activeResponseVersion].id);
    assert.equal(active.userMessageId, user.id);
    assert.equal(active.userVersionId, user.userVersions[user.activeUserVersion].id);
    assert.equal(active.userContent, user.content);
    versions.forEach((version, index) => {
        if (index !== next.activeResponseVersion) assert.deepEqual(version, oldVersions[index], 'inactive reply history retains its original input association');
    });
}
async function openHistory(page, id) {
    await message(page, id).locator('.msg-wrapper').hover();
    await message(page, id).locator('[data-action="history"]').click();
    await page.locator('#replyHistoryModal:not(.hidden)').waitFor();
}
async function savedSnapshot(page, content) {
    // IDB commits before mirror writes finish; wait for the normal debounced save to settle.
    await page.waitForFunction(() => window.__editTest.saved(), null, { timeout: 10000 });
    await page.waitForFunction(async expected => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        try {
            const record = await new Promise((resolve, reject) => {
                const req = db.transaction('snapshots').objectStore('snapshots').get('main');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const raw = record && (record.data || record.payload || record);
            const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
            const id = window.__editTest.getActiveConv().id;
            return data?.conversations?.[id]?.messages?.[0]?.content === expected;
        } finally { db.close(); }
    }, content, { timeout: 10000 });
}

try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    const errors = [];
    const requests = [];
    let responseGate = null;
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', async dialog => {
        errors.push('Unexpected dialog: ' + dialog.message());
        await dialog.dismiss();
    });
    await page.route('https://edit.example.test/**', async route => {
        const req = route.request();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
            return;
        }
        requests.push(req.postDataJSON());
        if (responseGate) await responseGate;
        await route.fulfill({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'GENERATED_REPLY' }, finish_reason: 'stop' }] }) });
    });
    await load(page);

    {
    // An editor opened before export must preserve its draft and message data.
    await fixture(page, { history: true });
    const guardedBefore = await snapshot(page);
    const guardedEditor = await edit(page);
    await guardedEditor.fill('KEPT_DURING_BACKUP');
    await page.evaluate(async () => { window.backupLease = await __editTest.backupAccessCoordinator.acquireRead(); });
    await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).click();
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    assert.deepEqual((await snapshot(page)).messages, guardedBefore.messages);
    await page.locator('#appDialogOkBtn').click();
    assert.equal(await guardedEditor.inputValue(), 'KEPT_DURING_BACKUP');
    // Synchronous history/delete/favorite entry points are protected as well.
    for (const name of ['switchResponseVersion', 'switchGreetingSwipe', 'deleteMessage', 'toggleMessageFavorite']) {
        await page.evaluate(name => __editTest[name](1, 1), name);
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        await page.locator('#appDialogOkBtn').click();
    }
    assert.deepEqual((await snapshot(page)).messages, guardedBefore.messages);
    assert.equal(await page.evaluate(() => {
        try { window.Mvu.replaceMvuData({ stat_data: { score: 999 } }, 'a1'); return false; }
        catch (error) { return error.message.includes('备份'); }
    }), true);
    await page.evaluate(() => backupLease.release());
    await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).click();
    await idle(page);
    assert.equal((await snapshot(page)).messages[0].content, 'KEPT_DURING_BACKUP');

    // The read can begin while the destructive regeneration confirmation is open.
    await fixture(page);
    const confirmBefore = await snapshot(page);
    const confirmEditor = await edit(page);
    await confirmEditor.fill('RETRY_AFTER_READ');
    await message(page, 'u1').getByRole('button', { name: '保存并重新生成', exact: true }).click();
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    await page.evaluate(async () => { window.backupLease = await __editTest.backupAccessCoordinator.acquireRead(); });
    await page.locator('#appDialogOkBtn').click();
    await page.waitForFunction(() => document.getElementById('appDialogBody').textContent.includes('备份正在读取'));
    assert.deepEqual((await snapshot(page)).messages, confirmBefore.messages);
    assert.equal(requests.length, 0);
    await page.locator('#appDialogOkBtn').click();
    assert.equal(await confirmEditor.inputValue(), 'RETRY_AFTER_READ');
    assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isEnabled(), true);
    await page.evaluate(() => backupLease.release());
    await message(page, 'u1').getByRole('button', { name: '取消', exact: true }).click();
    console.log('backup: draft preservation, late confirmation and direct message mutations passed');
    }
    await fixture(page);

    const before = await snapshot(page);
    assert.equal(before.summaries[0].status, 'valid');
    assert.ok(Object.keys(before.timed).length > 0, 'fixture has timed world-info state');
    assert.ok(before.cache, 'fixture has a world-info cache');
    let ta = await edit(page);
    assert.deepEqual(await message(page, 'u1').locator('.msg-edit-btn').allTextContents(), ['取消', '只保存', '保存并重新生成']);
    await ta.fill('   NEW_BLUE edited user   ');
    await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).click();
    await idle(page);
    const after = await snapshot(page);
    assert.equal(after.messages[0].content, 'NEW_BLUE edited user');
    assert.ok(after.messages[0].editedAt);
    assert.equal(after.messages[0].summaryRevision, 1);
    assert.equal(after.messages[0].userVersions.length, 2);
    assert.equal(after.messages[0].userVersions[0].content, before.messages[0].content);
    assert.equal(after.messages[0].userVersions[after.messages[0].activeUserVersion].content, 'NEW_BLUE edited user');
    assertReplyRebound(before.messages[1], after.messages[1], after.messages[0]);
    assertReplyRebound(before.messages[2], after.messages[2], after.messages[0]);
    assert.deepEqual(after.messages.slice(3), before.messages.slice(3), 'later turns and attachments are untouched');
    assert.ok(after.updated >= before.updated);
    assert.equal(after.pending, false);
    assert.equal(after.generating, false);
    assert.deepEqual(after.events, ['MESSAGE_UPDATED'], 'save-only emits an update without sending or generating');
    assert.equal(after.updates.length, 1);
    assert.equal(after.updates[0].chatId, after.id);
    assert.equal(after.updates[0].messageId, 'u1');
    assert.deepEqual(after.updates[0].message, after.messages[0]);
    assert.equal(requests.length, 0, 'save-only sends no API request');
    assert.equal(after.summaries[0].status, 'invalid');
    assert.equal(after.cache, null);
    assert.deepEqual(after.timed, before.timed, 'editing content does not restart world-info timers');
    assert.equal(after.score, 7, 'MVU is rebuilt from retained replies');
    assert.equal(await message(page, 'u1').locator('.msg-edited-label').innerText(), '已编辑');
    assert.equal(await page.locator('#tokenCount').innerText(), '4', 'context count refreshes after summary invalidation');
    const preview = await page.evaluate(() => window.__editTest.buildMessagesForAPI('normal', { preview: true }));
    const previewText = JSON.stringify(preview);
    assert.match(previewText, /NEW_BLUE edited user/);
    assert.match(previewText, /NEW_LORE/);
    assert.doesNotMatch(previewText, /OLD_LORE|STALE_SUMMARY|OLD_RED original user/);
    await savedSnapshot(page, 'NEW_BLUE edited user');
    await load(page);
    await page.evaluate(id => window.__editTest.loadConversation(id), after.id);
    const reloaded = await snapshot(page);
    assert.equal(reloaded.messages[0].content, 'NEW_BLUE edited user');
    assert.deepEqual(reloaded.messages.slice(1), after.messages.slice(1), 'reload retains response/input associations');
    assert.deepEqual(reloaded.messages[0].userVersions, after.messages[0].userVersions);
    assert.equal(requests.length, 0, 'persistence and reload do not generate');

    // The next intentional send carries the edit and all later main turns.
    await page.evaluate(() => {
        Object.assign(window.__editTest.state.settings, {
            apiKey: 'fixture', apiEndpoint: 'https://edit.example.test/v1/chat/completions'
        });
        window.__editTest.renderAll();
    });
    await page.locator('#messageInput').fill('NEXT_USER');
    await page.locator('#sendBtn').click();
    await page.waitForFunction(() => window.__editTest.getActiveConv().messages.at(-1).content === 'GENERATED_REPLY');
    await idle(page);
    assert.equal(requests.length, 1);
    const sentText = JSON.stringify(requests[0].messages);
    for (const text of ['NEW_BLUE edited user', 'FIRST_REPLY', 'LATER_USER', 'LATER_REPLY', 'NEXT_USER', 'NEW_LORE']) assert.ok(sentText.includes(text), text);
    assert.doesNotMatch(sentText, /OLD_RED original user|STALE_SUMMARY/);
    assert.match(sentText, /OLD_LORE/, 'existing sticky lore remains active on the next turn');

    // Real history controls restore an old input and can return to the saved edit, for both stages.
    for (const group of [false, true]) {
        await fixture(page, { group, history: true });
        const historyBefore = await snapshot(page);
        ta = await edit(page);
        await ta.fill('HISTORY_SAVED');
        const historyCount = requests.length;
        await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).click();
        const historyAfter = await snapshot(page);
        assertReplyRebound(historyBefore.messages[1], historyAfter.messages[1], historyAfter.messages[0]);
        assertReplyRebound(historyBefore.messages[2], historyAfter.messages[2], historyAfter.messages[0]);
        const parentVersion = historyAfter.messages[1].responseVersions[0];
        assert.deepEqual(parentVersion.linkedMessages[0].responseVersions, historyAfter.messages[2].responseVersions, 'parent snapshot includes updated second-stage links');
        for (const id of ['a1', 's1', 'a1']) {
            await openHistory(page, id);
            await page.locator('#replyHistoryList .reply-history-use[data-version-idx="1"]').click();
            assert.equal((await snapshot(page)).messages[0].content, 'OLD_RED original user', `${id}: historical input remains available`);
            await page.locator('#replyHistoryList .reply-history-use[data-version-idx="0"]').click();
            assert.equal((await snapshot(page)).messages[0].content, 'HISTORY_SAVED', `${id}: returning restores the saved edit`);
            await page.locator('#replyHistoryCloseBtn').click();
        }
        assert.equal(requests.length, historyCount, 'switching history never regenerates');
        await savedSnapshot(page, 'HISTORY_SAVED');
        const historyId = (await snapshot(page)).id;
        await load(page);
        await page.evaluate(id => window.__editTest.loadConversation(id), historyId);
        assert.equal((await snapshot(page)).messages[0].content, 'HISTORY_SAVED');
        await openHistory(page, 's1');
        await page.locator('#replyHistoryList .reply-history-use[data-version-idx="1"]').click();
        await page.locator('#replyHistoryList .reply-history-use[data-version-idx="0"]').click();
        assert.equal((await snapshot(page)).messages[0].content, 'HISTORY_SAVED', 'second-stage associations survive reload');
        await page.locator('#replyHistoryCloseBtn').click();
        assert.equal(requests.length, historyCount);
    }

    // A same-turn edit preserves both sticky activation and a cooling-down matching entry.
    await fixture(page);
    const timerBefore = await page.evaluate(() => {
        const api = window.__editTest;
        const conv = api.getActiveConv();
        conv._wiTimedEffects = {
            [JSON.stringify(['book:edit-book', '0'])]: { lastActivatedTurn: 1, stickyUntil: 3, cooldownUntil: 3 },
            [JSON.stringify(['book:edit-book', '1'])]: { lastActivatedTurn: 1, stickyUntil: 1, cooldownUntil: 4 }
        };
        conv._wiCache = null;
        return structuredClone(conv._wiTimedEffects);
    });
    ta = await edit(page);
    await ta.fill('NEW_BLUE saved while cooling down');
    await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).click();
    assert.deepEqual((await snapshot(page)).timed, timerBefore);
    const lore = await page.evaluate(() => window.__editTest.getActivatedWorldInfo(window.__editTest.getActiveConv(), { preview: true }).entries.map(entry => entry.content));
    assert.deepEqual(lore, ['OLD_LORE'], 'sticky survives removed keywords, while matching cooldown lore stays suppressed');
    const timerCount = requests.length;
    await page.locator('#messageInput').fill('TIMER_NEXT_TURN');
    await page.locator('#sendBtn').click();
    await page.waitForFunction(() => window.__editTest.getActiveConv().messages.at(-1).content === 'GENERATED_REPLY');
    await idle(page);
    assert.equal(requests.length, timerCount + 1);
    assert.match(JSON.stringify(requests[timerCount].messages), /OLD_LORE/);
    assert.doesNotMatch(JSON.stringify(requests[timerCount].messages), /NEW_LORE/);

    // An editor can survive sendMessage's incremental render; all save actions must refuse in-flight edits.
    await fixture(page);
    const generationBefore = await snapshot(page);
    ta = await edit(page);
    await ta.fill('MUST_NOT_SAVE_DURING_GENERATION');
    const generationCount = requests.length;
    responseGate = new Promise(resolve => { releaseResponse = resolve; });
    try {
        const pending = page.waitForRequest(req => req.url().includes('edit.example.test') && req.method() === 'POST');
        await page.locator('#messageInput').fill('PENDING_REQUEST');
        await page.locator('#sendBtn').click();
        await pending;
        await page.waitForFunction(() => window.__editTest.state.isGenerating);
        const pendingState = await snapshot(page);
        assert.equal(await ta.isVisible(), true, 'the editor stays open while generation is pending');
        const saveOnly = message(page, 'u1').getByRole('button', { name: '只保存', exact: true });
        const saveRegenerate = message(page, 'u1').locator('.msg-edit-btn.primary');
        assert.equal(await saveOnly.isDisabled(), true, 'save only is disabled while generating');
        assert.equal(await saveRegenerate.isDisabled(), true, 'save and regenerate is disabled while generating');
        await saveOnly.click({ force: true });
        await saveRegenerate.click({ force: true });
        await ta.press('Control+Enter');
        await ta.press('Meta+Enter');
        const blocked = await snapshot(page);
        assert.deepEqual(blocked.messages, pendingState.messages);
        assert.equal(blocked.messages[0].content, generationBefore.messages[0].content);
        assert.equal(blocked.summaries[0].status, 'valid');
        assert.equal(blocked.generating, true);
        assert.deepEqual(blocked.updates, []);
        assert.equal(await ta.inputValue(), 'MUST_NOT_SAVE_DURING_GENERATION');
        assert.equal(await page.locator('#appDialogModal').isVisible(), false);
        assert.equal(requests.length, generationCount + 1);
        assert.match(JSON.stringify(requests[generationCount].messages), /STALE_SUMMARY/);
        assert.doesNotMatch(JSON.stringify(requests[generationCount].messages), /MUST_NOT_SAVE_DURING_GENERATION/);
    } finally {
        responseGate = null;
        releaseResponse();
        releaseResponse = null;
    }
    await page.waitForFunction(() => !window.__editTest.state.isGenerating);
    assert.equal((await snapshot(page)).messages[0].content, generationBefore.messages[0].content);
    if (await ta.isVisible()) {
        assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isEnabled(), true,
            'save buttons re-enable when generation ends');
        await ta.press('Escape');
    }

    // Also recheck generation after awaiting the destructive-history confirmation.
    await fixture(page);
    const confirmBefore = await snapshot(page);
    ta = await edit(page);
    await ta.fill('MUST_NOT_SAVE_AFTER_CONFIRM');
    await message(page, 'u1').locator('.msg-edit-btn.primary').click();
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    await page.evaluate(() => {
        window.__editTest.state.isGenerating = true;
        window.__editTest.appStore.notify('isGenerating');
    });
    await page.locator('#appDialogOkBtn').click();
    await page.locator('#appDialogModal.hidden').waitFor({ state: 'attached' });
    assert.deepEqual((await snapshot(page)).messages, confirmBefore.messages);
    assert.deepEqual((await snapshot(page)).events, []);
    assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isDisabled(), true,
        'buttons stay disabled after a confirm rejected by generation');
    await page.evaluate(() => {
        window.__editTest.state.isGenerating = false;
        window.__editTest.appStore.notify('isGenerating');
    });
    assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isEnabled(), true, 'the editor stays usable after generation stops');
    assert.equal(await message(page, 'u1').locator('.msg-edit-btn.primary').isEnabled(), true);
    await ta.press('Escape');

    // A group chat also retains second-stage replies, speakers and attached user images.
    await fixture(page, { group: true });
    const groupBefore = await snapshot(page);
    ta = await edit(page, 'u2');
    await ta.fill('IMAGE_CAPTION_EDITED');
    const countBefore = requests.length;
    await message(page, 'u2').getByRole('button', { name: '只保存', exact: true }).click();
    await idle(page);
    const groupAfter = await snapshot(page);
    assert.equal(groupAfter.messages[3].content, 'IMAGE_CAPTION_EDITED');
    assert.deepEqual(groupAfter.messages[3].attachments, groupBefore.messages[3].attachments);
    assert.deepEqual(groupAfter.messages.slice(0, 3), groupBefore.messages.slice(0, 3));
    assertReplyRebound(groupBefore.messages[4], groupAfter.messages[4], groupAfter.messages[3]);
    assert.equal(requests.length, countBefore);
    assert.deepEqual(groupAfter.events, ['MESSAGE_UPDATED']);
    assert.equal(groupAfter.summaries[0].status, 'valid', 'unrelated summary stays valid');

    // No-op, cancel, Escape and blank inputs must never modify history or request generation.
    await fixture(page);
    const unchanged = await snapshot(page);
    for (const action of ['cancel', 'escape', 'unchanged']) {
        ta = await edit(page);
        if (action !== 'unchanged') await ta.fill('DISCARDED');
        if (action === 'cancel') await message(page, 'u1').getByRole('button', { name: '取消', exact: true }).click();
        else if (action === 'escape') await ta.press('Escape');
        else await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).click();
        assert.deepEqual((await snapshot(page)).messages, unchanged.messages, action);
    }
    ta = await edit(page);
    await ta.fill('  ');
    assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isDisabled(), true);
    assert.equal(await message(page, 'u1').locator('.msg-edit-btn.primary').isDisabled(), true);
    await ta.press('Control+Enter');
    assert.deepEqual((await snapshot(page)).messages, unchanged.messages);
    await ta.fill('VALID_AGAIN');
    assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isEnabled(), true);
    assert.equal(await message(page, 'u1').locator('.msg-edit-btn.primary').isEnabled(), true);
    await ta.press('Escape');

    // Cancelling regeneration restores both save actions and leaves the editor usable.
    ta = await edit(page);
    await ta.fill('CONFIRM_CANCELLED');
    await message(page, 'u1').locator('.msg-edit-btn.primary').click();
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isDisabled(), true);
    await page.locator('#appDialogCancelBtn').click();
    await page.waitForFunction(() => !document.querySelector('.msg-edit-btn.primary').disabled);
    assert.equal(await ta.inputValue(), 'CONFIRM_CANCELLED');
    assert.equal(await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).isEnabled(), true);
    assert.deepEqual((await snapshot(page)).messages, unchanged.messages);
    assert.equal(requests.length, countBefore);
    await ta.fill('SAVED_AFTER_CANCEL');
    // Dispatch twice against the same button to exercise the shared save lock even after DOM replacement.
    await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).evaluate(button => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    assert.equal((await snapshot(page)).messages[0].summaryRevision, 1);
    assert.equal((await snapshot(page)).messages[0].userVersions.length, 2);
    assert.equal((await snapshot(page)).updates.length, 1, 'duplicate clicks emit exactly one update');
    assert.equal(requests.length, countBefore);

    // Explicit regenerate and both existing shortcut modifiers still truncate and send once.
    for (const action of ['button', 'Control+Enter', 'Meta+Enter']) {
        await fixture(page);
        const old = await snapshot(page);
        ta = await edit(page);
        await ta.fill('REGENERATE_' + action);
        const requestCount = requests.length;
        if (action === 'button') await message(page, 'u1').locator('.msg-edit-btn.primary').click();
        else await ta.press(action);
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        assert.equal(requests.length, requestCount, 'wait for confirmation before sending');
        await page.locator('#appDialogOkBtn').click();
        await page.waitForFunction(() => window.__editTest.getActiveConv().messages.at(-1).content === 'GENERATED_REPLY');
        await idle(page);
        const regenerated = await snapshot(page);
        assert.equal(requests.length, requestCount + 1, action);
        assert.equal(regenerated.messages.length, 2, 'later turns were removed');
        assert.equal(regenerated.messages[0].content, 'REGENERATE_' + action);
        assert.equal(regenerated.messages[1].content, 'GENERATED_REPLY');
        assert.ok(regenerated.messages[1].responseVersions.some(version => version.message.content === old.messages[1].content), 'previous reply stays in history');
        assert.ok(regenerated.events.includes('MESSAGE_SENT'));
        assert.ok(regenerated.events.includes('GENERATION_STARTED'));
    }

    // The latest user turn can also be saved locally, then explicitly regenerated without confirmation.
    await fixture(page);
    await page.evaluate(() => {
        const api = window.__editTest;
        api.getActiveConv().messages.splice(1);
        api.getActiveConv()._lastRenderedVisibleCount = 0;
        api.renderAll();
    });
    ta = await edit(page);
    await ta.fill('LAST_USER_SAVED');
    const savedLastCount = requests.length;
    await message(page, 'u1').getByRole('button', { name: '只保存', exact: true }).click();
    await idle(page);
    assert.equal((await snapshot(page)).messages.length, 1);
    assert.equal((await snapshot(page)).messages[0].content, 'LAST_USER_SAVED');
    assert.equal(requests.length, savedLastCount);
    ta = await edit(page);
    await ta.fill('LAST_USER_EDIT');
    const lastCount = requests.length;
    await message(page, 'u1').locator('.msg-edit-btn.primary').click();
    await page.waitForFunction(() => window.__editTest.getActiveConv().messages.at(-1).content === 'GENERATED_REPLY');
    assert.equal(requests.length, lastCount + 1);
    await idle(page);

    // Assistant save remains local and has exactly the original two actions.
    await fixture(page);
    ta = await edit(page, 'a2');
    assert.deepEqual(await message(page, 'a2').locator('.msg-edit-btn').allTextContents(), ['取消', '保存']);
    await ta.fill('ASSISTANT_EDITED');
    const assistantCount = requests.length;
    await message(page, 'a2').getByRole('button', { name: '保存', exact: true }).click();
    assert.equal((await snapshot(page)).messages[4].content, 'ASSISTANT_EDITED');
    assert.deepEqual((await snapshot(page)).events, ['MESSAGE_UPDATED']);
    assert.equal((await snapshot(page)).updates[0].messageId, 'a2');
    assert.equal(requests.length, assistantCount);

    // All three locales and desktop / narrow web viewports keep every action inside the page.
    const labels = { 'zh-CN': ['取消', '只保存', '保存并重新生成'], 'zh-TW': ['取消', '僅儲存', '儲存並重新生成'], en: ['Cancel', 'Save only', 'Save and regenerate'] };
    for (const width of [1280, 320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const [lang, expected] of Object.entries(labels)) {
            await fixture(page, { lang });
            ta = await edit(page);
            const buttons = message(page, 'u1').locator('.msg-edit-btn');
            assert.deepEqual(await buttons.allTextContents(), expected);
            for (const button of await buttons.all()) {
                const box = await button.boundingBox();
                assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `${lang}/${width}: ${await button.innerText()} fits`);
                await button.click({ trial: true });
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${lang}/${width}: no horizontal overflow`);
            await page.screenshot({ path: path.join(screenshots, `${width}-${lang}.png`) });
            await ta.fill('LAYOUT_SAVE_' + width + '_' + lang);
            const layoutCount = requests.length;
            await message(page, 'u1').getByRole('button', { name: expected[1], exact: true }).click();
            await idle(page);
            assert.equal((await snapshot(page)).messages[0].content, 'LAYOUT_SAVE_' + width + '_' + lang);
            assert.equal(requests.length, layoutCount);
        }
    }
    assert.deepEqual(errors, [], 'no page errors or unexpected native dialogs');
    console.log('message-edit-browser: save-only, history round-trips, timer preservation, update events, generation guards, persistence, context, regeneration, shortcuts and 9 locale/viewport layouts passed');
    await context.close();
} finally {
    if (releaseResponse) releaseResponse();
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
}

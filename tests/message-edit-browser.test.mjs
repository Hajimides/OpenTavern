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
const html = original.replace(tail, '\nwindow.__editTest = { state, StorageService, persistState, newConversation, loadConversation, getActiveConv, normalizeConversation, renderAll, renderTokenBar, captureSummarySources, getActivatedWorldInfo, normalizeImportedWorldInfo, createEmptyMvuData, rebuildMvuSnapshots, applyTranslations, buildMessagesForAPI, saved: () => !_persistTimeout && !_persistInFlight && _persistCommittedRevision >= _persistRevision };$1');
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
        for (const name of ['MESSAGE_SENT', 'GENERATION_STARTED']) {
            document.addEventListener(name, () => window.__editEvents.push(name));
        }
    });
}

async function fixture(page, { group = false, lang = 'zh-CN', summary = true } = {}) {
    await page.evaluate(async ({ group, lang, summary }) => {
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
        await api.persistState(true);
    }, { group, lang, summary });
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
            events: window.__editEvents
        };
    });
}
async function idle(page) {
    await page.waitForFunction(() => !window.__editTest.state.isGenerating && !document.querySelector('.msg-edit-form'));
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
        await route.fulfill({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'GENERATED_REPLY' }, finish_reason: 'stop' }] }) });
    });
    await load(page);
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
    assert.deepEqual(after.messages.slice(1), before.messages.slice(1), 'every later reply, attachment and version link survives');
    assert.ok(after.updated >= before.updated);
    assert.equal(after.pending, false);
    assert.equal(after.generating, false);
    assert.deepEqual(after.events, [], 'save-only emits no sending or generation event');
    assert.equal(requests.length, 0, 'save-only sends no API request');
    assert.equal(after.summaries[0].status, 'invalid');
    assert.equal(after.cache, null);
    assert.deepEqual(after.timed, {});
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
    assert.doesNotMatch(sentText, /OLD_RED original user|STALE_SUMMARY|OLD_LORE/);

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
    assert.deepEqual(groupAfter.messages[4], groupBefore.messages[4]);
    assert.equal(requests.length, countBefore);
    assert.deepEqual(groupAfter.events, []);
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
    console.log('message-edit-browser: save-only, persistence, context, history, regeneration, shortcuts and 9 locale/viewport layouts passed');
    await context.close();
} finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
}

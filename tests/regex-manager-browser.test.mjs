/**
 * Browser check: the regex panel imports a small file, a row toggle turns the replacement off
 * and on, the character list is managed from the character editor without the editor undoing
 * it, preset imports land in the active preset, and group chats / open preset edits are
 * read-only. Desktop and 390px wide.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8817;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png'
};

const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const filePath = path.join(root, rel);
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(fs.readFileSync(filePath));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const regexFile = (name, find, replace) => ({
    name: name + '.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify([{ scriptName: name, findRegex: find, replaceString: replace, placement: [2] }]))
});

async function openApp(browser, viewport) {
    const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const storageReady = page.waitForEvent('console', {
        predicate: (msg) => String(msg.text() || '').includes('[Storage] Final load state after init'),
        timeout: 20000
    }).catch(() => null);
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });
    await storageReady;
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check().catch(() => {});
        await page.locator('#announceGotItBtn').click();
    }
    // Test data: two small cards imported through the library; the first opens a single chat
    // whose greeting mentions a cat.
    await page.locator('#tabMy').click();
    for (const card of [testCard('Regex Tester', 'hello cat'), testCard('Group Buddy', 'hi there')]) {
        await page.locator('#myCardsGrid').getByText('导入角色卡', { exact: true }).click();
        await page.locator('#importModal:not(.hidden)').waitFor({ timeout: 8000 });
        await page.locator('#importFileInput').setInputFiles(card);
        await page.waitForFunction((name) => {
            const grid = document.getElementById('myCardsGrid');
            const dialog = document.getElementById('appDialogModal');
            return !!(grid && grid.textContent.includes(name)) || !!(dialog && !dialog.classList.contains('hidden'));
        }, card.name.replace('.json', ''), { timeout: 15000 });
        await dismissGlassDialogs(page);
        await page.locator('#importModal').waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    }
    await page.locator('#myCardsGrid .group').filter({ hasText: 'Regex Tester' }).first().click();
    await page.waitForSelector('#chatView:not(.hidden)', { timeout: 10000 });
    await dismissGlassDialogs(page);
    await page.locator('#messagesContainer').getByText('hello cat').waitFor({ timeout: 10000 });
    return { context, page, errors };
}

function testCard(name, greeting) {
    const data = {
        name, description: '', personality: '', scenario: '', first_mes: greeting, mes_example: '',
        creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [],
        tags: [], creator: '', character_version: '', extensions: {}
    };
    return { name: name + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data })) };
}

async function dismissGlassDialogs(page, times = 6) {
    const dialog = page.locator('#appDialogModal');
    for (let i = 0; i < times; i += 1) {
        if (!await dialog.isVisible().catch(() => false)) break;
        await page.locator('#appDialogOkBtn').click();
        await dialog.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
    }
}

const rowNames = (page) => page.locator('#regexScriptList .regex-row__name').allInnerTexts();

async function answerDialog(page, accept) {
    await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 8000 });
    const before = await page.locator('#appDialogMessage').innerText();
    await page.locator(accept ? '#appDialogOkBtn' : '#appDialogCancelBtn').click();
    // The next dialog may open right away, so wait for this one to go rather than for the overlay to hide.
    await page.waitForFunction((text) => {
        const modal = document.getElementById('appDialogModal');
        return modal.classList.contains('hidden') || document.getElementById('appDialogMessage').innerText !== text;
    }, before, { timeout: 8000 });
}

async function tap(page, selector, mobile) {
    const target = page.locator(selector);
    if (mobile) await target.tap();
    else await target.click();
}

async function openSidebar(page) {
    if (await page.locator('#sidebar.open').count()) return;
    await page.locator('#hamburgerBtn').tap();
    await page.locator('#sidebar.open').waitFor({ timeout: 8000 });
    await page.waitForTimeout(350);
}

async function openFromSettings(page, mobile) {
    if (mobile) await openSidebar(page);
    await tap(page, '#sidebarSettingsBtn', mobile);
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await tap(page, '[data-settings-tab="conversation"]', mobile);
    await page.locator('#regexManagerOpenBtn').scrollIntoViewIfNeeded();
    await tap(page, '#regexManagerOpenBtn', mobile);
    await page.locator('#regexManagerModal:not(.hidden)').waitFor({ timeout: 8000 });
}

async function importInto(page, file, mobile) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tap(page, '#regexImportBtn', mobile)]);
    await chooser.setFiles(file);
}

async function closePanel(page, mobile) {
    await tap(page, '#regexManagerCloseBtn', mobile);
    await page.locator('#regexManagerModal.hidden').waitFor({ state: 'attached', timeout: 8000 });
}

const messageText = (page) => page.locator('#messagesContainer').innerText();

// "Add prompt" opens the preset prompt editor, which holds a preset draft while it is open.
async function openPresetPromptEditor(page, mobile) {
    await page.locator('#stPresetAddBtn').scrollIntoViewIfNeeded();
    await tap(page, '#stPresetAddBtn', mobile);
    await page.locator('#stPromptEditor:not(.hidden)').waitFor({ timeout: 8000 });
}

async function closePresetPromptEditor(page, mobile) {
    await page.locator('#stPromptEditorCancelBtn').scrollIntoViewIfNeeded();
    await tap(page, '#stPromptEditorCancelBtn', mobile);
    await page.locator('#stPromptEditor.hidden').waitFor({ state: 'attached', timeout: 8000 });
}

async function horizontalOverflow(page) {
    return page.evaluate(() => {
        const shell = document.querySelector('#regexManagerModal .regex-manager-shell');
        return shell.scrollWidth - shell.clientWidth;
    });
}

const browser = await chromium.launch({ headless: true });
try {
    for (const viewport of [{ width: 1280, height: 820 }, { width: 390, height: 844 }]) {
        const mobile = viewport.width < 768;
        const label = `${viewport.width}px`;
        const { context, page, errors } = await openApp(browser, viewport);

        // ---- global list: import, see the row, toggle off and on
        await openFromSettings(page, mobile);
        assert.equal(await page.locator('.regex-tab[aria-selected="true"]').getAttribute('data-regex-kind'), 'global');
        await importInto(page, regexFile('Cat to dog', 'cat', 'DOG'), mobile);
        await answerDialog(page, true); // enable the global list
        await answerDialog(page, true); // import summary
        const row = page.locator('#regexScriptList .regex-row').filter({ hasText: 'Cat to dog' });
        await row.waitFor({ timeout: 8000 });
        assert.ok(await row.locator('.regex-row__toggle').isChecked());
        assert.match(await messageText(page), /hello DOG/, `${label}: the global script replaces text in the open chat`);
        assert.ok(await horizontalOverflow(page) <= 1, `${label}: no horizontal scroll in the panel`);

        await tap(page, '#regexScriptList .regex-row .regex-row__toggle', mobile);
        await page.waitForFunction(() => /hello cat/.test(document.getElementById('messagesContainer').innerText), null, { timeout: 8000 });
        await tap(page, '#regexScriptList .regex-row .regex-row__toggle', mobile);
        await page.waitForFunction(() => /hello DOG/.test(document.getElementById('messagesContainer').innerText), null, { timeout: 8000 });

        // ---- editing: list first, then the editor; on a phone only one pane shows
        await tap(page, '#regexScriptList .regex-row .regex-row__main', mobile);
        await page.locator('#regexEditorForm:not(.hidden)').waitFor({ timeout: 8000 });
        assert.equal(await page.locator('#regexEditFind').inputValue(), 'cat');
        if (mobile) {
            assert.equal(await page.locator('#regexListPane').isVisible(), false, `${label}: the list hides while editing`);
            await tap(page, '#regexBackToListBtn', mobile);
            await page.locator('#regexListPane').waitFor({ state: 'visible', timeout: 8000 });
        } else {
            assert.ok(await page.locator('#regexListPane').isVisible(), `${label}: desktop shows list and editor side by side`);
            await page.locator('#regexEditReplace').fill('WOLF');
            await page.locator('#regexEditSaveBtn').click();
            await page.waitForFunction(() => /hello WOLF/.test(document.getElementById('messagesContainer').innerText), null, { timeout: 8000 });
        }

        // ---- preset list: import lands in the active preset, not in the global list
        await tap(page, '.regex-tab[data-regex-kind="preset"]', mobile);
        await importInto(page, regexFile('Preset script', 'hello', 'hi'), mobile);
        await answerDialog(page, false); // leave the preset list off
        await answerDialog(page, true); // import summary
        await page.locator('#regexScriptList .regex-row').filter({ hasText: 'Preset script' }).waitFor({ timeout: 8000 });
        assert.deepEqual(await rowNames(page), ['Preset script']);
        assert.equal(await page.locator('#regexListEnabled').isChecked(), false, `${label}: cancelling leaves the preset list off`);
        await tap(page, '.regex-tab[data-regex-kind="global"]', mobile);
        assert.deepEqual(await rowNames(page), ['Cat to dog'], `${label}: the preset import did not touch the global list`);

        // ---- an open preset edit (the prompt editor) makes the preset list read-only
        await closePanel(page, mobile);
        await openPresetPromptEditor(page, mobile);
        await page.locator('#regexManagerOpenBtn').scrollIntoViewIfNeeded();
        await tap(page, '#regexManagerOpenBtn', mobile);
        await page.locator('#regexManagerModal:not(.hidden)').waitFor({ timeout: 8000 });
        await tap(page, '.regex-tab[data-regex-kind="preset"]', mobile);
        assert.ok(await page.locator('#regexListReason').isVisible(), `${label}: an open preset edit shows why the list is read-only`);
        assert.ok(await page.locator('#regexImportBtn').isDisabled());
        assert.deepEqual(await rowNames(page), ['Preset script'], 'the rows stay visible while read-only');
        await closePanel(page, mobile);
        await closePresetPromptEditor(page, mobile);
        await page.locator('#regexManagerOpenBtn').scrollIntoViewIfNeeded();
        await tap(page, '#regexManagerOpenBtn', mobile);
        await page.locator('#regexManagerModal:not(.hidden)').waitFor({ timeout: 8000 });
        await tap(page, '.regex-tab[data-regex-kind="preset"]', mobile);
        assert.equal(await page.locator('#regexListReason').isVisible(), false, `${label}: the preset list is writable again`);
        await closePanel(page, mobile);

        // ---- "discard this session's changes" in settings does not undo the regex panel
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal.hidden').waitFor({ state: 'attached', timeout: 15000 });
        await openFromSettings(page, mobile);
        assert.deepEqual(await rowNames(page), ['Cat to dog'], `${label}: discarding settings keeps the global list`);
        assert.ok(await page.locator('#regexListEnabled').isChecked(), `${label}: and its switch`);
        await closePanel(page, mobile);
        await page.locator('#settingsCloseBtn').click();
        await page.locator('#settingsModal.hidden').waitFor({ state: 'attached', timeout: 8000 });

        // ---- character list from the character editor; saving the editor keeps what the panel did
        if (mobile) await openSidebar(page);
        await tap(page, '#charEditBtn', mobile);
        await page.locator('#charEditorModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.equal(await page.locator('#charEditRegexEnabled').isChecked(), false);
        await page.locator('#charEditRegexManageBtn').scrollIntoViewIfNeeded();
        await tap(page, '#charEditRegexManageBtn', mobile);
        await page.locator('#regexManagerModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.equal(await page.locator('.regex-tab[aria-selected="true"]').getAttribute('data-regex-kind'), 'character');
        await importInto(page, regexFile('Hello to hey', 'hello', 'hey'), mobile);
        await answerDialog(page, true);
        await answerDialog(page, true);
        await page.locator('#regexScriptList .regex-row').filter({ hasText: 'Hello to hey' }).waitFor({ timeout: 8000 });
        await closePanel(page, mobile);
        assert.ok(await page.locator('#charEditRegexEnabled').isChecked(), `${label}: the editor checkbox follows the panel`);
        assert.ok(await page.locator('#charEditRegexPromptEnabled').isChecked());
        assert.ok(await page.locator('#charEditRegexSavedHint').isVisible());
        await tap(page, '#charEditorSaveBtn', mobile);
        await page.locator('#charEditorModal.hidden').waitFor({ state: 'attached', timeout: 8000 });
        if (mobile) await openSidebar(page);
        await tap(page, '#charEditBtn', mobile);
        await page.locator('#charEditorModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.ok(await page.locator('#charEditRegexEnabled').isChecked(), `${label}: saving the editor does not undo the panel`);
        assert.equal(await page.locator('#charEditRegexSavedHint').isVisible(), false, 'the hint starts hidden on a fresh open');
        await page.locator('#charEditRegexManageBtn').scrollIntoViewIfNeeded();
        await tap(page, '#charEditRegexManageBtn', mobile);
        await page.locator('#regexManagerModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.deepEqual(await rowNames(page), ['Hello to hey']);
        await closePanel(page, mobile);

        // ---- a panel that only looked leaves unsaved checkbox edits in the editor alone
        await page.locator('#charEditRegexEnabled').scrollIntoViewIfNeeded();
        await tap(page, '#charEditRegexEnabled', mobile);
        assert.equal(await page.locator('#charEditRegexEnabled').isChecked(), false);
        await tap(page, '#charEditRegexManageBtn', mobile);
        await page.locator('#regexManagerModal:not(.hidden)').waitFor({ timeout: 8000 });
        await closePanel(page, mobile);
        assert.equal(await page.locator('#charEditRegexEnabled').isChecked(), false, `${label}: closing an unchanged panel keeps the unsaved unchecked box`);
        await tap(page, '#charEditorCancelBtn', mobile);
        await page.locator('#charEditorModal.hidden').waitFor({ state: 'attached', timeout: 8000 });
        assert.match(await messageText(page), /hey (DOG|WOLF)/, `${label}: global then character scripts both apply`);

        // ---- group chats: the character list is read-only
        if (mobile) await openSidebar(page);
        await tap(page, '#charManageBtn', mobile);
        await page.locator('#conversationCharactersModal:not(.hidden)').waitFor({ timeout: 8000 });
        await page.locator('#conversationCharactersList button').filter({ hasText: 'Group Buddy' }).first().click();
        await page.locator('#conversationCharactersSaveBtn').click();
        await page.locator('#conversationCharactersModal.hidden').waitFor({ state: 'attached', timeout: 8000 });
        await dismissGlassDialogs(page);
        await openFromSettings(page, mobile);
        await tap(page, '.regex-tab[data-regex-kind="character"]', mobile);
        assert.ok(await page.locator('#regexListReason').isVisible(), `${label}: group chats explain why the character list is read-only`);
        assert.match(await page.locator('#regexListReason').innerText(), /群聊/);
        assert.ok(await page.locator('#regexAddBtn').isDisabled());
        assert.ok(await page.locator('#regexImportBtn').isDisabled());
        await closePanel(page, mobile);

        assert.deepEqual(errors, [], `${label}: no page errors`);
        await context.close();
    }
} finally {
    await browser.close();
    server.close();
}

console.log('regex-manager-browser: all assertions passed');

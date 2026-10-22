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
// Test-only access to the real application closure; no hooks enter the shipped HTML.
const html = original.replace(tail, '\nwindow.__bindingTest = { state, wiState, StorageService, backupAccessCoordinator, renderWIEntryList, selectWIEntry, persistState, updateInputState, newConversation, loadConversation, getActiveConv, openWorldBookModal, closeWorldBookModal, renderWorldBookList, normalizeImportedWorldInfo, createNewWorldBook, getEffectiveWorldBookIds, getActivatedWorldInfo, getWorldBookExportPlan, buildMvuInitialData, conversationHasMvuMarkers, lookupWorldInfoEntryContent, preview: () => buildMessagesForAPI("normal", { preview: true }) };$1');
const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); res.end(); return;
    }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' :
        ['.js', '.mjs'].includes(ext) ? 'text/javascript; charset=utf-8' : 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? html : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/index.html`;
const browser = await chromium.launch({ headless: true });
const marker = 'GLOBAL_BINDING_NEEDLE';
const screenshots = path.join(root, 'tmp', 'global-world-book-binding');
fs.mkdirSync(screenshots, { recursive: true });

async function load(page) {
    const ready = page.waitForEvent('console', {
        predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 20000
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    const announce = page.locator('#announceModal');
    if (await announce.isVisible()) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }
}
async function settled(page) {
    await page.waitForFunction(() => Object.keys(window.__bindingTest.wiState.bindingPending || {}).length === 0);
}
function controls(page, id) { return page.locator(`[data-wi-bindings="${id}"]`); }
function checkbox(page, id, scope) { return controls(page, id).locator(`[data-wi-binding-scope="${scope}"]`); }
async function selection(page) { return page.evaluate(() => window.__bindingTest.state.settings.globalWorldBookIds); }

try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
        const context = await browser.newContext({ viewport, hasTouch: viewport.width < 600 });
        const page = await context.newPage();
        const errors = [];
        const requests = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        });
        await page.route('https://binding.example.test/**', async route => {
            requests.push(route.request().postDataJSON());
            await route.fulfill({ status: 200, contentType: 'application/json',
                body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'fixture reply' }, finish_reason: 'stop' }] }) });
        });
        await load(page);
        const fixture = await page.evaluate(async () => {
            const api = window.__bindingTest;
            Object.assign(api.state.settings, {
                apiEndpoint: 'https://binding.example.test/v1/chat/completions', apiKey: 'fixture', model: 'fixture',
                streamEnabled: false, summaryEnabled: false, twoStageEnabled: false, requestCotEnabled: false, startupView: 'last-chat'
            });
            const book = api.createNewWorldBook('通用规则');
            book.entries = api.normalizeImportedWorldInfo({ entries: { 0: {
                uid: 0, key: ['共同口令'], content: '通用设定 GLOBAL_BINDING_NEEDLE', order: 100
            } } }).entries;
            api.newConversation({ name: '作品甲', description: '测试角色甲' });
            api.updateInputState();
            const chat = api.getActiveConv();
            chat.messages.push({ id: 'initial-msg', role: 'user', content: '共同口令' });
            await api.persistState(true);
            api.openWorldBookModal();
            return { book: book.id, chat: chat.id };
        });
        const id = fixture.book;
        // Live field callbacks and async deletion confirmation participate in
        // the same read barrier as persistence; rendering may normalize order.
        await page.evaluate(async id => {
            const api = __bindingTest;
            api.wiState.currentWorldBookId = id;
            api.wiState.viewMode = 'entries';
            api.renderWIEntryList('');
            api.selectWIEntry('0');
            await api.persistState(true);
            api.state.worldBooks[id].entryDisplayOrder = ['missing'];
            window.backupLease = await api.backupAccessCoordinator.acquireRead();
            api.renderWIEntryList(''); api.renderWIEntryList('');
        }, id);
        assert.deepEqual(await page.evaluate(id => __bindingTest.state.worldBooks[id].entryDisplayOrder, id), ['missing']);
        assert.equal(await page.evaluate(() => __bindingTest.backupAccessCoordinator.getState().deferredWrites), 1);
        await page.locator('#wiContent').fill('BLOCKED_DURING_READ');
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        assert.match(await page.evaluate(id => __bindingTest.state.worldBooks[id].entries['0'].content, id), /GLOBAL_BINDING_NEEDLE/);
        await page.locator('#appDialogOkBtn').click();
        await page.evaluate(() => backupLease.release());
        assert.deepEqual(await page.evaluate(id => __bindingTest.state.worldBooks[id].entryDisplayOrder, id), ['0']);
        await page.locator('#wiContent').fill('通用设定 GLOBAL_BINDING_NEEDLE');
        // Use the list delete control, whose confirmation is an async listener.
        if (await page.locator('#wiBackToEntriesBtn').isVisible()) await page.locator('#wiBackToEntriesBtn').click();
        await page.locator('.wi-list-del').first().click();
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        await page.evaluate(() => {
            window.backupRead = __bindingTest.backupAccessCoordinator.acquireRead().then(value => { window.backupLease = value; });
        });
        assert.equal(await page.evaluate(() => __bindingTest.backupAccessCoordinator.getState().phase), 'waiting');
        await page.locator('#appDialogCancelBtn').click();
        await page.evaluate(() => backupRead);
        await page.evaluate(() => {
            backupLease.release();
            __bindingTest.wiState.viewMode = 'books';
            __bindingTest.renderWorldBookList('');
        });
        assert.deepEqual(await selection(page), [], 'an imported or created book is not global by default');
        await checkbox(page, id, 'global').check();
        await settled(page);
        assert.deepEqual(await selection(page), [id]);
        assert.match(await controls(page, id).innerText(), /全局生效/);
        assert.equal(await page.evaluate(() => window.__bindingTest.wiState.viewMode), 'books', 'clicking a checkbox does not open the book');
        assert.match(await page.locator('[data-wi-binding-live]').innerText(), /通用规则: 全局生效/, 'one live region announces the result');
        assert.equal(await page.locator('#wiEntryList [role="status"]').count(), 0, 'rows do not each announce');
        assert.equal(await page.locator('#wiEntryList').getByText('适用于所有新旧对话', { exact: false }).count(), 1, 'the hint appears once in the list');
        assert.equal(await page.evaluate(() => window.__bindingTest.getActiveConv().worldBookIds.length), 0);

        await checkbox(page, id, 'conversation').check();
        await settled(page);
        assert.match(await controls(page, id).innerText(), /全局生效.*本对话已绑定/);
        assert.equal(await page.evaluate(() => window.__bindingTest.getActivatedWorldInfo(window.__bindingTest.getActiveConv(), { preview: true }).entries.length), 1);
        // The keyboard changes the same native control; focus stays on it across saves.
        await checkbox(page, id, 'global').focus();
        await page.keyboard.press('Space');
        await settled(page);
        assert.deepEqual(await selection(page), []);
        assert.equal(await checkbox(page, id, 'global').evaluate(input => input === document.activeElement), true);
        assert.match(await controls(page, id).innerText(), /本对话已绑定/);
        await checkbox(page, id, 'global').check();
        await settled(page);
        await checkbox(page, id, 'conversation').uncheck();
        await settled(page);
        assert.match(await controls(page, id).innerText(), /全局生效/);

        // Both list and entry views expose the same binding state.
        await page.locator('#wiEntryList').getByText('通用规则', { exact: true }).click();
        assert.equal(await checkbox(page, id, 'global').isChecked(), true);
        assert.equal(await checkbox(page, id, 'conversation').isChecked(), false);
        const box = await controls(page, id).boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1, 'controls fit the viewport');
        await page.screenshot({ path: path.join(screenshots, `${viewport.width}-entries.png`) });
        await page.locator('#wiEntryList').getByText('返回世界书列表', { exact: false }).click();
        assert.equal(await checkbox(page, id, 'global').isChecked(), true);
        await page.screenshot({ path: path.join(screenshots, `${viewport.width}-books.png`) });
        await page.evaluate(() => window.__bindingTest.closeWorldBookModal());

        const rules = await page.evaluate(id => {
            const api = window.__bindingTest;
            const entry = api.state.worldBooks[id].entries['0'];
            const chat = api.getActiveConv();
            const count = () => api.getActivatedWorldInfo(chat, { preview: true }).entries.length;
            const values = [count()];
            entry.disable = true;
            values.push(count());
            entry.disable = false;
            entry.useProbability = true;
            entry.probability = 0;
            values.push(count());
            entry.probability = 100;
            entry.characterFilter = { isExclude: false, names: ['Other character'], tags: [] };
            values.push(count());
            entry.characterFilter = { isExclude: false, names: [], tags: [] };
            chat.worldInfoActivationOverride = 'off';
            values.push(count());
            delete chat.worldInfoActivationOverride;
            api.state.settings.worldInfoBudgetEnabled = true;
            api.state.settings.worldInfoBudget = 1;
            values.push(count());
            api.state.settings.worldInfoBudgetEnabled = false;
            values.push(count());
            return values;
        }, id);
        assert.deepEqual(rules, [1, 0, 0, 0, 0, 0, 1], 'global entries respect disable, probability, character filter, override and budget');

        const cases = ['existing', 'same-card-new', 'other-work', 'blank', 'group'];
        for (const kind of cases) {
            await page.evaluate(async ({ kind, existingId }) => {
                const api = window.__bindingTest;
                if (kind === 'existing') await api.loadConversation(existingId);
                else {
                    const a = { name: '作品甲', description: '测试角色甲' };
                    const b = { name: '作品乙', description: '测试角色乙' };
                    api.newConversation(kind === 'blank' ? null : kind === 'group' ? [a, b] : kind === 'other-work' ? b : a);
                    api.getActiveConv().messages.push({ id: 'preview-message', role: 'user', content: '共同口令' });
                }
                const chat = api.getActiveConv();
                const before = JSON.stringify(chat._wiTimedEffects);
                const prompt = JSON.stringify(api.preview());
                if (before !== JSON.stringify(chat._wiTimedEffects)) throw new Error('Preview changed timed effects');
                if (!prompt.includes('GLOBAL_BINDING_NEEDLE')) throw new Error('Global book missing from preview: ' + kind);
                if (api.getWorldBookExportPlan(chat).characterBook) throw new Error('Global-only book leaked into card export');
            }, { kind, existingId: fixture.chat });
            const before = requests.length;
            await page.locator('#messageInput').fill('共同口令');
            await page.locator('#sendBtn').click();
            await page.waitForFunction(() => {
                const api = window.__bindingTest;
                return !api.state.isGenerating && api.getActiveConv().messages.at(-1)?.role === 'assistant';
            });
            assert.equal(requests.length, before + 1, kind + ' sends a real application request to the mock');
            assert.equal(JSON.stringify(requests.at(-1).messages).split(marker).length - 1, 1, kind + ' injects the book once');
        }

        // Use the real normalized group left by the previous scenario, including
        // its null conv.character, to exercise MVU and the full prompt assembler.
        const groupChecks = await page.evaluate(id => {
            const api = window.__bindingTest;
            const chat = api.getActiveConv();
            if (chat.character !== null || chat.group.members.length !== 2) throw new Error('Expected a real two-member group');
            Object.assign(chat.group.members[0].character, { name: 'Alice', tags: ['Mage'] });
            Object.assign(chat.group.members[1].character, { name: 'Bob', tags: ['Visitor'] });
            const book = api.state.worldBooks[id];
            book.entries[1] = api.normalizeImportedWorldInfo({ entries: { 1: {
                uid: 1, comment: '[InitVar] GroupFilter', disable: true,
                content: '{"stat_data":{"group_filter":1}}'
            } } }).entries[1];
            const filters = [
                { isExclude: false, names: ['alice'], tags: [] },
                { isExclude: true, names: ['Alice'], tags: [] },
                { isExclude: true, names: ['Alice', 'Bob'], tags: [] },
                { isExclude: false, names: [], tags: ['MAGE'] },
                { isExclude: true, names: [], tags: ['mage'] },
                { isExclude: true, names: ['Carol'], tags: [] },
            ];
            const results = filters.map(filter => {
                book.entries[0].characterFilter = filter;
                book.entries[1].characterFilter = filter;
                return [
                    JSON.stringify(api.preview()).includes('GLOBAL_BINDING_NEEDLE'),
                    api.buildMvuInitialData(chat).stat_data.group_filter === 1,
                    api.conversationHasMvuMarkers(chat),
                    !!api.lookupWorldInfoEntryContent(chat, '[InitVar] GroupFilter')
                ];
            });
            delete book.entries[1];
            book.entries[0].characterFilter = { isExclude: false, names: [], tags: [] };
            return results;
        }, id);
        assert.deepEqual(groupChecks, [true, false, false, true, false, true].map(expected => Array(4).fill(expected)),
            'group name/tag inclusion and exclusion agree in prompt preview, InitVar, markers and getwi');

        // Also verify filtered contents on the actual application request path.
        for (const isExclude of [false, true]) {
            await page.evaluate(({ id, isExclude }) => {
                window.__bindingTest.state.worldBooks[id].entries[0].characterFilter = {
                    isExclude, names: ['Alice'], tags: []
                };
            }, { id, isExclude });
            const before = requests.length;
            await page.locator('#messageInput').fill('共同口令');
            await page.locator('#sendBtn').click();
            await page.waitForFunction(() => {
                const api = window.__bindingTest;
                return !api.state.isGenerating && api.getActiveConv().messages.at(-1)?.role === 'assistant';
            });
            assert.equal(requests.length, before + 1);
            assert.equal(JSON.stringify(requests.at(-1).messages).includes(marker), !isExclude,
                'actual group request obeys the character filter');
        }
        await page.evaluate(id => {
            window.__bindingTest.state.worldBooks[id].entries[0].characterFilter = { isExclude: false, names: [], tags: [] };
        }, id);

        await page.evaluate(async id => {
            const api = window.__bindingTest;
            api.state.settings.globalWorldBookIds = [id, id, 'missing', '__proto__', 42];
            await api.persistState(true);
        }, id);
        await load(page);
        assert.deepEqual(await selection(page), [id], 'refresh restores and normalizes the saved selection');
        await page.evaluate(() => window.__bindingTest.openWorldBookModal());
        assert.equal(await checkbox(page, id, 'global').isChecked(), true);

        // The real persistence queue rolls back a failed write and the UI says so.
        await page.evaluate(() => {
            const api = window.__bindingTest;
            api.originalSave = api.StorageService.saveAll;
            api.StorageService.saveAll = async () => false;
        });
        // A failed save can roll back before Playwright's uncheck assertion runs.
        await checkbox(page, id, 'global').click();
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        assert.match(await page.locator('#appDialogModal').innerText(), /绑定保存失败/);
        assert.deepEqual(await selection(page), [id]);
        assert.equal(await checkbox(page, id, 'global').isChecked(), true);
        await page.locator('#appDialogOkBtn').click();
        await settled(page);
        await page.evaluate(async () => {
            const api = window.__bindingTest;
            api.StorageService.saveAll = api.originalSave;
            await api.persistState(true);
        });
        assert.deepEqual(errors, [], 'no browser errors');
        await context.close();
    }
    console.log('global-world-book-binding-browser: passed (desktop and mobile, preview and mocked requests)');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

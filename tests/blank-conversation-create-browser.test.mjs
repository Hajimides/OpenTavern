/** Blank picker requests must stay blank after a character chat, quick creation and reload. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const marker = '\r\n})();\r\n</script>\r\n</body>';
assert.ok(html.includes(marker), 'App closure insertion point exists');
const hooks = `
window.__blankTest = {
    state, getActiveConv, newConversation, loadConversation, getCurrentChatCharacter,
    removeCharacter, showQuickNewChatModal, renderConversationList,
    getName: () => getCurrentChatCharacter()?.name || null,
    setLanguage: lang => { state.settings.lang = lang; applyTranslations(); },
    save: () => persistState(true), StorageService, IDBStorage
};`;
const initMarker = 'init().then(function() {';
assert.ok(html.includes(initMarker), 'App initialization completion point exists');
const testHtml = html.replace(marker, hooks + marker)
    .replace(initMarker, initMarker + '\nwindow.__blankTest.ready = true;');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png' };
const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? testHtml : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/index.html`;
const browser = await chromium.launch({ headless: true,
    ...(process.env.OT_TEST_BROWSER_CHANNEL ? { channel: process.env.OT_TEST_BROWSER_CHANNEL } : {}) });

async function waitForApp(page) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__blankTest?.ready && __blankTest.StorageService._savesArmed &&
        __blankTest.StorageService._idbExpectedKnown);
}

async function openNewChat(page, mobile, library = false) {
    if (mobile) {
        await page.locator(library ? '#libraryHamburgerBtn' : '#hamburgerBtn').click();
    }
    await page.locator('#newChatBtn').click();
}

async function assertBlank(page) {
    await page.waitForFunction(() => {
        const c = __blankTest.getActiveConv();
        return c && document.getElementById('chatTitle').textContent === c.title;
    });
    const result = await page.evaluate(() => {
        const h = __blankTest;
        const c = h.getActiveConv();
        return { id: c.id, character: c.character, group: c.group, messages: c.messages,
            worldInfo: c.worldInfo, worldBookIds: c.worldBookIds, authorsNote: c.authorsNote,
            mvu: c.mvu || null, name: h.getName(), current: h.getCurrentChatCharacter(),
            autoPlaceholder: c.autoPlaceholder === true };
    });
    assert.equal(result.character, null);
    assert.equal(result.group, null);
    assert.deepEqual(result.messages, []);
    assert.equal(result.worldInfo, null);
    assert.deepEqual(result.worldBookIds, []);
    assert.equal(result.authorsNote, null);
    assert.equal(result.mvu, null);
    assert.equal(result.name, null);
    assert.equal(result.current, null);
    assert.equal(result.autoPlaceholder, false);
    assert.doesNotMatch(await page.locator('#messagesContainer').innerText(), /GREETING_ALPHA|WORLD_ALPHA/);
    assert.doesNotMatch(await page.locator('#chatTitle').innerText(), /Alpha|Beta/);
    return result.id;
}

try {
    for (const width of [360, 390, 430, 1280]) {
        const mobile = width < 768;
        const context = await browser.newContext({ viewport: { width, height: 850 }, hasTouch: mobile });
        await context.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern-last-backup', String(Date.now()));
        });
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        await waitForApp(page);
        const seeded = await page.evaluate(async () => {
            const h = __blankTest;
            h.state.settings.summaryEnabled = false;
            h.newConversation({ name: 'Beta', first_mes: 'GREETING_BETA' });
            const betaId = h.state.activeConvId;
            h.newConversation({ name: 'Alpha', first_mes: 'GREETING_ALPHA', description: 'DESCRIPTION_ALPHA',
                extensions: { regex_scripts: [{ scriptName: 'LOCAL_ALPHA', findRegex: 'ALPHA', replaceString: 'A' }] } });
            const c = h.getActiveConv();
            c.worldInfo = { entries: { '1': { uid: '1', key: [], content: 'WORLD_ALPHA', constant: true } } };
            c.authorsNote = { text: 'NOTE_ALPHA' };
            c.mvu = { version: 1, initial: { secret: 'MVU_ALPHA' }, current: { secret: 'MVU_ALPHA' } };
            h.state.characters.alpha = JSON.parse(JSON.stringify(c.character));
            const alphaId = c.id;
            if (await h.save() !== true) throw new Error('Fixture did not persist');
            return { alphaId, betaId };
        });
        await page.waitForFunction(() => !document.getElementById('chatView').classList.contains('hidden'));

        // Return via the real controls, leaving Alpha active in state, then use the blank picker.
        if (mobile) {
            await page.locator('#hamburgerBtn').click();
            await page.locator('#sidebarCloseBtn').click();
        } else {
            await page.locator('#newChatBtn').click();
            await page.locator('#quickReturnToLibraryBtn').click();
        }
        await page.locator('#libraryView').waitFor({ state: 'visible' });
        assert.equal(await page.evaluate(() => __blankTest.state.activeConvId), seeded.alphaId);
        const before = await page.evaluate(() => __blankTest.state.conversationOrder.length);
        await openNewChat(page, mobile, true);
        await page.locator('#newChatNoCharacterBtn').click();
        const firstBlank = await assertBlank(page);
        assert.equal(await page.evaluate(() => __blankTest.state.conversationOrder.length), before + 1);

        await page.evaluate(() => __blankTest.renderConversationList());
        assert.equal(await page.locator(`[data-conv-id="${seeded.betaId}"].conv-item`).count(), 1,
            'the previous role cannot hide other history from a blank chat');
        await openNewChat(page, mobile);
        await page.locator('#quickNewChatModal').waitFor({ state: 'visible' });
        assert.match(await page.locator('#quickNewChatWithCurrentBtn').innerText(), /开启空白对话/);
        if (width === 390) {
            await page.evaluate(() => __blankTest.setLanguage('en'));
            assert.equal(await page.locator('#quickNewChatWithCurrentBtn').innerText(), 'Start a Blank Chat');
            await page.evaluate(() => __blankTest.setLanguage('zh-TW'));
            assert.equal(await page.locator('#quickNewChatWithCurrentBtn').innerText(), '開啟空白對話');
            await page.evaluate(() => __blankTest.setLanguage('zh-CN'));
        }
        await page.locator('#quickNewChatWithCurrentBtn').click();
        const secondBlank = await assertBlank(page);
        assert.notEqual(firstBlank, secondBlank);

        // Loading a persisted blank after a role chat must also reset the role context.
        await page.evaluate(async id => { await __blankTest.loadConversation(id); }, seeded.alphaId);
        await page.evaluate(async id => { await __blankTest.loadConversation(id); }, firstBlank);
        await assertBlank(page);
        assert.equal(await page.evaluate(() => __blankTest.save()), true);
        await waitForApp(page);
        assert.equal(await assertBlank(page), firstBlank);
        assert.equal(await page.evaluate(id => !!__blankTest.state.conversations[id], secondBlank), true);
        assert.equal(await page.evaluate(id => __blankTest.state.conversations[id].messages[0].content, seeded.alphaId), 'GREETING_ALPHA');
        assert.equal(await page.evaluate(id => __blankTest.state.conversations[id].worldInfo.entries['1'].content, seeded.alphaId), 'WORLD_ALPHA');

        // A long name stays in one inline text flow, including after translating the open dialog.
        const longName = '手机端连续排版检查用的很长角色名称'.repeat(3) + 'ABCDEFGHIJ'.repeat(8);
        const sameRoleId = await page.evaluate(name => {
            const h = __blankTest;
            h.newConversation({ name, first_mes: 'GREETING_LONG_ROLE' });
            const c = h.getActiveConv();
            c.worldInfo = { entries: { same: { content: 'SAME_ROLE_WORLD' } } };
            return c.id;
        }, longName);
        await openNewChat(page, mobile);
        const quickButton = page.locator('#quickNewChatWithCurrentBtn');
        await page.locator('#quickNewChatModal').waitFor({ state: 'visible' });
        for (const [lang, label] of [['en', 'Start New Chat with Current Character'],
            ['zh-TW', '與目前角色開啟新對話'], ['zh-CN', '与当前角色开启新对话']]) {
            await page.evaluate(language => __blankTest.setLanguage(language), lang);
            assert.equal(await quickButton.textContent(), label + '（' + longName + '）');
            await page.waitForFunction(() => {
                const button = document.getElementById('quickNewChatWithCurrentBtn');
                return button.scrollWidth <= button.clientWidth;
            });
            const layout = await quickButton.evaluate(button => {
                const line = button.firstElementChild;
                return { children: button.children.length, parts: line.children.length,
                    lineDisplay: getComputedStyle(line).display,
                    partDisplays: Array.from(line.children, part => getComputedStyle(part).display),
                    fits: line.scrollWidth <= line.clientWidth,
                    insideViewport: button.getBoundingClientRect().left >= 0 &&
                        button.getBoundingClientRect().right <= innerWidth };
            });
            assert.equal(layout.children, 1, 'the button has a single flex child');
            assert.equal(layout.parts, 2, 'translation label and name remain separate inline parts');
            assert.notEqual(layout.lineDisplay, 'flex');
            assert.deepEqual(layout.partDisplays, ['inline', 'inline']);
            assert.equal(layout.fits, true, `${lang} long name fits at width ${width}`);
            assert.equal(layout.insideViewport, true);
        }
        await quickButton.click();
        await page.locator('#quickNewChatModal').waitFor({ state: 'hidden' });
        const sameRoleResult = await page.evaluate(oldId => {
            const h = __blankTest;
            const c = h.getActiveConv();
            const old = h.state.conversations[oldId];
            const content = c.worldInfo?.entries.same.content;
            c.worldInfo.entries.same.content = 'NEW_WORLD_ONLY';
            return { id: c.id, content, oldContent: old.worldInfo.entries.same.content };
        }, sameRoleId);
        assert.notEqual(sameRoleResult.id, sameRoleId);
        assert.equal(sameRoleResult.content, 'SAME_ROLE_WORLD');
        assert.equal(sameRoleResult.oldContent, 'SAME_ROLE_WORLD', 'same-role quick creation copies the legacy book');

        if (width === 390) {
            // A malformed current card shows an actionable alert before closing or changing the conversation.
            const beforeInvalid = await page.evaluate(() => {
                const h = __blankTest;
                h.getActiveConv().character.name = '   ';
                return { id: h.state.activeConvId, order: h.state.conversationOrder.slice() };
            });
            await openNewChat(page, mobile);
            await quickButton.click();
            await page.locator('#appDialogModal').waitFor({ state: 'visible' });
            assert.match(await page.locator('#appDialogModal').innerText(), /检查角色卡名称和数据/);
            assert.equal(await page.locator('#quickNewChatModal').isVisible(), true);
            assert.deepEqual(await page.evaluate(() => ({ id: __blankTest.state.activeConvId,
                order: __blankTest.state.conversationOrder.slice() })), beforeInvalid);
            await page.locator('#appDialogOkBtn').click();
            await page.locator('#quickNewChatCloseBtn').click();
            await page.evaluate(name => { __blankTest.getActiveConv().character.name = name; }, longName);
        }

        // Normal role and group creation still use the supplied cards and greetings.
        await page.evaluate(() => __blankTest.newConversation({ name: 'Gamma', first_mes: 'GREETING_GAMMA' }));
        assert.equal(await page.evaluate(() => __blankTest.getActiveConv().messages[0].content), 'GREETING_GAMMA');
        assert.equal(await page.evaluate(() => __blankTest.getName()), 'Gamma');
        await page.evaluate(() => __blankTest.newConversation([
            { name: 'Delta', first_mes: 'GREETING_DELTA' }, { name: 'Epsilon', first_mes: 'GREETING_EPSILON' }
        ]));
        assert.deepEqual(await page.evaluate(() => __blankTest.getActiveConv().group.members.map(m => m.character.name)), ['Delta', 'Epsilon']);
        await page.evaluate(() => __blankTest.newConversation(null));
        await assertBlank(page);

        // Exercise the real normalizer failure, not a mocked linking function.
        await page.evaluate(() => {
            __blankTest.state.characters.broken_book = { name: 'Broken Book Card', first_mes: 'GREETING_BROKEN_BOOK',
                character_book: { name: 'Malformed Embedded Book', entries: [null] } };
        });
        if (mobile) {
            await page.locator('#hamburgerBtn').click();
            await page.locator('#sidebarCloseBtn').click();
        } else {
            await page.locator('#newChatBtn').click();
            await page.locator('#quickReturnToLibraryBtn').click();
        }
        await page.locator('#libraryView').waitFor({ state: 'visible' });
        await openNewChat(page, mobile, true);
        await page.locator('#newChatPickerList').getByText('Broken Book Card', { exact: true }).click();
        await page.locator('#newChatPickerModal').waitFor({ state: 'hidden' });
        await page.locator('#chatView').waitFor({ state: 'visible' });
        const warning = page.locator('#otToastRegion .ot-toast.is-warning').last();
        await warning.waitFor({ state: 'visible' });
        assert.match(await warning.innerText(), /对话已创建.*世界书未完整加载/);
        assert.equal(await page.locator('#appDialogModal').isVisible(), false, 'no creation-failure alert');
        const brokenId = await page.evaluate(() => __blankTest.state.activeConvId);
        assert.equal(await page.evaluate(() => __blankTest.getActiveConv().messages[0].content), 'GREETING_BROKEN_BOOK');
        assert.deepEqual(await page.evaluate(() => __blankTest.getActiveConv().character.character_book.entries), [null]);
        assert.deepEqual(await page.evaluate(() => __blankTest.getActiveConv().worldBookIds), []);
        assert.equal(await page.evaluate(() => __blankTest.save()), true);
        await waitForApp(page);
        assert.equal(await page.evaluate(() => __blankTest.state.activeConvId), brokenId);
        assert.equal(await page.evaluate(() => __blankTest.getActiveConv().messages[0].content), 'GREETING_BROKEN_BOOK');
        assert.deepEqual(await page.evaluate(() => __blankTest.getActiveConv().character.character_book.entries), [null]);

        const partialGroup = await page.evaluate(() => {
            const h = __blankTest;
            h.newConversation([{ name: 'Valid Book Member', first_mes: 'GREETING_VALID_MEMBER',
                character_book: { name: 'Valid Member Book', entries: [{ uid: 0, content: 'VALID_MEMBER_WORLD' }] } },
                h.state.characters.broken_book]);
            const c = h.getActiveConv();
            return { members: c.group.members.map(member => member.character.name),
                greeting: c.messages[0].content,
                books: c.worldBookIds.map(id => h.state.worldBooks[id].entries['0'].content) };
        });
        assert.deepEqual(partialGroup.members, ['Valid Book Member', 'Broken Book Card']);
        assert.equal(partialGroup.greeting, 'GREETING_VALID_MEMBER');
        assert.deepEqual(partialGroup.books, ['VALID_MEMBER_WORLD'], 'completed links survive a later malformed member book');
        await warning.waitFor({ state: 'visible' });
        assert.match(await warning.innerText(), /世界书未完整加载/);

        const brokenFirstGroup = await page.evaluate(() => {
            const h = __blankTest;
            h.newConversation([h.state.characters.broken_book, { name: 'Later Book Member', first_mes: 'GREETING_LATER_MEMBER',
                character_book: { name: 'Later Member Book', entries: [{ uid: 0, content: 'LATER_MEMBER_WORLD' }] } }]);
            const c = h.getActiveConv();
            return { greeting: c.messages[0].content,
                books: c.worldBookIds.map(id => h.state.worldBooks[id].entries['0'].content) };
        });
        assert.equal(brokenFirstGroup.greeting, 'GREETING_BROKEN_BOOK');
        assert.deepEqual(brokenFirstGroup.books, ['LATER_MEMBER_WORLD'], 'a malformed first member book does not block later members');
        await warning.waitFor({ state: 'visible' });

        const repaired = await page.evaluate(() => {
            const h = __blankTest;
            const card = h.state.characters.broken_book;
            card.character_book = { name: 'Repaired Book', entries: [{ uid: 0, content: 'REPAIRED_WORLD' }] };
            h.newConversation(card);
            return h.getActiveConv().worldBookIds.map(id => h.state.worldBooks[id].entries['0'].content);
        });
        assert.deepEqual(repaired, ['REPAIRED_WORLD'], 'repairing the source allows normal linking again');
        assert.deepEqual(await page.evaluate(id => __blankTest.state.conversations[id].character.character_book.entries, brokenId), [null],
            'repairing the source does not erase the original conversation card snapshot');
        await page.evaluate(() => __blankTest.newConversation(null));
        await assertBlank(page);

        if (width === 390) {
            const failed = await page.evaluate(async () => {
                const h = __blankTest;
                const armed = h.StorageService._savesArmed;
                h.StorageService._savesArmed = false;
                try {
                    h.newConversation(null);
                    return { saved: await h.save(), id: h.state.activeConvId };
                } finally {
                    h.StorageService._savesArmed = armed;
                }
            });
            assert.equal(failed.saved, false, 'protected storage must reject the write');
            await assertBlank(page);
            const disk = await page.evaluate(() => __blankTest.IDBStorage.loadAll({ fresh: true, throwOnError: true }));
            assert.ok(!disk.conversations[failed.id], 'failed creation is not silently treated as persisted');
            assert.equal(disk.conversations[seeded.alphaId].messages[0].content, 'GREETING_ALPHA');
        }

        assert.deepEqual(pageErrors, [], `No page errors at width ${width}`);
        await context.close();
        console.log(`blank-conversation-create-browser: width ${width} passed`);
    }
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

/** Author's Note must stay hidden and dismiss correctly with and without native dialog support. */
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
window.__authorsNoteTest = {
    getActiveConv, openAuthorsNoteDialog, closeAuthorsNoteDialog,
    save: () => persistState(true), StorageService,
    setTheme: theme => { state.settings.uiTheme = theme; applyUiTheme(theme); },
    setDefault: () => { state.settings.authorsNote = { enabled: true, text: 'DEFAULT_NOTE', position: 'after', depth: 4, role: 'system', interval: 1 }; }
};`;
const testHtml = html.replace(marker, hooks + marker)
    .replace('init().then(function() {', 'init().then(function() {\nwindow.__authorsNoteTest.ready = true;')
    // Test our backdrop handler rather than Chromium's newer closedby implementation.
    .replace('id="authorsNoteDialog" closedby="any"', 'id="authorsNoteDialog"');
// Author-level rules model the defaults of an engine that treats dialog as an unknown inline tag.
// They precede the app stylesheet so the app's explicit closed/fallback styles must override them.
const legacyDefaults = '<style>dialog { display: inline; position: static; top: auto; right: auto; bottom: auto; left: auto; margin: 0; max-width: none; max-height: none; }</style>';
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html')
        ? (url.searchParams.has('legacy') ? testHtml.replace('<head>', '<head>' + legacyDefaults) : testHtml)
        : fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/index.html`;
let browser;

async function waitForApp(page) {
    await page.waitForFunction(() => window.__authorsNoteTest?.ready && __authorsNoteTest.StorageService._savesArmed);
}

async function assertClosed(page) {
    await page.locator('#authorsNoteDialog').waitFor({ state: 'hidden' });
    const result = await page.evaluate(() => {
        const d = document.getElementById('authorsNoteDialog');
        return { display: getComputedStyle(d).display, rects: d.getClientRects().length,
            open: d.hasAttribute('open'), fallback: d.classList.contains('is-fallback-open'),
            mainTop: document.getElementById('main-layout').getBoundingClientRect().top,
            inert: document.getElementById('main-layout').inert };
    });
    assert.deepEqual(result, { display: 'none', rects: 0, open: false, fallback: false, mainTop: 0, inert: false });
}

async function openPanel(page, width) {
    // Reload lands in the library; return to the saved conversation through its real list item.
    if (await page.locator('#libraryView').isVisible()) {
        if (width < 768) await page.locator('#libraryHamburgerBtn').click();
        await page.locator('#convList .conv-item').first().click({ position: { x: 25, y: 20 } });
        await page.locator('#chatView').waitFor({ state: 'visible' });
    }
    if (width < 768 && !await page.locator('#sidebar').evaluate(el => el.classList.contains('open'))) {
        await page.locator('#hamburgerBtn').click();
    }
    await page.locator('#authorsNoteBtn').click();
    await page.locator('#authorsNoteDialog').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.getElementById('authorsNoteDialog').contains(document.activeElement));
    assert.equal(await page.locator('#main-layout').evaluate(el => el.getBoundingClientRect().top), 0,
        'An open dialog must never push the main layout down');
}

async function closeAndCheckFocus(page) {
    await page.locator('#authorsNoteDialogCloseBtn').click();
    await assertClosed(page);
    await page.waitForFunction(() => document.activeElement?.id === 'authorsNoteBtn');
}

try {
    browser = await chromium.launch({ headless: true,
        ...(process.env.OT_TEST_BROWSER_CHANNEL ? { channel: process.env.OT_TEST_BROWSER_CHANNEL } : {}) });
    let scenarios = 0;
    const sizes = [{ width: 375, height: 700 }, { width: 810, height: 1080 },
        { width: 1280, height: 800 }, { width: 810, height: 375 }];
    for (const mode of ['native', 'legacy', 'missing-close']) {
        const viewports = mode === 'missing-close' ? [sizes[1]] : sizes;
        for (const viewport of viewports) {
            const { width } = viewport;
            const context = await browser.newContext({ viewport, hasTouch: width < 1000 });
            await context.addInitScript(({ mode }) => {
                localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
                localStorage.setItem('opentavern_onboarding_completed_v1', '1');
                localStorage.setItem('opentavern-last-backup', String(Date.now()));
                if (mode === 'legacy') {
                    for (const name of ['showModal', 'close', 'open']) {
                        Object.defineProperty(HTMLDialogElement.prototype, name, { configurable: true, value: undefined });
                    }
                } else if (mode === 'missing-close') {
                    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: undefined });
                }
            }, { mode });
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            const url = baseUrl + (mode === 'legacy' ? '?legacy=1' : '');
            await page.goto(url, { waitUntil: 'domcontentloaded' });
            await waitForApp(page);
            await assertClosed(page);
            if (width < 768) await page.locator('#libraryHamburgerBtn').click();
            await page.locator('#newChatBtn').click();
            await page.locator('#newChatNoCharacterBtn').click();
            await page.locator('#chatView').waitFor({ state: 'visible' });
            await page.evaluate(async () => { __authorsNoteTest.setDefault(); if (await __authorsNoteTest.save() !== true) throw new Error('Fixture did not persist'); });

            for (const theme of ['new-light', 'new-dark']) {
                await page.evaluate(theme => __authorsNoteTest.setTheme(theme), theme);
                await openPanel(page, width);
                const native = mode === 'native';
                assert.equal(await page.locator('#authorsNoteDialog').evaluate(el => el.matches(':modal')), native);
                assert.equal(await page.locator('#authorsNoteDialog').evaluate(el => el.classList.contains('is-fallback-open')), !native);
                if (!native) {
                    assert.equal(await page.locator('#authorsNoteDialog').getAttribute('role'), 'dialog');
                    assert.equal(await page.locator('#authorsNoteDialog').getAttribute('aria-modal'), 'true');
                }
                const panelRect = await page.locator('.authors-note-panel').boundingBox();
                assert.ok(panelRect.x >= 0 && panelRect.y >= 0 && panelRect.x + panelRect.width <= width + 1 &&
                    panelRect.y + panelRect.height <= viewport.height + 1, `Panel fits viewport (${mode}, ${width}, ${theme})`);
                assert.ok(panelRect.width <= 544 + 1, 'Panel retains its desktop width limit');
                const scrolling = await page.locator('.authors-note-panel').evaluate(el => ({
                    overflow: getComputedStyle(el).overflowY, scroll: el.scrollHeight, height: el.clientHeight
                }));
                assert.equal(scrolling.overflow, 'auto');
                if (viewport.height === 375) assert.ok(scrolling.scroll > scrolling.height, 'Short viewport uses scrolling');
                if (!native) {
                    // Without dvh, old Safari's vh is taller than the visible overlay while its toolbars show.
                    // Model that with a shorter overlay: the panel and its close button must stay inside it.
                    const fit = await page.locator('#authorsNoteDialog').evaluate(el => {
                        el.style.height = Math.round(window.innerHeight * 0.6) + 'px';
                        const overlay = el.getBoundingClientRect();
                        const panel = el.querySelector('.authors-note-panel').getBoundingClientRect();
                        const close = document.getElementById('authorsNoteDialogCloseBtn').getBoundingClientRect();
                        el.style.height = '';
                        return { top: panel.top >= overlay.top, bottom: panel.bottom <= overlay.bottom + 1, close: close.top >= overlay.top };
                    });
                    assert.deepEqual(fit, { top: true, bottom: true, close: true }, `Fallback panel fits a short overlay (${width}x${viewport.height})`);
                }

                await page.locator('#chatAuthorsNoteText').fill('UNSAVED_NOTE');
                await page.evaluate(() => __authorsNoteTest.openAuthorsNoteDialog());
                assert.equal(await page.locator('#chatAuthorsNoteText').inputValue(), 'UNSAVED_NOTE', 'Duplicate open preserves editing');
                await page.locator('#chatAuthorsNoteEnabled').click();
                assert.equal(await page.locator('#authorsNoteDialog').isVisible(), true, 'An internal click does not dismiss');
                for (let i = 0; i < 15; i++) {
                    await page.keyboard.press('Tab');
                    const focus = await page.evaluate(() => ({
                        inside: document.getElementById('authorsNoteDialog').contains(document.activeElement),
                        body: document.activeElement === document.body,
                        id: document.activeElement?.id
                    }));
                    // Native dialogs can tab to browser chrome, represented as body focus; page controls stay blocked.
                    assert.ok(focus.inside || (native && focus.body), `Tab cannot reach background controls: ${JSON.stringify(focus)}`);
                }
                await closeAndCheckFocus(page);
                await page.evaluate(() => { __authorsNoteTest.closeAuthorsNoteDialog(); __authorsNoteTest.closeAuthorsNoteDialog(); });
                await assertClosed(page);
                if (width < 768) assert.equal(await page.locator('#sidebar').evaluate(el => el.classList.contains('open')), true,
                    'Closing Author\'s Note leaves the drawer open');

                await openPanel(page, width);
                assert.equal(await page.locator('#chatAuthorsNoteText').inputValue(), 'DEFAULT_NOTE', 'Closing discards unsaved fields');
                await page.locator('#chatAuthorsNoteText').fill('BACKDROP_UNSAVED');
                // Selecting text and releasing over the backdrop must not dismiss and discard the edit.
                const textBox = await page.locator('#chatAuthorsNoteText').boundingBox();
                await page.mouse.move(textBox.x + 10, textBox.y + 10);
                await page.mouse.down();
                await page.mouse.move(2, 2, { steps: 4 });
                await page.mouse.up();
                assert.equal(await page.locator('#authorsNoteDialog').isVisible(), true, 'A drag that ends on the backdrop does not dismiss');
                assert.equal(await page.locator('#chatAuthorsNoteText').inputValue(), 'BACKDROP_UNSAVED');
                await page.mouse.click(2, 2);
                await assertClosed(page);
                await page.waitForFunction(() => document.activeElement?.id === 'authorsNoteBtn');

                await openPanel(page, width);
                assert.equal(await page.locator('#chatAuthorsNoteText').inputValue(), 'DEFAULT_NOTE');
                await page.locator('#chatAuthorsNoteText').fill('ESCAPE_UNSAVED');
                await page.keyboard.press('Escape');
                await assertClosed(page);
                await page.waitForFunction(() => document.activeElement?.id === 'authorsNoteBtn');
                assert.equal(await page.evaluate(() => __authorsNoteTest.getActiveConv().authorsNote == null), true);

                await openPanel(page, width);
                await page.locator('#chatAuthorsNoteText').fill('SAVED_NOTE');
                await page.locator('#chatAuthorsNotePosition').selectOption('depth');
                await page.locator('#chatAuthorsNoteDepth').fill('7');
                await page.locator('#chatAuthorsNoteRole').selectOption('user');
                await page.locator('#chatAuthorsNoteInterval').fill('3');
                await page.locator('#authorsNoteSaveBtn').click();
                await assertClosed(page);
                await page.waitForFunction(() => document.activeElement?.id === 'authorsNoteBtn');
                assert.equal(await page.evaluate(() => __authorsNoteTest.save()), true, 'Flush pending save before reload');
                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForApp(page);
                await assertClosed(page);
                await openPanel(page, width);
                assert.equal(await page.locator('#chatAuthorsNoteText').inputValue(), 'SAVED_NOTE');
                assert.equal(await page.locator('#chatAuthorsNoteDepth').inputValue(), '7');
                assert.equal(await page.locator('#chatAuthorsNotePosition').inputValue(), 'depth');
                assert.equal(await page.locator('#chatAuthorsNoteRole').inputValue(), 'user');
                assert.equal(await page.locator('#chatAuthorsNoteInterval').inputValue(), '3');
                await page.locator('#authorsNoteResetBtn').click();
                assert.equal(await page.locator('#authorsNoteDialog').isVisible(), true, 'Reset keeps the panel open');
                assert.equal(await page.locator('#chatAuthorsNoteText').inputValue(), 'DEFAULT_NOTE');
                assert.equal(await page.evaluate(() => Object.hasOwn(__authorsNoteTest.getActiveConv(), 'authorsNote')), false,
                    'Reset immediately removes the conversation override');
                await closeAndCheckFocus(page);
                assert.equal(await page.evaluate(() => __authorsNoteTest.save()), true);
                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForApp(page);
                await assertClosed(page);
                await openPanel(page, width);
                assert.equal(await page.locator('#chatAuthorsNoteText').inputValue(), 'DEFAULT_NOTE', 'Reset persists through reload');
                await closeAndCheckFocus(page);
                // A real background control is usable again after dismissal.
                await page.locator('#sidebarSettingsBtn').click();
                await page.locator('#settingsModal').waitFor({ state: 'visible' });
                await page.locator('#settingsCloseBtn').click();
                await page.locator('#settingsModal').waitFor({ state: 'hidden' });
                scenarios++;
            }
            assert.deepEqual(errors, [], 'No page errors');
            await context.close();
            console.log(`authors-note-dialog-browser: ${mode} ${width}x${viewport.height} light/dark passed`);
        }
    }
    console.log(`authors-note-dialog-browser: ${scenarios} scenarios passed`);
} finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
}

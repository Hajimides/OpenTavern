/**
 * Browser check (UI-08): settings interaction.
 * - Picking a theme applies it immediately but leaves the first-paint cache alone; Discard restores
 *   the saved theme and form, and stays open (marked as saving) until the old values are stored, so
 *   a reload right after keeps them. A save that never finishes closes settings after a time limit.
 * - A click on the backdrop does not close (and so does not save) settings; Done saves.
 * - Clearing all data sits in a danger zone after the other interface settings and needs the
 *   confirmation word; a wrong word deletes nothing.
 * - On a phone, settings is a rounded dialog with margins and all tabs are reachable.
 * - World book "delete all" is disabled when there is nothing to delete.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8808;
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

async function openContext(browser, options) {
    const context = await browser.newContext(options);
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
    return { context, page };
}

async function openSettings(page) {
    await page.locator('#sidebarSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
}

const bodyTheme = (page) => page.evaluate(() => document.body.className);

// Holds IndexedDB commit events back by ms, or forever when ms < 0. A reload undoes it.
const delayIndexedDbCommits = (page, ms) => page.evaluate((ms) => {
    const desc = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
        configurable: true,
        get() { return desc.get.call(this); },
        set(fn) { desc.set.call(this, fn && function(event) { if (ms >= 0) setTimeout(() => fn.call(this, event), ms); }); }
    });
}, ms);
const discardState = (page) => page.evaluate(() => {
    const btn = document.getElementById('settingsDiscardBtn');
    return {
        open: !document.getElementById('settingsModal').classList.contains('hidden'),
        disabled: btn.disabled,
        busy: btn.getAttribute('aria-busy'),
        doneDisabled: document.getElementById('settingsDoneBtn').disabled,
        label: btn.textContent.trim()
    };
});
const savingLabel = '正在保存…';
const discardLabel = '放弃本次修改';

const browser = await chromium.launch({ headless: true });
try {
    {
        const { context, page } = await openContext(browser, { viewport: { width: 1280, height: 800 } });

        // Live preview + discard.
        await openSettings(page);
        await page.locator('[data-settings-tab="interface"]').click();
        const cachedTheme = () => page.evaluate(() => localStorage.getItem('opentavern-ui-theme'));
        const savedThemeCache = await cachedTheme();
        await page.selectOption('#uiTheme', 'new-dark');
        assert.match(await bodyTheme(page), /theme-new-dark/, 'Theme applies as soon as it is picked');
        assert.equal(await cachedTheme(), savedThemeCache, 'A theme preview does not reach the first-paint cache');
        await page.locator('[data-settings-tab="conversation"]').click();
        await page.fill('#systemPrompt', 'Discarded prompt');
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
        assert.match(await bodyTheme(page), /theme-new-light/, 'Discard restores the saved theme');
        await openSettings(page);
        await page.locator('[data-settings-tab="conversation"]').click();
        assert.notEqual(await page.locator('#systemPrompt').inputValue(), 'Discarded prompt', 'Discard does not save form edits');

        // Discard also undoes fields that write to state while typing, including persona text that
        // is saved in the background, while a reload shows the saved (original) values.
        // (Settings is still open from the previous step.)
        await page.locator('[data-settings-tab="memory"]').click();
        const before = await page.evaluate(() => ({
            summaryEnabled: document.getElementById('summaryEnabled').checked,
            summaryTemperature: document.getElementById('summaryTemperature').value
        }));
        await page.evaluate(() => {
            const toggle = document.getElementById('summaryEnabled');
            toggle.checked = !toggle.checked;
            toggle.dispatchEvent(new Event('change', { bubbles: true }));
            const temperature = document.getElementById('summaryTemperature');
            temperature.value = '1.5';
            temperature.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.locator('[data-settings-tab="conversation"]').click();
        const originalName = await page.locator('#userName').inputValue();
        await page.fill('#userName', 'Discarded Persona Name');
        await page.waitForTimeout(1200); // the persona edit is persisted while typing
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
        await openSettings(page);
        await page.locator('[data-settings-tab="memory"]').click();
        assert.deepEqual(await page.evaluate(() => ({
            summaryEnabled: document.getElementById('summaryEnabled').checked,
            summaryTemperature: document.getElementById('summaryTemperature').value
        })), before, 'Discard restores settings that were written while editing');
        await page.locator('[data-settings-tab="conversation"]').click();
        assert.equal(await page.locator('#userName').inputValue(), originalName, 'Discard restores persona text');
        await page.locator('#settingsDoneBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
        await page.waitForTimeout(1200);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
        await openSettings(page);
        await page.locator('[data-settings-tab="conversation"]').click();
        assert.equal(await page.locator('#userName').inputValue(), originalName, 'The discarded persona text is not what was saved');

        // Discard saves the old values at once: a reload right after it, without Done, keeps them.
        const pressedStandard = () => page.locator('#summaryPromptStyleStandard').getAttribute('aria-pressed');
        await page.locator('[data-settings-tab="memory"]').click();
        const styleBefore = await pressedStandard();
        await page.locator(styleBefore === 'true' ? '#summaryPromptStyleRelaxed' : '#summaryPromptStyleStandard').click();
        assert.notEqual(await pressedStandard(), styleBefore, 'Precondition: the summary style changed');
        await page.locator('[data-settings-tab="conversation"]').click();
        await page.fill('#userName', 'Discarded Persona Name');
        await page.waitForTimeout(1200); // the persona edit is persisted while typing
        // Hold each IndexedDB commit back by 300ms so the test does not depend on how fast the disk
        // is: settings must stay open, marked as saving, until the restored snapshot is stored.
        await delayIndexedDbCommits(page, 300);
        await page.locator('#settingsDiscardBtn').click();
        await page.waitForTimeout(100);
        assert.deepEqual(await discardState(page), { open: true, disabled: true, busy: 'true', doneDisabled: true, label: savingLabel },
            'Settings stays open and shows it is saving until Discard has been stored');
        // Reload as soon as it closes.
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
        await openSettings(page);
        await page.locator('[data-settings-tab="conversation"]').click();
        assert.equal(await page.locator('#userName').inputValue(), originalName, 'A reload right after Discard keeps the old persona name');
        await page.locator('[data-settings-tab="memory"]').click();
        assert.equal(await pressedStandard(), styleBefore, 'A reload right after Discard keeps the old summary style');
        await page.locator('[data-settings-tab="conversation"]').click();

        // A save that never finishes does not leave settings stuck open: after the time limit it
        // closes with a warning, and the buttons are usable again next time.
        await page.locator('[data-settings-tab="memory"]').click();
        await page.locator(styleBefore === 'true' ? '#summaryPromptStyleRelaxed' : '#summaryPromptStyleStandard').click();
        await delayIndexedDbCommits(page, -1);
        await page.locator('#settingsDiscardBtn').click();
        await page.waitForTimeout(1000);
        assert.equal((await discardState(page)).open, true, 'Precondition: the stuck save keeps settings open for now');
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 8000 });
        assert.equal(await page.locator('#otToastRegion .ot-toast.is-warning').count(), 1, 'A timed-out Discard save warns before a reload');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
        await openSettings(page);
        assert.deepEqual(await discardState(page), { open: true, disabled: false, busy: null, doneDisabled: false, label: discardLabel }, 'Discard is ready again');
        await page.locator('[data-settings-tab="conversation"]').click();

        // Backdrop click neither closes nor saves.
        await page.fill('#systemPrompt', 'Saved prompt');
        await page.locator('#settingsBackdrop').click({ position: { x: 5, y: 5 }, force: true });
        assert.equal(await page.locator('#settingsModal').isHidden(), false, 'Backdrop click keeps settings open');
        await page.locator('#settingsDoneBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
        await openSettings(page);
        await page.locator('[data-settings-tab="conversation"]').click();
        assert.equal(await page.locator('#systemPrompt').inputValue(), 'Saved prompt', 'Done saves the form');

        // Danger zone: last in the interface tab, and a wrong word deletes nothing.
        await page.locator('[data-settings-tab="interface"]').click();
        const order = await page.evaluate(() => {
            const panels = Array.from(document.querySelectorAll('[data-settings-panel="interface"]'));
            const zone = document.querySelector('.settings-danger-zone');
            return {
                zoneInLastPanel: panels[panels.length - 1].contains(zone),
                clearInZone: zone.contains(document.getElementById('clearOPFSBtn')) && zone.contains(document.getElementById('clearWebLLMBtn')),
                backgroundOutside: !zone.contains(document.getElementById('backgroundImportBtn'))
            };
        });
        assert.deepEqual(order, { zoneInLastPanel: true, clearInZone: true, backgroundOutside: true });
        await page.locator('#clearOPFSBtn').click();
        await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 5000 });
        await page.locator('#appDialogInput').fill('nope');
        await page.locator('#appDialogOkBtn').click();
        await page.locator('#appDialogMessage').getByText(/输入不一致|did not match/).waitFor({ timeout: 5000 });
        await page.locator('#appDialogOkBtn').click();
        assert.equal(page.url().endsWith('/index.html'), true);
        assert.ok(await page.evaluate(() => localStorage.getItem('opentavern_disclaimer_acknowledged_v1')), 'A wrong word must not clear data');
        await page.locator('#settingsDoneBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });

        // World book: delete-all disabled with nothing to delete.
        await page.locator('#tabPublic').click();
        await page.locator('#publicSeriesGrid > *').first().click();
        await page.locator('#publicCardsGrid > *').first().waitFor({ state: 'visible', timeout: 8000 });
        await page.locator('#publicCardsGrid > *').first().click();
        await page.locator('#publicDetailImport').click();
        await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
        await page.locator('#worldBookBtn').click();
        await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
        assert.equal(await page.locator('#wiDeleteAllBtn').isDisabled(), true, 'Delete-all is disabled without entries');
        await context.close();
    }

    {
        const { context, page } = await openContext(browser, { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
        await page.locator('#libraryHamburgerBtn').click();
        await page.locator('#sidebar.open').waitFor({ state: 'attached', timeout: 5000 });
        await page.waitForTimeout(400);
        await openSettings(page);
        // Wait for the actual opening transform: a fixed 300ms can still land on its
        // last frame under load and report a subpixel bottom-edge overflow.
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.waitForFunction(() => document.getAnimations().every((animation) =>
            animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity), null, { timeout: 5000 });
        const box = await page.locator('#settingsDialog').boundingBox();
        assert.ok(box.x >= 12 && box.x + box.width <= 363 && box.y >= 12 && box.y + box.height <= 800,
            `Settings keeps margins on a phone (${JSON.stringify(box)})`);
        assert.equal(await page.locator('#settingsSaveHelp').getAttribute('open'), null, 'Save help starts collapsed');
        for (const tab of ['connection', 'conversation', 'memory', 'extensions', 'interface']) {
            await page.locator(`[data-settings-tab="${tab}"]`).click();
            assert.equal(await page.locator(`[data-settings-tab="${tab}"]`).getAttribute('aria-selected'), 'true', `${tab} tab reachable`);
        }
        const overflow = await page.evaluate(() => {
            const el = document.getElementById('storageUsage');
            return el ? el.scrollWidth - el.clientWidth : 0;
        });
        assert.ok(overflow <= 1, 'Storage usage wraps instead of being clipped');
        await context.close();
    }

    console.log('settings-interaction-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

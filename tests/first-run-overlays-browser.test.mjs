/**
 * Browser check (UI-02): first-run overlays stay out of each other's way.
 * - The disclaimer has no fake close button.
 * - A brand-new user with no data never sees the backup reminder.
 * - Starting a real chat drops the untouched startup "New Chat" placeholder, also after reload,
 *   while a blank chat the user created on purpose is kept.
 * - With data, the reminder is themed, keyboard reachable, below dialogs, and waits for open dialogs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8801;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp'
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

const appUrl = `http://127.0.0.1:${PORT}/index.html`;
const REMINDER_DELAY_MS = 4500;

async function waitForApp(page) {
    await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showOnboardingWizard === 'function', null, { timeout: 20000 });
}

async function convListText(page) {
    return (await page.locator('#convList').innerText().catch(() => '')) || '';
}

// Fresh profile: accept the disclaimer, then import Mika through the wizard's card step
// (which imports the card without starting a chat).
async function firstRunImportingMika(page) {
    const announce = page.locator('#announceModal');
    await announce.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await page.locator('#announceCloseBtn').count(), 0, 'Disclaimer must not show a close button that cannot close it');
    await page.locator('#announceDontShow').check();
    await page.locator('#announceGotItBtn').click();
    await announce.waitFor({ state: 'hidden', timeout: 8000 });

    await page.locator('#onboardingDialog').waitFor({ state: 'visible', timeout: 8000 });
    for (let step = 0; step < 3; step += 1) {
        await page.locator('#onboardingSkipStepBtn').click();
    }
    await page.locator('[data-onboarding-step="3"].is-active').waitFor({ timeout: 4000 });
    const mika = page.locator('#onboardingFeaturedCards [data-card-id="misono_mika"]');
    await mika.waitFor({ state: 'visible', timeout: 4000 });
    await mika.click();
    await page.locator('#onboardingNextBtn').click();
    await page.locator('#onboardingDialog').waitFor({ state: 'hidden', timeout: 20000 });
}

async function openMikaFromMyCards(page) {
    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid').getByText('圣园未花', { exact: false }).first().click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(1500); // let the debounced snapshot write land
}

const browser = await chromium.launch({ headless: true });
try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));

    await waitForApp(page);
    const loadedAt = Date.now();
    await firstRunImportingMika(page);

    const remaining = REMINDER_DELAY_MS + 1500 - (Date.now() - loadedAt);
    if (remaining > 0) await page.waitForTimeout(remaining);
    assert.equal(await page.getByText('建议定期备份你的世界书和对话数据').count(), 0, 'A user who started without data must not get a backup reminder');

    // Start a real chat from My Cards; the startup placeholder must go away.
    assert.match(await convListText(page), /未加载角色/, 'Precondition: startup placeholder conversation is listed');
    await openMikaFromMyCards(page);

    // The chat view filters the sidebar by character, so check the full list in the library after reload.

    // After reload: placeholder stays gone, and the reminder now appears (data exists, never backed up).
    await waitForApp(page);
    await page.waitForFunction(() => /圣园未花/.test((document.getElementById('convList') || {}).innerText || ''), null, { timeout: 10000 });
    const afterReload = await convListText(page);
    assert.doesNotMatch(afterReload, /未加载角色/, 'Placeholder conversation must not come back after reload');
    assert.doesNotMatch(afterReload, /New Chat/, 'Placeholder title must not come back after reload');

    const reminder = page.locator('#backupReminder');
    await reminder.waitFor({ state: 'visible', timeout: REMINDER_DELAY_MS + 5000 });
    const info = await reminder.evaluate((el) => ({
        role: el.getAttribute('role'),
        zIndex: Number(getComputedStyle(el).zIndex),
        controls: Array.from(el.querySelectorAll('#backup-reminder-btn, #backup-reminder-dismiss')).map((c) => c.tagName),
        inlineStyle: el.getAttribute('style') || ''
    }));
    assert.equal(info.role, 'status');
    assert.ok(info.zIndex < 100, `Reminder must sit below modal overlays, got z-index ${info.zIndex}`);
    assert.deepEqual(info.controls, ['BUTTON', 'BUTTON'], 'Both reminder actions must be real buttons');
    assert.equal(info.inlineStyle, '', 'Reminder styling must come from the themed stylesheet');

    await page.locator('#backup-reminder-dismiss').focus();
    await page.keyboard.press('Enter');
    await reminder.waitFor({ state: 'detached', timeout: 3000 });
    assert.ok(await page.evaluate(() => localStorage.getItem('opentavern-last-backup')), 'Dismissing must snooze the reminder');

    // With a dialog open when the timer fires, the reminder waits until the dialog closes.
    await page.evaluate(() => localStorage.removeItem('opentavern-last-backup'));
    await waitForApp(page);
    await page.locator('#sidebarSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.waitForTimeout(REMINDER_DELAY_MS + 2000);
    assert.equal(await page.getByText('建议定期备份你的世界书和对话数据').count(), 0, 'Reminder must not appear while a dialog is open');
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
    await page.locator('#backupReminder').waitFor({ state: 'visible', timeout: 6000 });
    await context.close();

    // A blank chat the user starts on purpose ("start without a character") is not a startup
    // placeholder: it must survive when they later open a character chat, while the automatic
    // placeholder still goes away.
    const blankContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const blankPage = await blankContext.newPage();
    blankPage.on('pageerror', (err) => console.log('[pageerror blank]', err.message));
    await waitForApp(blankPage);
    await firstRunImportingMika(blankPage);
    await blankPage.locator('#newChatBtn').click();
    await blankPage.locator('#newChatNoCharacterBtn').click();
    await blankPage.locator('#chatView').waitFor({ state: 'visible', timeout: 8000 });
    await blankPage.waitForTimeout(1500);
    await waitForApp(blankPage);
    await blankPage.waitForFunction(() => ((document.getElementById('convList') || {}).innerText || '').split('未加载角色').length - 1 === 2, null, { timeout: 10000 });
    await openMikaFromMyCards(blankPage);
    await waitForApp(blankPage);
    await blankPage.waitForFunction(() => /圣园未花/.test((document.getElementById('convList') || {}).innerText || ''), null, { timeout: 10000 });
    const blankList = await convListText(blankPage);
    assert.equal(blankList.split('未加载角色').length - 1, 1, 'Only the automatic placeholder is pruned; the user-created blank chat stays');
    await blankContext.close();
    console.log('first-run-overlays-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

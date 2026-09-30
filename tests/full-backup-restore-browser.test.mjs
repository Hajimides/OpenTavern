/**
 * Full backup restore in the real page:
 * - with the settings panel open and an unsaved preset prompt edit, a restore keeps the page
 *   instead of reloading, and closing the settings panel afterwards does not copy its
 *   out-of-date form back over the restored settings (audit round 6);
 * - an unsent chat message also keeps the page, and is still there afterwards (audit round 10);
 * - with nothing unsaved, the summary asks whether to reload: "Reload now" reloads, "Later"
 *   keeps the page with the restored settings saved.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = process.argv[2] || path.join(root, 'index.html');
const server = http.createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const f = rel === '/index.html' ? html : path.join(root, rel);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
    res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const browser = await chromium.launch();
const backupFile = (model) => ({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    type: 'opentavern-full-export', conversations: [{ id: 'restored-1', title: 'r', messages: [] }],
    settings: { model, apiEndpoint: 'https://restored.example/v1' } })) });

// Each scenario gets a fresh browser context, so storage starts empty.
async function scenario(run) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const nav = { count: 0 };
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) nav.count++; });
    page.on('dialog', (d) => d.accept());
    try {
        const ready = page.waitForEvent('console', { predicate: (m) => m.text().includes('[Storage] Final load state after init'), timeout: 20000 });
        await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof window.showGlassConfirm === 'function');
        await ready;
        for (const id of ['#announceModal', '#onboardingDialog']) {
            if (await page.locator(id).isVisible().catch(() => false)) {
                await page.evaluate((sel) => document.querySelector(sel).classList.add('hidden'), id);
            }
        }
        const openSettings = () => page.evaluate(() => (document.getElementById('sidebarSettingsBtn') || document.getElementById('topSettingsBtn')).click());
        // Closes the page's dialog with OK (or Cancel), returning its text.
        // The restore questions (settings, API Keys) are page dialogs since UI-12; they are answered
        // with OK here, as the native confirm() used to be accepted, before the dialog under test.
        const restoreQuestion = /备份包含设置和预设库|备份中包含 API Key|contains settings and a preset library|contains API Keys/;
        const closeDialog = async (button = 'appDialogOkBtn') => {
            await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 10000 });
            let text = await page.locator('#appDialogMessage').innerText();
            while (restoreQuestion.test(text)) {
                await page.evaluate(() => document.getElementById('appDialogOkBtn').click());
                await page.waitForFunction((previous) => {
                    const modal = document.getElementById('appDialogModal');
                    const message = document.getElementById('appDialogMessage');
                    return !modal.classList.contains('hidden') && message && message.innerText !== previous;
                }, text, { timeout: 10000 });
                text = await page.locator('#appDialogMessage').innerText();
            }
            await page.evaluate((id) => document.getElementById(id).click(), button);
            await page.locator('#appDialogModal.hidden').waitFor({ state: 'attached', timeout: 10000 });
            return text;
        };
        await run({ page, nav, openSettings, closeDialog });
    } finally {
        await context.close();
    }
}

try {
    await scenario(async ({ page, nav, openSettings, closeDialog }) => {
        const startNav = nav.count;
        await openSettings();
        const before = await page.locator('#modelName').inputValue();
        // An unsaved preset prompt edit keeps the page from reloading after the restore.
        await page.evaluate(() => document.getElementById('stPresetAddBtn').click());
        await page.locator('#stPromptEditor:not(.hidden)').waitFor({ state: 'attached', timeout: 5000 });
        await page.evaluate(() => { document.getElementById('stPromptEditorContent').value += ' (unsaved edit)'; });
        await page.setInputFiles('#convImportFile', backupFile('restored-model-xyz'));
        const summary = await closeDialog();
        assert.match(summary, /未自动刷新|not reloaded/, 'the summary says why the page was kept');
        await page.waitForTimeout(500);
        assert.equal(nav.count, startNav, 'no reload while the prompt editor is open');

        await page.evaluate(() => document.getElementById('settingsCloseBtn').click());
        await page.waitForTimeout(300);
        assert.match(await closeDialog(), /被备份恢复更改|backup restore changed the settings/, 'closing tells the user the form was out of date');
        await openSettings();
        const after = await page.locator('#modelName').inputValue();
        assert.notEqual(before, 'restored-model-xyz');
        assert.equal(after, 'restored-model-xyz', 'closing the stale settings form did not undo the restore');
    });

    // Audit round 10 P1: an unsent chat message keeps the page, and is still there afterwards.
    await scenario(async ({ page, nav, openSettings, closeDialog }) => {
        const startNav = nav.count;
        await page.evaluate(() => { document.getElementById('messageInput').value = 'UNSENT DRAFT TO KEEP'; });
        await openSettings();
        await page.setInputFiles('#convImportFile', backupFile('restored-model-draft'));
        assert.match(await closeDialog(), /未自动刷新|not reloaded/);
        await page.waitForTimeout(800);
        assert.equal(nav.count, startNav, 'no reload while a chat message is unsent');
        assert.equal(await page.locator('#messageInput').inputValue(), 'UNSENT DRAFT TO KEEP');
    });

    // Nothing unsaved: the summary asks whether to reload, and "Reload now" does.
    await scenario(async ({ page, nav, openSettings, closeDialog }) => {
        const startNav = nav.count;
        await openSettings();
        await page.setInputFiles('#convImportFile', backupFile('restored-model-reload'));
        const question = await closeDialog('appDialogOkBtn');
        assert.match(question, /现在重新加载吗|Reload now\?/, 'the summary asks before reloading');
        assert.doesNotMatch(question, /未自动刷新|not reloaded/);
        await page.waitForFunction(() => document.readyState === 'complete');
        await page.waitForTimeout(800);
        assert.ok(nav.count > startNav, 'the page reloaded');
    });

    // "Later" keeps the page; the restored settings are saved and shown in the settings panel.
    await scenario(async ({ page, nav, openSettings, closeDialog }) => {
        const startNav = nav.count;
        await openSettings();
        await page.setInputFiles('#convImportFile', backupFile('restored-model-later'));
        assert.match(await closeDialog('appDialogCancelBtn'), /现在重新加载吗|Reload now\?/);
        await page.waitForTimeout(800);
        assert.equal(nav.count, startNav, 'no reload after "Later"');
        await page.evaluate(() => document.getElementById('settingsCloseBtn').click());
        await page.waitForTimeout(300);
        // The panel was filled before the restore, so closing it says so and writes nothing back.
        assert.match(await closeDialog(), /被备份恢复更改|backup restore changed the settings/);
        await openSettings();
        assert.equal(await page.locator('#modelName').inputValue(), 'restored-model-later');
    });
    console.log('full-backup-restore-browser: all assertions passed');
} finally {
    await browser.close();
    server.close();
}

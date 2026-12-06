/**
 * Browser verification for opt-in context length limit (default unlimited, free positive integer input),
 * hidden context bar when unlimited, auto-summarize default off, and legacy snapshot compatibility.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
    const rel = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    const file = path.join(root, decodeURIComponent(rel));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function makeMessages(count) {
    return Array.from({ length: count }, (_, i) => ({
        id: `m-${i + 1}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `TURN-${i + 1}-CONTENT`,
        ...(i % 2 === 0 ? { activeUserVersion: 0 } : { stage: 'main', activeResponseVersion: 0 })
    }));
}

function buildSnapshot(settingsOverrides, messageCount = 60) {
    return {
        lastSaved: Date.now(),
        stateSchemaVersion: 4,
        messageHistoryVersion: 3,
        settings: {
            lang: 'zh-CN',
            userName: 'User',
            apiEndpoint: 'https://ctx.example.test/v1/chat/completions',
            apiKey: 'sk-ctx-test',
            saveApiKey: true,
            model: 'ctx-fixture',
            streamEnabled: false,
            twoStageEnabled: false,
            requestCotEnabled: false,
            inferenceBackend: 'remote-api',
            startupView: 'last-chat',
            ...settingsOverrides
        },
        conversationOrder: ['long-chat'],
        activeConvId: 'long-chat',
        worldBookOrder: [],
        worldBooks: {},
        characters: { ada: { name: 'Ada', description: 'Fixture card' } },
        charactersMigrated: true,
        conversations: {
            'long-chat': {
                id: 'long-chat',
                title: 'Long Chat',
                titleCustom: true,
                schemaVersion: 2,
                character: { name: 'Ada', description: 'Fixture card' },
                messages: makeMessages(messageCount),
                summaries: [],
                worldBookIds: [],
                stLocalVars: {}
            }
        }
    };
}

async function dismissStartup(page) {
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) await page.locator('#announceGotItBtn').click();
    const onboarding = page.locator('#onboardingDialog');
    if (await onboarding.isVisible().catch(() => false)) await page.locator('#onboardingSkipAllBtn').click();
    const dialog = page.locator('#appDialogModal');
    if (await dialog.isVisible().catch(() => false)) await page.locator('#appDialogOkBtn').click();
}

async function openSettings(page, tab) {
    const topBtn = page.locator('#topSettingsBtn');
    if (await topBtn.isVisible().catch(() => false)) {
        await topBtn.click();
    } else {
        await page.locator('#sidebarSettingsBtn').click();
    }
    await page.locator('#settingsModal:not(.hidden)').waitFor();
    if (tab) await page.locator(`[data-settings-tab="${tab}"]`).click();
}

async function saveSettings(page) {
    await page.locator('#settingsDoneBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden' });
}

async function readPreviewDiagnostics(page) {
    await page.evaluate(() => document.getElementById('viewPromptBtn').click());
    await page.locator('#promptViewerModal:not(.hidden)').waitFor();
    const diag = page.locator('#promptViewerDiagnostics');
    if (await diag.evaluate(el => el.classList.contains('hidden'))) {
        await page.locator('#promptViewerDiagnosticsToggle').click();
    }
    const text = await diag.textContent();
    const body = await page.locator('#promptViewerContent').textContent();
    await page.locator('#promptViewerCloseBtn').click();
    await page.locator('#promptViewerModal').waitFor({ state: 'hidden' });
    return { diag: text || '', body: body || '' };
}

async function bootFresh(browser) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
    await dismissStartup(page);
    return { context, page, errors };
}

async function bootWithSnapshot(browser, snapshot) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    const requests = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.route('https://ctx.example.test/**', async route => {
        const req = route.request();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
            return;
        }
        requests.push(req.postDataJSON());
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok reply' }, finish_reason: 'stop' }] })
        });
    });
    await page.addInitScript((raw) => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
        localStorage.setItem('opentavern-data-v1', raw);
    }, JSON.stringify(snapshot));
    await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function');
    await page.evaluate(async (data) => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        try {
            await new Promise((resolve, reject) => {
                const tx = db.transaction('snapshots', 'readwrite');
                tx.oncomplete = resolve;
                tx.onerror = () => reject(tx.error);
                tx.objectStore('snapshots').put({ data, lastSaved: data.lastSaved }, 'main');
            });
        } finally {
            db.close();
        }
    }, snapshot);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'), null, { timeout: 20000 });
    await dismissStartup(page);
    return { context, page, errors, requests };
}

const browser = await chromium.launch({ headless: true });
try {
    // 1. Fresh install defaults
    {
        const { context, page, errors } = await bootFresh(browser);
        await openSettings(page, 'conversation');
        assert.equal(await page.locator('#contextLengthLimitEnabled').isChecked(), false, 'context limit is off by default');
        assert.equal(await page.locator('#contextLengthDetails').isHidden(), true, 'context length input is collapsed by default');
        assert.equal(await page.locator('#contextLength').inputValue(), '20', 'default stored context length is 20');
        await page.locator('[data-settings-tab="memory"]').click();
        assert.equal(await page.locator('#summaryEnabled').isChecked(), false, 'auto-summarize is off by default');
        assert.equal(await page.locator('#summaryThresholdWarning').isHidden(), true, 'threshold warning is hidden when unlimited');

        // Verify enabling limit expands input and Discard rolls back
        await page.locator('[data-settings-tab="conversation"]').click();
        await page.locator('#contextLengthLimitEnabled').check({ force: true });
        assert.equal(await page.locator('#contextLengthDetails').isVisible(), true, 'context length input expands when enabled');
        await page.locator('#contextLength').fill('150');
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden' });

        await openSettings(page, 'conversation');
        assert.equal(await page.locator('#contextLengthLimitEnabled').isChecked(), false, 'discard restores limit switch');
        assert.equal(await page.locator('#contextLengthDetails').isHidden(), true, 'discard re-hides input region');
        assert.equal(await page.locator('#contextLength').inputValue(), '20', 'discard restores context length value');
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden' });
        assert.deepEqual(errors, []);
        await context.close();
    }

    // 2. Unlimited mode (>50 messages), free numeric input (>50), #tokenInfo visibility, warning & validation
    {
        const { context, page, errors, requests } = await bootWithSnapshot(browser, buildSnapshot({}, 100));
        await page.locator('#chatView:not(.hidden)').waitFor();
        assert.equal(await page.locator('#tokenInfo').isHidden(), true, 'context bar stays hidden in unlimited mode');

        const unlimitedPreview = await readPreviewDiagnostics(page);
        assert.match(unlimitedPreview.diag, /100\/100 条进入请求，不限制/);
        assert.match(unlimitedPreview.body, /TURN-1-CONTENT/);
        assert.match(unlimitedPreview.body, /TURN-100-CONTENT/);

        // Actual outgoing request sends all 100 previous messages + new user message (101 history messages)
        await page.locator('#messageInput').fill('TURN-101-SEND');
        const replyWait = page.waitForResponse(r => r.url().includes('ctx.example.test') && r.request().method() === 'POST');
        await page.locator('#sendBtn').click();
        await replyWait;
        assert.equal(requests.length, 1);
        const sentHistory = requests[0].messages.filter(m => m.role === 'user' || m.role === 'assistant');
        assert.equal(sentHistory.length, 101, 'unlimited mode sends every history message without 50-message cap');
        assert.ok(sentHistory.some(m => String(m.content).includes('TURN-1-CONTENT')));
        await page.waitForFunction(() => document.getElementById('messagesContainer')?.textContent?.includes('ok reply'));

        // Enable limit and enter value > 50 (e.g. 80)
        await openSettings(page, 'conversation');
        await page.locator('#contextLengthLimitEnabled').check({ force: true });
        await page.locator('#contextLengthDetails:not(.hidden)').waitFor();
        await page.locator('#contextLength').fill('80');
        await saveSettings(page);

        assert.equal(await page.locator('#tokenInfo').isVisible(), true, 'context bar appears when limit is enabled');
        assert.equal(await page.locator('#tokenCount').innerText(), '80');
        assert.match(await page.locator('#tokenMax').innerText(), /max 80/);

        const limitedPreview = await readPreviewDiagnostics(page);
        assert.match(limitedPreview.diag, /80\/102 条进入请求，上限 80 条/);
        assert.doesNotMatch(limitedPreview.body, /TURN-1-CONTENT/);
        assert.match(limitedPreview.body, /TURN-100-CONTENT/);

        // Reload persists contextLengthLimitEnabled=true and contextLength=80
        await page.waitForTimeout(700);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => typeof window.showGlassConfirm === 'function');
        await dismissStartup(page);
        await page.locator('#chatView:not(.hidden)').waitFor();
        assert.equal(await page.locator('#tokenInfo').isVisible(), true, 'context bar remains visible after reload');
        assert.match(await page.locator('#tokenMax').innerText(), /max 80/);

        // Invalid numeric values safely fall back to previous valid value (80)
        await openSettings(page, 'conversation');
        assert.equal(await page.locator('#contextLength').inputValue(), '80');
        await page.locator('#contextLength').fill('0');
        await page.locator('#contextLength').dispatchEvent('change');
        assert.equal(await page.locator('#contextLength').inputValue(), '80', '0 falls back to previous valid value');
        await page.locator('#contextLength').fill('-5');
        await saveSettings(page);
        await openSettings(page, 'conversation');
        assert.equal(await page.locator('#contextLength').inputValue(), '80', 'negative value does not corrupt saved value');

        // Summary threshold warning appears only when limit is enabled AND threshold > contextLength
        await page.locator('#contextLength').fill('5');
        await page.locator('[data-settings-tab="memory"]').click();
        assert.equal(await page.locator('#summaryThresholdWarning').isVisible(), true, 'warning shows when threshold (12) > limit (5)');
        await page.locator('[data-settings-tab="conversation"]').click();
        await page.locator('#contextLengthLimitEnabled').uncheck({ force: true });
        await page.locator('[data-settings-tab="memory"]').click();
        assert.equal(await page.locator('#summaryThresholdWarning').isHidden(), true, 'warning hides immediately when limit is turned off');
        await saveSettings(page);

        assert.equal(await page.locator('#tokenInfo').isHidden(), true, 'context bar hides again when limit is disabled');
        assert.deepEqual(errors, []);
        await context.close();
    }

    // 3. Legacy snapshot compatibility: missing contextLengthLimitEnabled -> unlimited, existing summaryEnabled: true preserved
    {
        const legacySnapshot = buildSnapshot({ contextLength: 35, summaryEnabled: true }, 60);
        const { context, page, errors } = await bootWithSnapshot(browser, legacySnapshot);
        await page.locator('#chatView:not(.hidden)').waitFor();
        assert.equal(await page.locator('#tokenInfo').isHidden(), true, 'legacy snapshot enters unlimited mode by default');
        const diag = await readPreviewDiagnostics(page);
        assert.match(diag.diag, /60\/60 条进入请求，不限制/);

        await openSettings(page, 'conversation');
        assert.equal(await page.locator('#contextLengthLimitEnabled').isChecked(), false, 'legacy snapshot has limit unchecked');
        await page.locator('#contextLengthLimitEnabled').check({ force: true });
        assert.equal(await page.locator('#contextLength').inputValue(), '35', 'legacy contextLength value is preserved when re-enabled');
        await page.locator('[data-settings-tab="memory"]').click();
        assert.equal(await page.locator('#summaryEnabled').isChecked(), true, 'legacy explicit summaryEnabled=true is preserved');
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden' });
        assert.deepEqual(errors, []);
        await context.close();
    }

    // 4. Legacy snapshot without summaryEnabled field -> both default off
    {
        const legacyNoSummary = buildSnapshot({ contextLength: 35 }, 10);
        const { context, page, errors } = await bootWithSnapshot(browser, legacyNoSummary);
        await openSettings(page, 'conversation');
        assert.equal(await page.locator('#contextLengthLimitEnabled').isChecked(), false);
        await page.locator('[data-settings-tab="memory"]').click();
        assert.equal(await page.locator('#summaryEnabled').isChecked(), false, 'missing summaryEnabled defaults to false');
        await page.locator('#settingsDiscardBtn').click();
        await page.locator('#settingsModal').waitFor({ state: 'hidden' });
        assert.deepEqual(errors, []);
        await context.close();
    }

    console.log('context-limit-and-summary-defaults-browser: passed');
} finally {
    await browser.close();
    server.close();
}

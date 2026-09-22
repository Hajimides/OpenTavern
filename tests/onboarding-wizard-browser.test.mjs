/**
 * Browser check: after the disclaimer, a skippable first-run wizard
 * configures API, persona, roleplay prompt, and featured cards.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8788;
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

function appUrl() {
    return `http://127.0.0.1:${PORT}/index.html`;
}

async function waitForApp(page) {
    await page.goto(appUrl(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showOnboardingWizard === 'function', null, { timeout: 20000 });
}

async function acceptDisclaimer(page) {
    const announce = page.locator('#announceModal');
    await announce.waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#announceDontShow').check();
    await page.locator('#announceGotItBtn').click();
    await announce.waitFor({ state: 'hidden', timeout: 8000 });
}

const browser = await chromium.launch({ headless: true });
try {
    const skipPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    skipPage.on('pageerror', (err) => console.log('[pageerror skip]', err.message));
    await waitForApp(skipPage);

    assert.equal(await skipPage.locator('#onboardingDialog').isVisible().catch(() => false), false, 'Onboarding must wait until the disclaimer is accepted');
    await acceptDisclaimer(skipPage);
    await skipPage.locator('#onboardingDialog').waitFor({ state: 'visible', timeout: 8000 });
    assert.ok(await skipPage.locator('[data-onboarding-step="0"].is-active').isVisible(), 'Wizard starts at API setup');

    await skipPage.locator('#onboardingSkipAllBtn').click();
    await skipPage.locator('#onboardingDialog').waitFor({ state: 'hidden', timeout: 8000 });
    const skipped = await skipPage.evaluate(() => localStorage.getItem('opentavern_onboarding_completed_v1'));
    assert.equal(skipped, '1', 'Skip all must persist completion');
    await skipPage.close();

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (err) => console.log('[pageerror flow]', err.message));
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
    });
    await waitForApp(page);
    await page.locator('#onboardingDialog').waitFor({ state: 'visible', timeout: 8000 });

    await page.route('**/models', async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
                data: [
                    { id: 'deepseek-chat' },
                    { id: 'deepseek-reasoner' },
                    { id: 'deepseek-v4-flash' }
                ]
            })
        });
    });
    await page.locator('#onboardingMimoBtn').click();
    assert.equal(await page.locator('#onboardingApiEndpoint').inputValue(), 'https://api.xiaomimimo.com/v1');
    assert.equal(await page.locator('#onboardingModelName').inputValue(), 'mimo-v2.6-flash');
    await page.locator('#onboardingZhipuBtn').click();
    assert.equal(await page.locator('#onboardingApiEndpoint').inputValue(), 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
    assert.equal(await page.locator('#onboardingModelName').inputValue(), 'glm-4.7-flash');
    await page.locator('#onboardingDeepseekBtn').click();
    assert.equal(await page.locator('#onboardingApiEndpoint').inputValue(), 'https://api.deepseek.com');
    assert.equal(await page.locator('#onboardingModelName').inputValue(), 'deepseek-v4-flash');
    await page.fill('#onboardingApiKey', 'sk-test-onboarding');
    await page.locator('#onboardingSaveApiKey').check();
    await page.locator('#onboardingApiConnectBtn').click();
    await page.waitForFunction(() => {
        const select = document.getElementById('onboardingModelSelect');
        return select && select.options && select.options.length > 2;
    }, null, { timeout: 10000 });
    assert.ok(
        await page.locator('#onboardingModelSelect option[value="deepseek-reasoner"]').count(),
        'Connected model list must include fetched IDs'
    );
    await page.selectOption('#onboardingModelSelect', 'deepseek-reasoner');
    assert.equal(await page.locator('#onboardingModelName').inputValue(), 'deepseek-reasoner');
    await page.locator('#onboardingNextBtn').click();

    await page.locator('[data-onboarding-step="1"].is-active').waitFor({ timeout: 4000 });
    await page.fill('#onboardingUserTitle', '测试线');
    await page.fill('#onboardingUserName', '测试员');
    await page.fill('#onboardingUserDescription', '来自引导的用户设定');
    await page.locator('#onboardingNextBtn').click();

    await page.locator('[data-onboarding-step="2"].is-active').waitFor({ timeout: 4000 });
    assert.equal(await page.locator('#onboardingPromptYesBtn').getAttribute('aria-pressed'), 'true');
    await page.locator('#onboardingPromptYesBtn').click();
    await page.locator('#onboardingPromptFeedback:not(.hidden)').waitFor({ timeout: 4000 });
    assert.match(await page.locator('#onboardingPromptFeedback').innerText(), /已填入角色扮演提示词/);
    assert.equal(
        await page.locator('#onboardingPromptYesBtn').evaluate((el) => el.classList.contains('is-confirmed')),
        true
    );
    await page.locator('#onboardingPromptNoBtn').click();
    assert.match(await page.locator('#onboardingPromptFeedback').innerText(), /已选择暂不填入/);
    await page.locator('#onboardingPromptYesBtn').click();
    assert.match(await page.locator('#onboardingPromptFeedback').innerText(), /已填入角色扮演提示词/);
    await page.locator('#onboardingNextBtn').click();

    await page.locator('[data-onboarding-step="3"].is-active').waitFor({ timeout: 4000 });
    const mika = page.locator('#onboardingFeaturedCards [data-card-id="misono_mika"]');
    const ema = page.locator('#onboardingFeaturedCards [data-card-id="sakuraba_ema"]');
    await mika.waitFor({ state: 'visible', timeout: 4000 });
    await ema.waitFor({ state: 'visible', timeout: 4000 });
    await mika.click();
    assert.equal(await mika.getAttribute('aria-pressed'), 'true');
    await page.locator('#onboardingNextBtn').click();

    await page.locator('#onboardingDialog').waitFor({ state: 'hidden', timeout: 20000 });
    const done = await page.evaluate(() => localStorage.getItem('opentavern_onboarding_completed_v1'));
    assert.equal(done, '1');

    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid').getByText('圣园未花', { exact: false }).first().waitFor({ state: 'visible', timeout: 8000 });

    await page.locator('#sidebarSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    assert.equal(await page.locator('#apiEndpoint').inputValue(), 'https://api.deepseek.com');
    assert.equal(await page.locator('#apiKey').inputValue(), 'sk-test-onboarding');
    assert.equal(await page.locator('#saveApiKey').isChecked(), true);
    assert.equal(await page.locator('#modelName').inputValue(), 'deepseek-reasoner');
    assert.equal(await page.locator('#modelSelect').inputValue(), 'deepseek-reasoner');

    await page.locator('[data-settings-tab="conversation"]').click();
    assert.equal(await page.locator('#userName').inputValue(), '测试员');
    assert.equal(await page.locator('#userDescription').inputValue(), '来自引导的用户设定');
    const prompt = await page.locator('#systemPrompt').inputValue();
    assert.match(prompt, /沉浸式创意叙事与角色扮演引擎/, 'Prepared roleplay prompt must be written');

    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
    await page.locator('#sidebarSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('[data-settings-tab="interface"]').click();
    await page.locator('#onboardingReplayBtn').click();
    await page.locator('#onboardingDialog').waitFor({ state: 'visible', timeout: 8000 });
    assert.ok(await page.locator('[data-onboarding-step="0"].is-active').isVisible(), 'Replay restarts at API setup');
    await page.locator('#onboardingSkipStepBtn').click();
    await page.locator('[data-onboarding-step="1"].is-active').waitFor({ timeout: 4000 });
    await page.locator('#onboardingSkipAllBtn').click();
    await page.locator('#onboardingDialog').waitFor({ state: 'hidden', timeout: 8000 });

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', (err) => console.log('[pageerror mobile]', err.message));
    await mobile.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
    });
    await waitForApp(mobile);
    await mobile.locator('#onboardingDialog').waitFor({ state: 'visible', timeout: 8000 });
    const nextBox = await mobile.locator('#onboardingNextBtn').boundingBox();
    assert.ok(nextBox, 'Next button must render on a phone viewport');
    assert.ok(nextBox.y + nextBox.height <= 844, 'Next button must stay on screen');
    const insets = await mobile.evaluate(() => {
        const dialog = document.getElementById('onboardingDialog');
        const panel = dialog && dialog.querySelector('.onboarding-panel');
        const title = document.getElementById('onboardingTitle');
        const skip = document.getElementById('onboardingSkipAllBtn');
        const desc = document.querySelector('[data-onboarding-step="0"].is-active p');
        const dialogBox = dialog && dialog.getBoundingClientRect();
        const panelBox = panel && panel.getBoundingClientRect();
        const titleBox = title && title.getBoundingClientRect();
        const skipBox = skip && skip.getBoundingClientRect();
        const descBox = desc && desc.getBoundingClientRect();
        return {
            dialogLeft: dialogBox ? dialogBox.left : 0,
            dialogRight: dialogBox ? 390 - dialogBox.right : 0,
            panelPadLeft: panelBox && titleBox ? titleBox.left - panelBox.left : 0,
            panelPadRight: panelBox && skipBox ? panelBox.right - skipBox.right : 0,
            titleLeft: titleBox ? titleBox.left : 0,
            descLeft: descBox ? descBox.left : 0
        };
    });
    assert.ok(insets.dialogLeft >= 14, 'Dialog must leave space from the left screen edge');
    assert.ok(insets.dialogRight >= 14, 'Dialog must leave space from the right screen edge');
    assert.ok(insets.panelPadLeft >= 18, 'Title must not hug the panel edge');
    assert.ok(insets.panelPadRight >= 18, 'Skip action must not hug the panel edge');
    assert.ok(insets.titleLeft >= 32, 'Title must sit inward from the screen edge');
    assert.ok(insets.descLeft >= 32, 'Body text must sit inward from the screen edge');
    await mobile.locator('#onboardingSkipAllBtn').click();
    await mobile.locator('#onboardingDialog').waitFor({ state: 'hidden', timeout: 8000 });
    await mobile.close();

    console.log('onboarding-wizard-browser: ok');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

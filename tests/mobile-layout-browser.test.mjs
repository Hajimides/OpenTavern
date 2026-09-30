import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { auditMobileLayout } from './helpers/mobile-layout-audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'tmp', 'mobile-layout');
fs.mkdirSync(out, { recursive: true });
const beforeSource = process.env.OT_MOBILE_LAYOUT_REF
    ? execFileSync('git', ['show', `${process.env.OT_MOBILE_LAYOUT_REF}:index.html`], { cwd: root, maxBuffer: 10 * 1024 * 1024 })
    : null;
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end(); return;
    }
    const ext = path.extname(file);
    res.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript' })[ext] || 'application/octet-stream');
    res.end(beforeSource && file === path.join(root, 'index.html') ? beforeSource : fs.readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const metrics = [];
const settle = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
// Opening animations and transitions (dialog fade-in, drawer slide) must finish before measuring;
// a fixed pause was not always enough on slower CI runners. Endless animations are ignored.
const settleMotion = (page) => page.waitForFunction(() => document.getAnimations().every((animation) =>
    animation.playState !== 'running' || (animation.effect && animation.effect.getComputedTiming().iterations === Infinity)), null, { timeout: 5000 });
const checkLayout = async (page, label) => assert.deepEqual(await page.evaluate(auditMobileLayout), [], label);
try {
    for (const viewport of [{ width: 375, height: 812 }, { width: 390, height: 844 }, { width: 430, height: 820 }, { width: 320, height: 640 }, { width: 667, height: 375 }]) {
        const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
        await context.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern-last-backup', String(Date.now()));
        });
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]'));
        await page.locator('#importFileInput').setInputFiles({ name: 'layout.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
            spec: 'chara_card_v2', spec_version: '2.0', data: { name: '樱羽艾玛（很长的角色名称与英文 Sakura Ema）', first_mes: '用于检查手机排版的正文。'.repeat(35), alternate_greetings: ['第二个开场白。', '第三个开场白。'], tags: ['test'] }
        })) });
        await page.locator('#appDialogOkBtn').waitFor({ state: 'visible' });
        await page.locator('#appDialogOkBtn').click();
        await page.locator('#myCardsGrid .group').filter({ hasText: '樱羽艾玛' }).first().click();
        await page.locator('#chatView').waitFor({ state: 'visible' });
        for (const theme of ['classic', 'new-light', 'new-dark', 'momotalk']) {
            for (const lang of ['zh-CN', 'en']) {
                await page.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
                await page.locator('[data-settings-tab="interface"]').click();
                await page.selectOption('#uiTheme', theme);
                await page.locator(`#settingsLanguageSwitcher .lang-btn[data-lang="${lang}"]`).click();
                await page.locator('#settingsDoneBtn').click();
                await page.evaluate((lang) => {
                    document.getElementById('chatTitle').textContent = lang === 'en'
                        ? 'Sakura Ema with a very long English character name'
                        : '樱羽艾玛（很长的角色名称与英文 Sakura Ema）';
                }, lang);
                await settle(page);
                const label = `${viewport.width}x${viewport.height}/${theme}/${lang}`;
                await checkLayout(page, label);
                await page.evaluate(() => { const el = document.getElementById('messagesContainer'); el.scrollTop = el.scrollHeight; });
                await checkLayout(page, label + '/scrolled');
                assert.equal(await page.locator('.msg-actions').first().evaluate((el) => getComputedStyle(el).opacity), '1');
                await page.locator('.msg-actions [data-action="greeting-next"]').first().tap();
                assert.match(await page.locator('.msg-swipe-count').first().innerText(), /2\s*\/\s*3/);
                await page.locator('.msg-actions [data-action="greeting-prev"]').first().tap();
                await page.locator('#hamburgerBtn').tap();
                await page.waitForTimeout(320);
                await settleMotion(page);
                await checkLayout(page, label + '/sidebar');
                for (const [selector, size] of [['#charEditBtn', 24], ['#charExportBtn', 24], ['#charRemoveBtn', 24], ['.conv-rename-btn', 20]]) {
                    const box = await page.locator(selector).first().boundingBox();
                    assert.ok(Math.abs(box.width - size) <= 1 && Math.abs(box.height - size) <= 1, `${label} ${selector} ${JSON.stringify(box)}`);
                }
                const sidebarOverflow = await page.locator('#sidebar').evaluate((el) => el.scrollWidth - el.clientWidth);
                assert.ok(sidebarOverflow <= 1, label + '/sidebar overflow');
                if (viewport.width === 430 && lang === 'zh-CN') await page.screenshot({ path: path.join(out, `${theme}-sidebar.png`) });
                await page.locator('#sidebarSettingsBtn').tap();
                await page.waitForTimeout(300);
                await settleMotion(page);
                await checkLayout(page, label + '/settings');
                assert.equal(await page.locator('#settingsSaveHelp').getAttribute('open'), null, 'Save explanation starts collapsed');
                await page.locator('#settingsSaveHelp summary').tap();
                await checkLayout(page, label + '/expanded-help');
                await page.locator('#settingsSaveHelp summary').tap();
                for (const tab of ['connection', 'conversation', 'memory', 'extensions', 'interface']) {
                    await page.locator(`[data-settings-tab="${tab}"]`).tap();
                    await checkLayout(page, label + '/' + tab);
                    const overflow = await page.locator('#settingsContent').evaluate((el) => el.scrollWidth - el.clientWidth);
                    if (overflow > 1) {
                        await page.screenshot({ path: path.join(out, 'overflow.png') });
                        const offenders = await page.locator('#settingsContent').evaluate((el) => Array.from(el.querySelectorAll('*'))
                            .filter((child) => child.getBoundingClientRect().width && child.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)
                            .map((child) => ({ id: child.id, class: child.className, width: child.getBoundingClientRect().width, text: child.textContent.slice(0, 30) })).slice(0, 15));
                        assert.fail(label + '/' + tab + ' horizontal overflow ' + overflow + ': ' + JSON.stringify(offenders));
                    }
                }
                await page.locator('[data-settings-tab="connection"]').tap();
                assert.ok(await page.locator('#settingsContent').evaluate((el) => el.scrollHeight > el.clientHeight), 'Settings body can scroll');
                if (viewport.width === 430 && lang === 'zh-CN') await page.screenshot({ path: path.join(out, `${theme}-settings.png`) });
                await page.locator('#settingsDiscardBtn').tap();
                await page.locator('#settingsModal').waitFor({ state: 'hidden' });
                await page.keyboard.press('Escape'); // close the drawer if it stayed open
                await page.waitForTimeout(320);
                await settleMotion(page);
                await checkLayout(page, label + '/closed');
                if (viewport.width === 430 && lang === 'zh-CN') await page.screenshot({ path: path.join(out, `${theme}-chat.png`) });
            }
        }
        // A configured API removes the hint and its reserved space. No request is sent.
        const disconnectedHeight = await page.locator('.ot-composer').evaluate((el) => el.getBoundingClientRect().height);
        await page.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
        await page.locator('[data-settings-tab="connection"]').click();
        await page.locator('#apiKey').fill('synthetic-test-key');
        await page.locator('#settingsDoneBtn').click();
        assert.equal(await page.locator('#apiSetupHint').isHidden(), true);
        const connectedHeight = await page.locator('.ot-composer').evaluate((el) => el.getBoundingClientRect().height);
        assert.ok(connectedHeight < disconnectedHeight - 30, 'Hidden API hint reserves no space');
        await page.locator('#messageInput').fill('布局检查');
        await checkLayout(page, 'configured API');
        // Resize models toolbar/orientation changes; a visualViewport stub models an IME inset.
        // This verifies host layout, not native iOS keyboard behavior.
        for (const height of [viewport.height - 60, viewport.height]) {
            await page.setViewportSize({ width: viewport.width, height });
            await settle(page);
            await checkLayout(page, 'viewport resize');
        }
        await page.evaluate(() => {
            window.__layoutVisualViewport = window.visualViewport;
            Object.defineProperty(window, 'visualViewport', { configurable: true, value: { height: Math.min(innerHeight - 120, 430), offsetTop: 0, offsetLeft: 0 } });
            window.dispatchEvent(new Event('resize'));
        });
        assert.equal(await page.locator('html').evaluate((el) => el.classList.contains('keyboard-open')), true);
        await checkLayout(page, 'simulated keyboard');
        await page.locator('#messageInput').blur();
        await page.evaluate(() => { Object.defineProperty(window, 'visualViewport', { configurable: true, value: window.__layoutVisualViewport }); window.dispatchEvent(new Event('resize')); });
        await checkLayout(page, 'keyboard closed');
        await page.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
        await page.locator('[data-settings-tab="connection"]').click();
        await page.waitForTimeout(300);
        await settleMotion(page);
        await page.locator('#apiEndpoint').focus();
        await page.evaluate(() => {
            Object.defineProperty(window, 'visualViewport', { configurable: true, value: { height: Math.min(innerHeight - 120, 430), offsetTop: 0, offsetLeft: 0 } });
            window.dispatchEvent(new Event('resize'));
        });
        await checkLayout(page, 'settings with simulated keyboard');
        await page.locator('#apiEndpoint').blur();
        await page.evaluate(() => { Object.defineProperty(window, 'visualViewport', { configurable: true, value: window.__layoutVisualViewport }); window.dispatchEvent(new Event('resize')); });
        await page.evaluate(() => {
            document.documentElement.style.setProperty('--safe-top', '20px');
            document.documentElement.style.setProperty('--safe-bottom', '16px');
        });
        await checkLayout(page, 'settings safe-area insets');
        await page.locator('#settingsDiscardBtn').tap();
        await page.evaluate(() => { document.documentElement.style.removeProperty('--safe-top'); document.documentElement.style.removeProperty('--safe-bottom'); });
        metrics.push(await page.evaluate(() => ({ width: innerWidth, header: document.getElementById('chatTopBar').getBoundingClientRect().height, actions: document.querySelector('.msg-actions').getBoundingClientRect().height })));
        await context.close();
        console.log(`mobile-layout-browser: ${viewport.width}x${viewport.height} passed`);
    }
    fs.writeFileSync(path.join(out, 'metrics.json'), JSON.stringify(metrics, null, 2) + '\n');
    console.log('mobile-layout-browser: ok (5 viewports x 4 themes x 2 languages; configured API, viewport resize, simulated IME and safe areas)');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

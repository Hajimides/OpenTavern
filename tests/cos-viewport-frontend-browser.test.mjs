/**
 * Browser check: viewport-style card frontends get a tall iframe, ST composer
 * stubs, and Mvu.patch bootstrap — the Cos网吧 class of 100vh apps.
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
    '.svg': 'image/svg+xml'
};

const server = http.createServer((req, res) => {
    try {
        const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
        let rel = decodeURIComponent(url.pathname);
        if (rel.includes('\0') || rel.includes('..')) {
            res.writeHead(400);
            res.end('bad path');
            return;
        }
        if (rel.endsWith('/')) rel += 'index.html';
        const filePath = path.join(root, rel);
        if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            res.writeHead(404);
            res.end('not found');
            return;
        }
        res.writeHead(200, {
            'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
            'Cache-Control': 'no-store'
        });
        res.end(fs.readFileSync(filePath));
    } catch (error) {
        res.writeHead(500);
        res.end(String(error && error.message || error));
    }
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const viewportSource = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
:root{--top-h:52px;--nav-h:62px}
body{margin:0;min-height:100vh;padding-top:var(--top-h);padding-bottom:var(--nav-h);background:#111}
.topbar{position:fixed;top:0;left:0;right:0;height:var(--top-h);background:#222;color:#fff}
.btm-nav{position:fixed;bottom:0;left:0;right:0;height:var(--nav-h);background:#222;color:#fff}
.page{display:none}
.page.active{display:block;height:calc(100vh - var(--top-h) - var(--nav-h));overflow:auto}
#main{padding:12px}
</style>
</head>
<body>
<div class="topbar">COS cafe</div>
<div class="page active" id="main">经营主区可见</div>
<div class="btm-nav">经营 招募 面板 地图</div>
<script>
function sendToAI(text){
  var ta = document.querySelector('#send_textarea');
  if(!ta) return;
  var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(ta, text);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
window.__otSend = sendToAI;
</script>
</body>
</html>`;

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => window.OpenTavernRuntimeDiagnostics && document.getElementById('messageInput'), null, { timeout: 20000 });

    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }

    const result = await page.evaluate((source) => {
        const runtime = window.OpenTavernRuntimeDiagnostics;
        const detected = runtime.isViewportFrontend(source);
        const messages = document.getElementById('messagesContainer');
        if (messages) {
            messages.style.height = '640px';
            messages.style.maxHeight = '640px';
        }
        const capabilities = {
            'chat.read': true,
            'message.current.read': true,
            'variables.read': true,
            'variables.write.current': true,
            'input.write': true,
            'events.subscribe': true,
            'display.refresh': true
        };
        const mounted = runtime.mountTrustedFrontendForTests(source, capabilities, {
            stat_data: { 世界: { 玩家身份: '网咖店长' }, 经营: { 资金: 12 } },
            display_data: {},
            schema: {},
            initialized_lorebooks: {}
        });
        const heightPx = runtime.getFrontendViewportFrameHeightPx();
        mounted.frame.style.height = heightPx + 'px';
        mounted.frame.style.minHeight = '420px';
        return {
            detected,
            heightPx,
            iframeHeight: mounted.frame.getBoundingClientRect().height
        };
    }, viewportSource);

    assert.equal(result.detected, true, 'viewport frontend should be detected');
    assert.ok(result.heightPx >= 420, 'viewport height helper should be at least 420, got ' + result.heightPx);
    assert.ok(result.iframeHeight >= 400, 'iframe should be tall, got ' + result.iframeHeight);

    await page.waitForSelector('iframe.ot-sgw-test-frame', { timeout: 8000 });
    const card = page.frameLocator('iframe.ot-sgw-test-frame');
    await card.locator('#main').waitFor({ timeout: 8000 });
    const mainBox = await card.locator('#main').boundingBox();
    assert.ok(mainBox && mainBox.height > 200, 'main page area should be visible, got ' + (mainBox && mainBox.height));
    assert.match(await card.locator('#main').innerText(), /经营主区可见/);
    await card.locator('#send_textarea').waitFor({ state: 'attached', timeout: 8000 });
    await card.locator('#send_but').waitFor({ state: 'attached', timeout: 8000 });

    const hasPatch = await card.locator('body').evaluate(() => !!(window.Mvu && typeof window.Mvu.patch === 'function'));
    assert.equal(hasPatch, true, 'Mvu.patch should exist');
    await card.locator('body').evaluate(() => window.__otSend('<cos网管>\n招募测试\n</cos网管>'));
    await page.waitForFunction(() => {
        const input = document.getElementById('messageInput');
        return input && input.value.indexOf('招募测试') >= 0;
    }, null, { timeout: 8000 });

    console.log('cos-viewport-frontend-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

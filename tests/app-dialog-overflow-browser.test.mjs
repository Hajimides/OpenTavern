/**
 * Browser check: a long L2-style confirm keeps the OK button on screen.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8772;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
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

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });

    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }

    await page.evaluate(() => {
        const checkboxes = [];
        for (let i = 0; i < 16; i++) {
            checkboxes.push({
                id: 'capability:' + i,
                checked: i < 12,
                label: '能力选项 ' + (i + 1) + '：读取聊天、变量、主题、宏替换、事件订阅、显示刷新等宿主能力说明，用来把对话框撑高。'
            });
        }
        const details = [];
        for (let i = 0; i < 12; i++) {
            details.push({
                level: 'info',
                text: 'https://cdn.example/module-' + i + '.js\n128000 bytes · SHA-256 ' + 'ab'.repeat(32)
            });
        }
        window.showGlassConfirm('即将执行上方已钉死的第三方字节。它们不能联网、不能访问父页面。请分别勾选宿主数据能力。', {
            title: '确认 L2 钉死第三方运行时',
            okText: '确认哈希并运行',
            cancelText: '取消 L2',
            returnDetails: true,
            danger: true,
            details: details,
            checkboxes: checkboxes
        });
    });

    const ok = page.locator('#appDialogOkBtn');
    await ok.waitFor({ state: 'visible', timeout: 5000 });
    const box = await ok.boundingBox();
    assert.ok(box, 'OK button must have a box');
    assert.ok(box.y >= 0, 'OK button must not sit above the viewport');
    assert.ok(box.y + box.height <= 700, 'OK button must stay inside the viewport, got bottom=' + (box.y + box.height));
    await ok.click({ timeout: 2000 });

    console.log('app-dialog-overflow-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

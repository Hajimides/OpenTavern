/**
 * Browser check: 提示词查看器「请求诊断」在窄屏与宽屏下的高度分配。
 *
 * 背景：窄屏上正文与请求诊断同屏时，诊断区会被 flex 收缩压成一条
 * （#promptViewerContent 的 flex-basis 为 0%，不承担收缩）。
 * 现在窄屏改为互斥视图（分段控件二选一），宽屏保持内联展开。
 *
 * 覆盖：
 *  - 窄屏：切换控件可见、折叠条隐藏、两视图互斥、诊断视图占满面板、面板不溢出
 *  - 宽屏：切换控件隐藏、折叠条可用、诊断区展开后仍保留可读的正文高度、面板不溢出
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8781;
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml'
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

const launchOptions = { headless: true };
// 受限/离线环境可复用系统浏览器：OT_BROWSER_CHANNEL=msedge node tests/xxx.test.mjs
if (process.env.OT_BROWSER_CHANNEL) launchOptions.channel = process.env.OT_BROWSER_CHANNEL;

const browser = await chromium.launch(launchOptions);

async function boot(viewport) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // 与既有浏览器测试一致的就绪信号（提示词查看器的函数在闭包内，不是全局）
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });
    await page.waitForSelector('#promptViewerModeSwitch', { state: 'attached', timeout: 5000 });
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check().catch(() => {});
        await page.locator('#announceGotItBtn').click().catch(() => {});
    }
    return { context, page, errors };
}

async function openViewerWithLongPrompt(page) {
    // 与既有验收测试一致：按钮可能被推离视口，用 evaluate 触发。
    // 点击处理器在应用初始化时才绑定；CI 较慢时首次点击可能早于绑定，因此重复点击直到弹窗出现。
    await page.waitForFunction(() => {
        const modal = document.getElementById('promptViewerModal');
        if (modal && !modal.classList.contains('hidden')) return true;
        document.getElementById('viewPromptBtn').click();
        return false;
    }, null, { timeout: 20000, polling: 250 });
    // 布局回归只关心高度分配：强制注入足以溢出的长内容
    await page.evaluate(() => {
        const diagLines = [];
        for (let i = 0; i < 60; i++) diagLines.push(`诊断详情第 ${i + 1} 行：历史窗口 / 世界书命中 / token 估算与容量告警`);
        document.getElementById('promptViewerDiagnostics').textContent = diagLines.join('\n');
        const msgLines = [];
        for (let i = 0; i < 300; i++) msgLines.push(`消息 ${i + 1} role=user content=……很长的提示词正文文本……`);
        document.getElementById('promptViewerContent').textContent = msgLines.join('\n');
    });
}

function readState(page) {
    return page.evaluate(() => {
        const $ = (id) => document.getElementById(id);
        const rect = (el) => {
            const b = el.getBoundingClientRect();
            return { h: Math.round(b.height), top: Math.round(b.top), bottom: Math.round(b.bottom) };
        };
        const cs = (el) => getComputedStyle(el);
        const diag = $('promptViewerDiagnostics');
        const content = $('promptViewerContent');
        const panel = $('promptViewerModal').querySelector('.glass.rounded-3xl');
        return {
            switchDisplay: cs($('promptViewerModeSwitch')).display,
            toggleDisplay: cs($('promptViewerDiagnosticsToggle')).display,
            diagDisplay: cs(diag).display,
            contentDisplay: cs(content).display,
            panel: { h: rect(panel).h, clientH: panel.clientHeight, scrollH: panel.scrollHeight, overflow: cs(panel).overflow },
            diag: rect(diag),
            content: rect(content),
            overviewWide: $('promptViewerDiagnosticsOverview').textContent,
            overviewNarrow: $('promptViewerDiagnosticsOverviewNarrow').textContent,
            pressed: {
                content: $('promptViewerContentPaneBtn').getAttribute('aria-pressed'),
                diag: $('promptViewerDiagnosticsPaneBtn').getAttribute('aria-pressed')
            }
        };
    });
}

function assertNoPanelOverflow(state, label) {
    assert.ok(
        state.panel.scrollH <= state.panel.clientH + 1,
        `${label}: 面板不应有内容溢出（scrollHeight=${state.panel.scrollH} > clientHeight=${state.panel.clientH}）`
    );
}

try {
    // ---------- 窄屏：互斥视图 ----------
    {
        const { context, page, errors } = await boot({ width: 390, height: 844 });
        await openViewerWithLongPrompt(page);

        const content = await readState(page);
        assert.equal(content.switchDisplay, 'flex', '窄屏应显示视图切换控件');
        assert.equal(content.toggleDisplay, 'none', '窄屏应隐藏原有的内联折叠条');
        assert.equal(content.diagDisplay, 'none', '窄屏默认视图为正文，诊断区应隐藏');
        assert.notEqual(content.contentDisplay, 'none', '窄屏默认视图应显示正文');
        assert.ok(content.content.h >= 300, `窄屏正文应占据面板主要高度，实际 ${content.content.h}`);
        assert.equal(content.pressed.content, 'true');
        assert.equal(content.pressed.diag, 'false');
        assert.equal(content.overviewNarrow, content.overviewWide, '窄屏控件上的摘要应与折叠条摘要一致');
        assertNoPanelOverflow(content, '窄屏-正文视图');

        await page.locator('#promptViewerDiagnosticsPaneBtn').click();
        const diag = await readState(page);
        assert.notEqual(diag.diagDisplay, 'none', '切到诊断视图后诊断区应可见');
        assert.equal(diag.contentDisplay, 'none', '诊断视图下正文应隐藏（互斥，不同屏争抢高度）');
        assert.ok(diag.diag.h >= 300, `诊断视图应占满面板，实际 ${diag.diag.h}`);
        assert.equal(diag.pressed.diag, 'true');
        assert.equal(diag.pressed.content, 'false');
        assertNoPanelOverflow(diag, '窄屏-诊断视图');

        await page.locator('#promptViewerContentPaneBtn').click();
        const back = await readState(page);
        assert.equal(back.diagDisplay, 'none', '切回正文后诊断区应重新隐藏');
        assert.ok(back.content.h >= 300, `切回正文后正文应恢复高度，实际 ${back.content.h}`);
        assertNoPanelOverflow(back, '窄屏-切回正文');

        assert.deepEqual(errors, [], '窄屏不应有未捕获的页面错误');
        await context.close();
        console.log('prompt-viewer-diagnostics-layout-browser: 窄屏互斥视图断言通过');
    }

    // ---------- 横屏手机（宽度 >639px 但视口很矮）：同样走互斥视图 ----------
    {
        const { context, page, errors } = await boot({ width: 844, height: 390 });
        await openViewerWithLongPrompt(page);

        const content = await readState(page);
        assert.equal(content.switchDisplay, 'flex', '矮屏（横屏手机）也应显示视图切换控件');
        assert.equal(content.toggleDisplay, 'none', '矮屏应隐藏原有的内联折叠条');
        assert.equal(content.diagDisplay, 'none', '矮屏默认视图为正文');
        assert.ok(content.content.h >= 80, `矮屏正文应可用，实际 ${content.content.h}`);
        assertNoPanelOverflow(content, '矮屏-正文视图');

        await page.locator('#promptViewerDiagnosticsPaneBtn').click();
        const diag = await readState(page);
        assert.notEqual(diag.diagDisplay, 'none', '矮屏切到诊断视图后诊断区应可见');
        assert.equal(diag.contentDisplay, 'none', '矮屏诊断视图下正文应隐藏');
        assert.ok(diag.diag.h >= 80, `矮屏诊断视图应占据可用高度，实际 ${diag.diag.h}`);
        assertNoPanelOverflow(diag, '矮屏-诊断视图');

        assert.deepEqual(errors, [], '矮屏不应有未捕获的页面错误');
        await context.close();
        console.log('prompt-viewer-diagnostics-layout-browser: 矮屏（横屏）互斥视图断言通过');
    }

    // ---------- 宽屏：保留原有内联展开 ----------
    {
        const { context, page, errors } = await boot({ width: 1280, height: 800 });
        await openViewerWithLongPrompt(page);

        const content = await readState(page);
        assert.equal(content.switchDisplay, 'none', '宽屏不应显示窄屏切换控件');
        assert.notEqual(content.toggleDisplay, 'none', '宽屏应保留内联折叠条');
        assert.equal(content.diagDisplay, 'none', '宽屏默认不展开诊断区');
        assert.ok(content.content.h >= 200, `宽屏正文应有可读高度，实际 ${content.content.h}`);
        assertNoPanelOverflow(content, '宽屏-折叠态');

        await page.locator('#promptViewerDiagnosticsToggle').click();
        const expanded = await readState(page);
        assert.notEqual(expanded.diagDisplay, 'none', '宽屏点开后诊断区应可见');
        assert.notEqual(expanded.contentDisplay, 'none', '宽屏展开诊断区时正文仍应可见');
        assert.ok(expanded.diag.h >= 120, `宽屏展开的诊断区应有可读高度，实际 ${expanded.diag.h}`);
        assert.ok(expanded.content.h >= 120, `宽屏展开诊断区后正文仍应可读，实际 ${expanded.content.h}`);
        assert.ok(expanded.diag.bottom <= expanded.content.top + 1, '诊断区与正文不应重叠');
        assertNoPanelOverflow(expanded, '宽屏-展开态');

        await page.locator('#promptViewerDiagnosticsToggle').click();
        const collapsed = await readState(page);
        assert.equal(collapsed.diagDisplay, 'none', '宽屏再次点击应收起诊断区');
        assert.ok(collapsed.content.h > expanded.content.h, '收起后正文高度应增加');

        assert.deepEqual(errors, [], '宽屏不应有未捕获的页面错误');
        await context.close();
        console.log('prompt-viewer-diagnostics-layout-browser: 宽屏内联展开断言通过');
    }
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

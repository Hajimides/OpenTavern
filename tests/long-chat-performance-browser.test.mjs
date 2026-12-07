/**
 * Browser regression & performance check for long-conversation optimizations:
 * - Bidirectional sliding window (<= 64 mounted .mes nodes across 1,000+ messages)
 * - O(1) incremental send / stream / complete / edit / delete (existing DOM nodes preserved)
 * - Synchronous anchor-preserving scroll shifts & direct jump to message #5 via search/favorites
 * - Shared card <style> deduplication, depth-bounded regex patching, large avatar Blob URL cache
 * - Viewport-proximity iframe mounting (<= 6 active iframes), hibernation height preservation,
 *   and frontendFrameSources leak cleanup across conversation switches
 * - O(1) MVU append preserving checkpoints & persistence clone/save deduplication
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const originalHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = /(\r?\n\}\)\(\);\r?\n<\/script>\r?\n<\/body>)/;
assert.match(originalHtml, tail, 'Missing IIFE tail in index.html');

// Serve an instrumented copy only for the test harness (no product hooks in index.html).
const instrumentedHtml = originalHtml.replace(
    tail,
    '\nwindow.__perfTest = {' +
    ' state, appStore, dom, StorageService, persistState, loadConversation, getActiveConv,' +
    ' renderAll, renderMessages, loadMoreHistory, shiftMessageWindowEarlier, shiftMessageWindowNewer,' +
    ' jumpMessagesToLatest, scrollMessagesToBottom, scrollToConversationMessage, sendMessage,' +
    ' deleteMessage, createEmptyMvuData, rebuildMvuSnapshots, getMvuRuntimeState,' +
    ' frontendFrameSources, frontendMountedFrames, frontendFrameTrust, frontendAuthorizationRecords,' +
    ' preparePersistableSnapshot: function(d) { return preparePersistableSnapshot(d); },' +
    ' getWindowState: function(conv) { return getMessageWindowState(conv); }' +
    ' };$1'
);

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

let streamChunks = [];
const server = http.createServer(async (req, res) => {
    try {
        if (req.url && req.url.startsWith('/api/')) {
            for await (const _chunk of req) { /* drain body */ }
            res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive'
            });
            res.flushHeaders();
            const chunks = streamChunks.length
                ? streamChunks.slice()
                : Array.from({ length: 24 }, (_, idx) => `第${idx + 1}段流式内容「测试对白${idx + 1}」。`);
            for (const part of chunks) {
                res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: part } }] }) + '\n\n');
                await new Promise(resolve => setTimeout(resolve, 6));
            }
            res.write('data: [DONE]\n\n');
            res.end();
            return;
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        if (rel.includes('\0') || rel.includes('..')) {
            res.writeHead(400);
            res.end('bad path');
            return;
        }
        const filePath = path.resolve(root, rel);
        if (!filePath.startsWith(root) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            res.writeHead(404);
            res.end('not found');
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Cache-Control': 'no-store'
        });
        res.end(filePath === path.join(root, 'index.html') ? instrumentedHtml : fs.readFileSync(filePath));
    } catch (err) {
        res.writeHead(500);
        res.end(String(err && err.message || err));
    }
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

// Large (>2KB) valid base64 data URL for reply avatar Blob URL cache verification.
const largeAvatarDataUrl = 'data:image/png;base64,' + 'A'.repeat(3200);

const browser = await chromium.launch({ headless: true });
const pageErrors = [];
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', err => {
        console.error('[pageerror]', err && err.stack || err.message);
        pageErrors.push(err.message);
    });
    page.on('console', msg => {
        if (msg.type() === 'error') console.error('[console.error]', msg.text());
    });
    await page.addInitScript(() => {
        if (window.top === window) {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        }
    });

    const initReady = page.waitForEvent('console', {
        predicate: message => message.text().includes('[Storage] Final load state after init'),
        timeout: 20000
    });
    await page.goto(`${baseUrl}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await initReady;
    await page.waitForFunction(() => Boolean(window.__perfTest && document.getElementById('messagesContainer')), null, { timeout: 20000 });

    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }

    // =========================================================================
    // Scenario 1: 1,000-message Markdown + dialogue long chat
    // =========================================================================
    const s1Init = await page.evaluate(async ({ baseUrl }) => {
        const api = window.__perfTest;
        Object.assign(api.state.settings, {
            lang: 'zh-CN',
            apiEndpoint: baseUrl + '/api/chat/completions',
            apiKey: 'perf-fixture-key',
            model: 'perf-fixture-model',
            inferenceBackend: 'remote-api',
            apiProtocol: 'openai',
            streamEnabled: true,
            saveApiKey: false,
            summaryEnabled: false,
            twoStageEnabled: false,
            streamTextAnimEnabled: false,
            showReplyAvatar: false
        });

        const msgs = [];
        for (let i = 0; i < 1000; i++) {
            const isUser = i % 2 === 0;
            msgs.push({
                id: 'm-' + i,
                role: isUser ? 'user' : 'assistant',
                content: isUser
                    ? `用户消息 #${i}：请你继续推进剧情并总结当前细节。`
                    : `**第 ${i} 轮剧情**\n\n她抬起头说道：「这是第 ${i} 条长对话里的对白内容，用于验证 Markdown 与对白高亮渲染。」\n\n- 要点 A：房间里的灯光微微闪烁\n- 要点 B：窗外传来细雨声`,
                createdAt: 1700000000000 + i * 1000
            });
        }
        const conv = {
            id: 'conv-long-1000',
            schemaVersion: 2,
            title: 'Long 1000 Chat',
            character: { id: 'char-plain', name: 'Alice', description: 'Test character' },
            messages: msgs,
            summaries: [],
            favoriteMessageIds: ['m-5'],
            worldBookIds: [],
            created: 1700000000000,
            updated: 1700001000000,
            // Seed legacy ephemeral keys to verify persistence strips them cleanly
            _historyWindow: 999,
            _showAllMessages: false
        };
        api.state.conversations[conv.id] = conv;
        api.state.conversationOrder = [conv.id];

        const t0 = performance.now();
        await api.loadConversation(conv.id);
        const openMs = performance.now() - t0;

        const container = document.getElementById('messagesContainer');
        const mesNodes = container.querySelectorAll(':scope > .mes');
        // Mark an existing node near the bottom to verify O(1) incremental ops don't recreate it
        const markerEl = container.querySelector('.mes[data-message-id="m-995"]');
        if (markerEl) markerEl.__otPerfMarker = 'preserved-1';

        return {
            openMs: Math.round(openMs * 10) / 10,
            mountedCount: mesNodes.length,
            hasLoadEarlier: Boolean(document.getElementById('loadEarlierBtn')),
            hasLoadNewer: Boolean(document.getElementById('loadNewerBtn')),
            firstDomId: mesNodes[0] && mesNodes[0].getAttribute('data-message-id'),
            lastDomId: mesNodes[mesNodes.length - 1] && mesNodes[mesNodes.length - 1].getAttribute('data-message-id'),
            markerSet: Boolean(markerEl && markerEl.__otPerfMarker === 'preserved-1')
        };
    }, { baseUrl });

    assert.equal(s1Init.mountedCount, 40, `Initial window should mount 40 messages, got ${s1Init.mountedCount}`);
    assert.equal(s1Init.hasLoadEarlier, true, 'Should show load earlier button');
    assert.equal(s1Init.hasLoadNewer, false, 'Should not show load newer button at tail');
    assert.equal(s1Init.firstDomId, 'm-960');
    assert.equal(s1Init.lastDomId, 'm-999');
    assert.equal(s1Init.markerSet, true);
    assert.ok(s1Init.openMs < 1500, `Opening 1,000-msg chat took too long: ${s1Init.openMs}ms`);

    // Send a message and stream a reply; verify ZERO full DOM teardown!
    const sendStart = await page.evaluate(() => {
        const api = window.__perfTest;
        const input = document.getElementById('messageInput');
        input.value = '这是第 1001 条新发送的消息';
        const t0 = performance.now();
        api.sendMessage();
        const sendSyncMs = performance.now() - t0;
        const container = document.getElementById('messagesContainer');
        const markerEl = container.querySelector('.mes[data-message-id="m-995"]');
        return {
            sendSyncMs: Math.round(sendSyncMs * 10) / 10,
            markerPreservedOnSend: Boolean(markerEl && markerEl.__otPerfMarker === 'preserved-1'),
            mountedAfterSend: container.querySelectorAll(':scope > .mes').length,
            isGenerating: Boolean(api.state.isGenerating)
        };
    });

    assert.equal(sendStart.markerPreservedOnSend, true, 'sendMessage must NOT rebuild existing message DOM nodes');
    assert.equal(sendStart.mountedAfterSend, 41, `Mounted count should grow by 1 to 41, got ${sendStart.mountedAfterSend}`);
    assert.equal(sendStart.isGenerating, true, 'sendMessage should enter generating state');
    assert.ok(sendStart.sendSyncMs < 120, `sendMessage sync work should be fast, got ${sendStart.sendSyncMs}ms`);
    await page.waitForSelector('#streamingMsg', { state: 'attached', timeout: 8000 });

    try {
        await page.waitForFunction(() => {
            const api = window.__perfTest;
            const conv = api.getActiveConv();
            return !api.state.isGenerating && conv && conv.messages.length === 1002;
        }, null, { timeout: 10000 });
    } catch (waitErr) {
        const dbg = await page.evaluate(() => {
            const api = window.__perfTest;
            const conv = api.getActiveConv();
            return {
                isGenerating: api.state.isGenerating,
                msgCount: conv ? conv.messages.length : -1,
                tail: conv ? conv.messages.slice(-5).map(m => ({ id: m.id, role: m.role, stage: m.stage, content: String(m.content || '').slice(0, 30) })) : [],
                streamText: document.getElementById('streamingContent') && document.getElementById('streamingContent').textContent
            };
        });
        console.error('[wait-debug]', dbg);
        throw waitErr;
    }

    const afterReply = await page.evaluate(() => {
        const container = document.getElementById('messagesContainer');
        const markerEl = container.querySelector('.mes[data-message-id="m-995"]');
        const mesNodes = container.querySelectorAll(':scope > .mes');
        const continueBtns = container.querySelectorAll('.msg-action-btn.continue-btn');
        const lastMes = mesNodes[mesNodes.length - 1];
        return {
            markerPreservedAfterReply: Boolean(markerEl && markerEl.__otPerfMarker === 'preserved-1'),
            mountedAfterReply: mesNodes.length,
            continueBtnCount: continueBtns.length,
            continueOnLast: Boolean(lastMes && lastMes.querySelector('.msg-action-btn.continue-btn'))
        };
    });

    assert.equal(afterReply.markerPreservedAfterReply, true, 'Streaming completion must NOT rebuild existing message DOM nodes');
    assert.equal(afterReply.mountedAfterReply, 42);
    assert.equal(afterReply.continueBtnCount, 1, 'Exactly one continue button should exist');
    assert.equal(afterReply.continueOnLast, true, 'Continue button should be on the newest assistant message');

    // Bidirectional sliding window: scroll/shift earlier 4 times & check cap + anchor stability
    const slideCheck = await page.evaluate(() => {
        const api = window.__perfTest;
        const conv = api.getActiveConv();
        const container = document.getElementById('messagesContainer');
        let maxMounted = container.querySelectorAll(':scope > .mes').length;
        const anchorDeltas = [];
        const shiftDurations = [];

        for (let step = 0; step < 4; step++) {
            container.scrollTop = 100;
            const nodes = Array.from(container.children).filter(el => el.classList && el.classList.contains('mes'));
            const cRect = container.getBoundingClientRect();
            const anchorEl = nodes.find(el => el.getBoundingClientRect().bottom > cRect.top + 1) || nodes[0];
            const beforeTop = anchorEl.getBoundingClientRect().top;

            const t0 = performance.now();
            api.shiftMessageWindowEarlier(conv, container);
            shiftDurations.push(performance.now() - t0);

            const afterTop = anchorEl.getBoundingClientRect().top;
            anchorDeltas.push(Math.abs(afterTop - beforeTop));
            const mounted = container.querySelectorAll(':scope > .mes').length;
            if (mounted > maxMounted) maxMounted = mounted;
        }

        const win = api.getWindowState(conv);
        const hasNewer = Boolean(document.getElementById('loadNewerBtn'));
        const scrollBtnVisible = document.getElementById('scrollToBottomBtn').classList.contains('is-visible');

        // Shift newer once
        api.shiftMessageWindowNewer(conv, container);
        const mountedAfterNewer = container.querySelectorAll(':scope > .mes').length;

        // Click scrollMessagesToBottom to snap straight back to tail
        api.scrollMessagesToBottom();
        const winTail = api.getWindowState(conv);
        const mountedAtTail = container.querySelectorAll(':scope > .mes').length;

        return {
            maxMounted,
            maxAnchorDelta: Math.max(...anchorDeltas),
            avgShiftMs: Math.round((shiftDurations.reduce((a, b) => a + b, 0) / shiftDurations.length) * 10) / 10,
            endBeforeTailSnap: win.end,
            hasNewer,
            scrollBtnVisible,
            mountedAfterNewer,
            tailEnd: winTail.end,
            totalMsgs: conv.messages.length,
            mountedAtTail
        };
    });

    assert.ok(slideCheck.maxMounted <= 64, `Mounted DOM must stay <= 64 during scroll-up, got ${slideCheck.maxMounted}`);
    assert.ok(slideCheck.mountedAfterNewer <= 64, `Mounted DOM must stay <= 64 during scroll-down, got ${slideCheck.mountedAfterNewer}`);
    assert.ok(slideCheck.maxAnchorDelta < 4, `Scroll anchor jumped by ${slideCheck.maxAnchorDelta}px`);
    assert.equal(slideCheck.hasNewer, true, 'Older window should render load-newer banner');
    assert.equal(slideCheck.scrollBtnVisible, true, 'Scroll-to-bottom button must be visible when newer messages are unmounted');
    assert.equal(slideCheck.tailEnd, slideCheck.totalMsgs, 'scrollMessagesToBottom should snap back to conversation tail');
    assert.equal(slideCheck.mountedAtTail, 40, `Tail snap should mount initial window (40), got ${slideCheck.mountedAtTail}`);

    // In-place edit (save-only) & in-place delete must preserve untouched sibling DOM nodes
    const localEditCheck = await page.evaluate(() => {
        const container = document.getElementById('messagesContainer');
        const sibling = container.querySelector('.mes[data-message-id="m-995"]');
        if (sibling) sibling.__otEditSibling = 'untouched';
        return Boolean(sibling);
    });
    assert.equal(localEditCheck, true);

    const targetBubble = page.locator('#messagesContainer .mes[data-message-id="m-997"]');
    await targetBubble.locator('.msg-wrapper').hover();
    await targetBubble.locator('.msg-action-btn.edit-btn').click();
    await targetBubble.locator('.msg-edit-textarea').fill('修改后的第 997 条助手消息');
    const editT0 = Date.now();
    await targetBubble.locator('.msg-edit-btn.primary').click();
    await page.waitForFunction(() => {
        const el = document.querySelector('#messagesContainer .mes[data-message-id="m-997"] .msg-bubble');
        return el && el.textContent.includes('修改后的第 997 条助手消息');
    }, null, { timeout: 5000 });
    const editElapsedMs = Date.now() - editT0;

    const afterEditAndDelete = await page.evaluate(() => {
        const api = window.__perfTest;
        const container = document.getElementById('messagesContainer');
        const sibling = container.querySelector('.mes[data-message-id="m-995"]');
        const preservedAfterEdit = Boolean(sibling && sibling.__otEditSibling === 'untouched');

        // Delete m-997 in place
        const idx997 = api.getActiveConv().messages.findIndex(m => m && m.id === 'm-997');
        api.deleteMessage(idx997);
        const preservedAfterDelete = Boolean(sibling && sibling.__otEditSibling === 'untouched');
        const m997Gone = !container.querySelector('.mes[data-message-id="m-997"]');
        const m998Node = container.querySelector('.mes[data-message-id="m-998"]');
        const expectedIdx998 = api.getActiveConv().messages.findIndex(m => m && m.id === 'm-998');
        const syncedMesId = m998Node ? Number(m998Node.getAttribute('data-mesid')) : -1;
        return { preservedAfterEdit, preservedAfterDelete, m997Gone, expectedIdx998, syncedMesId };
    });

    assert.equal(afterEditAndDelete.preservedAfterEdit, true, 'Save-only edit must patch only the edited message');
    assert.equal(afterEditAndDelete.preservedAfterDelete, true, 'Delete must remove in-place without full rebuild');
    assert.equal(afterEditAndDelete.m997Gone, true, 'Deleted message DOM must be removed');
    assert.equal(afterEditAndDelete.syncedMesId, afterEditAndDelete.expectedIdx998, 'Subsequent data-mesid indices must stay synced');

    // Jump straight to message #5 out of 1,000 (search/favorites jump)
    const jumpCheck = await page.evaluate(() => {
        const api = window.__perfTest;
        const conv = api.getActiveConv();
        const t0 = performance.now();
        api.scrollToConversationMessage(conv, 'm-5', 5, { flashClass: 'msg-search-flash' });
        const jumpMs = performance.now() - t0;
        const container = document.getElementById('messagesContainer');
        const mounted = container.querySelectorAll(':scope > .mes').length;
        const target = container.querySelector('.mes[data-message-id="m-5"]');
        return {
            jumpMs: Math.round(jumpMs * 10) / 10,
            mounted,
            foundTarget: Boolean(target),
            flashed: Boolean(target && target.classList.contains('msg-search-flash')),
            hasLoadNewer: Boolean(document.getElementById('loadNewerBtn'))
        };
    });

    assert.ok(jumpCheck.mounted <= 41, `Jumping to message #5 must NOT mount 1000 messages, got ${jumpCheck.mounted}`);
    assert.equal(jumpCheck.foundTarget, true, 'Target message #5 must be mounted');
    assert.equal(jumpCheck.flashed, true, 'Target message #5 should get flash class');
    assert.equal(jumpCheck.hasLoadNewer, true, 'Jumping to early history should show load-newer banner');

    // =========================================================================
    // Scenario 2: Shared card <style> dedup, depth-bounded regex, avatar Blob URL,
    //             viewport-proximity iframe mounting & leak cleanup, MVU O(1) append,
    //             and persistence clone/key cleanup
    // =========================================================================
    const s2 = await page.evaluate(async ({ largeAvatarDataUrl }) => {
        const api = window.__perfTest;
        api.state.settings.showReplyAvatar = true;

        // 2A: 200-message regex status-bar card with shared <style>, maxDepth: 0 rule, large avatar, and MVU
        const statusCard = {
            id: 'char-status',
            name: 'StatusBot',
            previewImage: largeAvatarDataUrl,
            regexScriptsEnabled: true,
            regexScriptsPromptEnabled: false,
            extensions: {
                regex_scripts: [
                    {
                        id: 'rx-status-bar',
                        scriptName: 'Status Style',
                        findRegex: '/\\[STATUS:([^\\]]+)\\]/g',
                        replaceString: '<style>.ot-test-chip{color:rgb(250, 204, 21);font-weight:700;}</style><div class="ot-test-chip">$1</div>',
                        placement: [2],
                        markdownOnly: true,
                        disabled: false
                    },
                    {
                        id: 'rx-hide-old-opts',
                        scriptName: 'Hide Old Options',
                        findRegex: '/\\[OPTS:([^\\]]+)\\]/g',
                        replaceString: '',
                        placement: [2],
                        markdownOnly: true,
                        minDepth: 1,
                        disabled: false
                    }
                ]
            }
        };
        const statusMsgs = [];
        for (let i = 0; i < 200; i++) {
            statusMsgs.push({
                id: 'st-' + i,
                role: i % 2 === 0 ? 'user' : 'assistant',
                content: i % 2 === 0
                    ? '行动 ' + i
                    : '剧情描述 ' + i + '\n[STATUS:HP ' + (100 - (i % 20)) + ']\n[OPTS:选项A/选项B]'
            });
        }
        const statusConv = {
            id: 'conv-status-200',
            schemaVersion: 2,
            title: 'Status 200',
            character: statusCard,
            messages: statusMsgs,
            summaries: [],
            favoriteMessageIds: [],
            worldBookIds: [],
            created: Date.now(),
            updated: Date.now()
        };
        const initMvu = api.createEmptyMvuData();
        initMvu.stat_data.hp = 100;
        statusConv.mvu = { version: 1, initial: initMvu, current: initMvu };
        api.rebuildMvuSnapshots(statusConv);
        const checkpointsBeforeAppend = api.getMvuRuntimeState(statusConv).checkpoints.size;

        api.state.conversations[statusConv.id] = statusConv;
        api.state.conversationOrder.unshift(statusConv.id);
        await api.loadConversation(statusConv.id);

        const container = document.getElementById('messagesContainer');
        const inlineStyleTags = container.querySelectorAll('style').length;
        const sharedStyleEl = document.getElementById('ot-shared-card-styles');
        const chipEl = container.querySelector('.ot-test-chip');
        const chipColor = chipEl ? getComputedStyle(chipEl).color : '';
        const avatarImg = container.querySelector('.msg-avatar img');
        const avatarSrc = avatarImg ? avatarImg.getAttribute('src') : '';

        // Latest assistant msg (depth 0) still shows [OPTS:...], older (depth >= 1) hides it
        const lastAssistantBefore = container.querySelector('.mes[data-message-id="st-199"]');
        const prevAssistantBefore = container.querySelector('.mes[data-message-id="st-197"]');
        const optsOnLatestBefore = lastAssistantBefore ? lastAssistantBefore.textContent.includes('[OPTS:') : false;
        const optsOnOlderBefore = prevAssistantBefore ? prevAssistantBefore.textContent.includes('[OPTS:') : true;
        if (prevAssistantBefore) prevAssistantBefore.__otDepthUntouched = true;

        // Send a new user turn -> st-199 moves from depth 0 to depth 1, so ONLY st-199 should be patched!
        const input = document.getElementById('messageInput');
        input.value = '继续行动';
        api.sendMessage();
        const checkpointsAfterUserAppend = api.getMvuRuntimeState(statusConv).checkpoints.size;
        const lastAssistantAfter = container.querySelector('.mes[data-message-id="st-199"]');
        const optsOnSt199After = lastAssistantAfter ? lastAssistantAfter.textContent.includes('[OPTS:') : true;
        const olderStillUntouched = Boolean(prevAssistantBefore && prevAssistantBefore.__otDepthUntouched === true);

        // Abort active mock stream cleanly before Scenario 2B
        if (api.state.abortController) api.state.abortController.abort();
        api.state.isGenerating = false;
        api.appStore.notify('isGenerating');

        // 2B: 120-message autorun script iframe conversation (60 widgets)
        const iframeCard = {
            id: 'char-iframe',
            name: 'WidgetBot',
            regexScriptsEnabled: true,
            regexScriptsPromptEnabled: false,
            extensions: {
                regex_scripts: [
                    {
                        id: 'rx-widget-iframe',
                        scriptName: 'Autorun Widget',
                        findRegex: '/\\[WIDGET:(\\d+)\\]/g',
                        replaceString: '```html\n<!doctype html><html><body style="margin:0;color:#fff;font:12px sans-serif"><div id="w">Widget $1</div><script>document.getElementById("w").dataset.ran="1";</script></body></html>\n```',
                        placement: [2],
                        markdownOnly: true,
                        disabled: false
                    }
                ]
            }
        };
        const iframeMsgs = [];
        for (let i = 0; i < 120; i++) {
            iframeMsgs.push({
                id: 'wf-' + i,
                role: i % 2 === 0 ? 'user' : 'assistant',
                content: i % 2 === 0
                    ? '触发小部件 ' + i
                    : '大段背景文字 '.repeat(18) + '\n[WIDGET:' + i + ']'
            });
        }
        const iframeConv = {
            id: 'conv-iframe-120',
            schemaVersion: 2,
            title: 'Iframe 120',
            character: iframeCard,
            messages: iframeMsgs,
            summaries: [],
            favoriteMessageIds: [],
            worldBookIds: [],
            created: Date.now(),
            updated: Date.now()
        };
        api.state.conversations[iframeConv.id] = iframeConv;
        api.state.conversationOrder.unshift(iframeConv.id);
        await api.loadConversation(iframeConv.id);

        const activeIframesInitial = container.querySelectorAll('iframe.ot-frontend-frame-iframe').length;
        const sourcesDuringIframeChat = Object.keys(api.frontendFrameSources).length;

        // Scroll to top of current window and let IntersectionObserver fire
        container.scrollTop = 0;
        await new Promise(resolve => setTimeout(resolve, 180));
        const activeIframesAfterScroll = container.querySelectorAll('iframe.ot-frontend-frame-iframe').length;
        const hibernatedCount = container.querySelectorAll('.ot-frontend-frame-hibernated').length;

        // Switch away to plain chat -> verify frontendFrameSources cleaned up to 0!
        await api.loadConversation('conv-long-1000');
        const sourcesAfterSwitchAway = Object.keys(api.frontendFrameSources).length;
        const mountedFramesAfterSwitchAway = Object.keys(api.frontendMountedFrames).length;

        // Switch across conversations 8 times & check persistence strips ephemeral window keys
        for (let k = 0; k < 4; k++) {
            await api.loadConversation('conv-status-200');
            await api.loadConversation('conv-long-1000');
        }
        const tPersist0 = performance.now();
        const savedOk = await api.persistState(true);
        const persistMs = performance.now() - tPersist0;
        const preparedSnap = api.preparePersistableSnapshot({
            conversations: api.state.conversations
        }).data;
        const persistedConv = preparedSnap.conversations['conv-long-1000'];

        return {
            inlineStyleTags,
            hasSharedStyleEl: Boolean(sharedStyleEl && sharedStyleEl.textContent.includes('.ot-test-chip')),
            chipColor,
            avatarIsBlob: avatarSrc.startsWith('blob:'),
            optsOnLatestBefore,
            optsOnOlderBefore,
            optsOnSt199After,
            olderStillUntouched,
            checkpointsBeforeAppend,
            checkpointsAfterUserAppend,
            activeIframesInitial,
            activeIframesAfterScroll,
            hibernatedCount,
            sourcesDuringIframeChat,
            sourcesAfterSwitchAway,
            mountedFramesAfterSwitchAway,
            savedOk,
            persistMs: Math.round(persistMs * 10) / 10,
            ephemeralKeysStripped: !('_historyWindow' in persistedConv) &&
                !('_lastRenderedVisibleCount' in persistedConv) &&
                !('_showAllMessages' in persistedConv) &&
                !('_msgWindow' in persistedConv)
        };
    }, { largeAvatarDataUrl });

    assert.equal(s2.inlineStyleTags, 0, `Status bar <style> tags inside #messagesContainer must be deduplicated to 0, got ${s2.inlineStyleTags}`);
    assert.equal(s2.hasSharedStyleEl, true, 'Shared stylesheet #ot-shared-card-styles should contain scoped .ot-test-chip rule');
    assert.equal(s2.chipColor, 'rgb(250, 204, 21)', `Status chip should still receive card CSS color, got ${s2.chipColor}`);
    assert.equal(s2.avatarIsBlob, true, 'Large base64 reply avatar should be cached as a Blob URL');
    assert.equal(s2.optsOnLatestBefore, true, 'Depth-0 message should initially keep [OPTS:...]');
    assert.equal(s2.optsOnOlderBefore, false, 'Older message (depth >= 1) should have [OPTS:...] hidden by minDepth:1 regex');
    assert.equal(s2.optsOnSt199After, false, 'Previous depth-0 message must be patched when a new turn pushes it to depth 1');
    assert.equal(s2.olderStillUntouched, true, 'Non-boundary older messages must stay untouched during depth-regex patch');
    assert.ok(s2.checkpointsBeforeAppend >= 2, '200-msg MVU chat should have >= 2 checkpoints');
    assert.equal(s2.checkpointsAfterUserAppend, s2.checkpointsBeforeAppend, 'Appending a user message must preserve existing MVU checkpoints');
    assert.ok(s2.activeIframesInitial >= 1 && s2.activeIframesInitial <= 6, `Active iframes on open must be in 1..6, got ${s2.activeIframesInitial}`);
    assert.ok(s2.activeIframesAfterScroll <= 6, `Active iframes after scrolling must stay <= 6, got ${s2.activeIframesAfterScroll}`);
    assert.ok(s2.hibernatedCount >= 1, `Offscreen iframes should hibernate on scroll, got ${s2.hibernatedCount}`);
    assert.ok(s2.sourcesDuringIframeChat <= 64, `frontendFrameSources must stay bounded, got ${s2.sourcesDuringIframeChat}`);
    assert.equal(s2.sourcesAfterSwitchAway, 0, `frontendFrameSources must be pruned on chat switch, got ${s2.sourcesAfterSwitchAway}`);
    assert.equal(s2.mountedFramesAfterSwitchAway, 0, 'frontendMountedFrames must be empty after switching away');
    assert.equal(s2.savedOk, true, 'Immediate persistence should succeed');
    assert.equal(s2.ephemeralKeysStripped, true, 'Ephemeral sliding-window keys must be stripped from persisted snapshots');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);

    console.log('[Perf metrics]', JSON.stringify({
        open1000Ms: s1Init.openMs,
        sendSyncMs: sendStart.sendSyncMs,
        avgWindowShiftMs: slideCheck.avgShiftMs,
        editMs: editElapsedMs,
        jumpTo5Ms: jumpCheck.jumpMs,
        persist1320MsgsMs: s2.persistMs,
        maxMountedDomNodes: slideCheck.maxMounted,
        maxActiveIframes: Math.max(s2.activeIframesInitial, s2.activeIframesAfterScroll)
    }));
    console.log('long-chat-performance-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}

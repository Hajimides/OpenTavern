/**
 * Phase 2 acceptance through the real page: preview side effects, count window,
 * world-info budget, native and preset order, continue, group, second stage,
 * and explicit capacity warnings.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { summaryMessageRevision } from '../src/prompt-phase2.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const rel = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    const file = path.join(root, decodeURIComponent(rel));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(file);
    res.writeHead(200, {
        'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' :
            ext === '.js' || ext === '.mjs' ? 'text/javascript; charset=utf-8' : 'application/octet-stream'
    });
    res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function userMessage(id, content, extra = {}) {
    return { id, role: 'user', content, activeUserVersion: 0, ...extra };
}
function assistantMessage(id, content, extra = {}) {
    return { id, role: 'assistant', content, stage: 'main', activeResponseVersion: 0, ...extra };
}
function summaryFor(id, text, messages) {
    return {
        id, text, status: 'valid', summaryVersion: 2,
        sourceMessages: messages.map(message => ({ id: message.id, revision: summaryMessageRevision(message) }))
    };
}

const keepZh = 'KEEP-ZH-最近的中文还在窗口里。茶馆、雨夜和很长的一句中文都应该按条数保留，而不是因为估算 token 变大就被删掉。';
const keepEn = 'KEEP-EN-recent english stays inside the count window and is not trimmed by a token estimate.';
const coveredA1 = userMessage('w3', 'MID-ZH-摘要一覆盖的中文');
const coveredA2 = assistantMessage('w4', 'MID-EN-summary one covers this english');
const coveredB1 = userMessage('w5', 'LATE-ZH-第二段摘要覆盖');
const coveredB2 = assistantMessage('w6', 'LATE-EN-second summary covers this');
const imageMessage = userMessage('w9', 'KEEP-IMAGE-caption', {
    attachments: [{ type: 'image', source: 'user', dataUrl: 'data:image/png;base64,AA' }]
});
const hugeLore = 'HUGE-LORE-SHOULD-TRIM ' + '龙'.repeat(3000);
const settings = {
    lang: 'zh-CN',
    userName: 'User',
    saveApiKey: false,
    apiKey: '',
    summaryEnabled: false,
    streamEnabled: false,
    twoStageEnabled: false,
    twoStageIncludeRecentContext: false,
    promptContextCapacity: 0,
    contextLengthLimitEnabled: true,
    contextLength: 20,
    worldInfoBudgetEnabled: true,
    worldInfoBudget: 256,
    authorsNote: { enabled: false, text: '', position: 'after', depth: 4, role: 'system', interval: 1 },
    inferenceBackend: 'remote-api',
    sillyTavernPreset: { prompts: [], promptOrder: [] }
};
const ada = { name: 'Ada', description: 'Ada 是验收角色。', personality: 'Ada-personality-marker' };
const bea = { name: 'Bea', description: 'Bea 的独立资料。', personality: 'Bea-personality-marker' };

function conv(id, title, extra) {
    return {
        id, title, titleCustom: true, schemaVersion: 2,
        character: ada, messages: [], summaries: [], worldBookIds: [],
        stLocalVars: {}, ...extra
    };
}

const nativeSnapshot = {
    lastSaved: Date.now(),
    stateSchemaVersion: 4,
    messageHistoryVersion: 3,
    settings,
    conversationOrder: ['sidefx', 'window', 'cont', 'group', 'second'],
    activeConvId: 'sidefx',
    worldBookOrder: ['book-side', 'book-budget'],
    characters: { ada, bea },
    charactersMigrated: true,
    worldBooks: {
        'book-side': {
            id: 'book-side',
            entries: {
                '1': {
                    uid: 1, key: ['sidekey'], keysecondary: [], constant: false, selective: false,
                    content: 'STICKY-LORE {{setvar::phase2flag::previewed}}{{pick::alpha::beta}}',
                    order: 100, position: 0, disable: false, probability: 100, useProbability: false,
                    sticky: 3, cooldown: 2, delay: 0
                }
            }
        },
        'book-budget': {
            id: 'book-budget',
            entries: {
                keep: {
                    uid: 1, key: [], keysecondary: [], constant: true, selective: false,
                    content: 'KEEP-IGNORE-BUDGET', ignoreBudget: true,
                    order: 1, position: 1, disable: false, probability: 100, useProbability: false
                },
                small: {
                    uid: 2, key: [], keysecondary: [], constant: true, selective: false,
                    content: 'SMALL-LORE-FITS', ignoreBudget: false,
                    order: 300, position: 1, disable: false, probability: 100, useProbability: false
                },
                huge: {
                    uid: 3, key: [], keysecondary: [], constant: true, selective: false,
                    content: hugeLore, ignoreBudget: false,
                    order: 100, position: 1, disable: false, probability: 100, useProbability: false
                }
            }
        }
    },
    conversations: {
        sidefx: conv('sidefx', 'Side Effect', {
            worldBookIds: ['book-side'],
            stLocalVars: { existing: 'keep' },
            messages: [userMessage('s1', '请记住 sidekey')]
        }),
        window: conv('window', 'Count Window', {
            worldBookIds: ['book-budget'],
            messages: [
                userMessage('w1', 'OLD-ZH-被窗口裁掉的中文'),
                assistantMessage('w2', 'OLD-EN-dropped english'),
                coveredA1, coveredA2, coveredB1, coveredB2,
                userMessage('w7', keepZh),
                assistantMessage('w8', keepEn),
                assistantMessage('w8s', 'SECOND-STAGE-HIDDEN', { stage: 'second', parentId: 'w8' }),
                imageMessage
            ],
            summaries: [
                { id: 'sum-one', text: 'SUM-ONE-第一段摘要', coveredStart: 2, coveredEnd: 3, created: 1 },
                summaryFor('sum-two', 'SUM-TWO-第二段摘要', [coveredB1, coveredB2])
            ]
        }),
        cont: conv('cont', 'Continue', {
            messages: [
                userMessage('c1', 'continue-user-text'),
                assistantMessage('c2', 'continue-assistant-text')
            ]
        }),
        group: conv('group', 'Group', {
            character: null,
            group: {
                id: 'group-1', name: 'Ada + Bea', replyStrategy: 'list_order', generationMode: 'switch',
                scenarioOverride: 'GROUP-SHARED-{{char}}',
                members: [
                    { character: { ...ada, description: 'PROFILE-{{char}}' }, muted: false, order: 0 },
                    { character: { ...bea, description: 'PROFILE-{{char}}' }, muted: false, order: 1 }
                ]
            },
            messages: [userMessage('g1', 'group-history')]
        }),
        second: conv('second', 'Second Stage', {
            messages: [
                userMessage('d1', 'earlier-user'),
                assistantMessage('d2', 'earlier-reply')
            ]
        })
    }
};

const stSnapshot = {
    ...nativeSnapshot,
    conversationOrder: ['st-chat', 'st-group'],
    activeConvId: 'st-chat',
    worldBookOrder: ['book-st'],
    worldBooks: {
        'book-st': {
            id: 'book-st',
            entries: {
                '1': {
                    uid: 1, key: [], keysecondary: [], constant: true, selective: false,
                    content: 'WI-BEFORE-MARKER', order: 1, position: 0, disable: false,
                    probability: 100, useProbability: false
                }
            }
        }
    },
    settings: {
        ...settings,
        sillyTavernPreset: {
            prompts: [
                { identifier: 'main', name: 'Main', role: 'system', content: 'ST-MARKER-FIRST {{pick::red::blue}} {{char}}', forbid_overrides: true, marker: false },
                { identifier: 'worldInfoBefore', name: 'World Info Before', role: 'system', content: '', marker: true },
                { identifier: 'charDescription', name: 'Char Description', role: 'system', content: '', marker: true },
                { identifier: 'chatHistory', name: 'Chat History', role: 'system', content: '', marker: true }
            ],
            promptOrder: [
                { identifier: 'main', enabled: true, order: 0 },
                { identifier: 'worldInfoBefore', enabled: true, order: 1 },
                { identifier: 'charDescription', enabled: true, order: 2 },
                { identifier: 'chatHistory', enabled: true, order: 3 }
            ]
        }
    },
    conversations: {
        'st-chat': conv('st-chat', 'Preset Order', {
            character: { ...ada, description: 'ST-CHAR-DESCRIPTION' },
            worldBookIds: ['book-st'],
            messages: [userMessage('t1', 'ST-HISTORY-LINE')]
        }),
        'st-group': conv('st-group', 'Preset Group', {
            character: null,
            group: {
                id: 'st-group-1', name: 'Ada + Bea', replyStrategy: 'list_order', generationMode: 'switch',
                members: [
                    { character: ada, muted: false, order: 0 },
                    { character: bea, muted: false, order: 1 }
                ]
            },
            messages: [userMessage('tg1', 'ST-GROUP-HISTORY'), assistantMessage('tg2', 'ST-OLD-REPLY', { speaker: 'Bea' })]
        })
    }
};

function payloadText(payload) {
    return (payload.messages || []).map(message => {
        const content = message.content;
        if (typeof content === 'string') return content;
        if (!Array.isArray(content)) return '';
        return content.map(part => {
            if (!part) return '';
            if (typeof part === 'string') return part;
            if (typeof part.text === 'string') return part.text;
            if (part.type === 'image_url' || part.image_url) return '[image]';
            return '';
        }).join('\n');
    }).join('\n');
}

async function readConv(page, id) {
    return page.evaluate(async (convId) => {
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('OpenTavernSnapshotDB');
            req.onerror = () => reject(req.error);
            req.onsuccess = () => resolve(req.result);
        });
        try {
            const row = await new Promise((resolve, reject) => {
                const tx = db.transaction('snapshots', 'readonly');
                const req = tx.objectStore('snapshots').get('main');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            const conv = row && row.data && row.data.conversations && row.data.conversations[convId];
            return conv ? JSON.parse(JSON.stringify({
                vars: conv.stLocalVars || {},
                timed: conv._wiTimedEffects || {},
                messageCount: Array.isArray(conv.messages) ? conv.messages.length : 0,
                activeSpeakerName: conv.group && conv.group.activeSpeakerName,
                replyStrategy: conv.group && conv.group.replyStrategy
            })) : null;
        } finally {
            db.close();
        }
    }, id);
}

async function dismissStartup(page) {
    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) await page.locator('#announceGotItBtn').click();
    const onboarding = page.locator('#onboardingDialog');
    if (await onboarding.isVisible().catch(() => false)) await page.locator('#onboardingSkipAllBtn').click();
    const dialog = page.locator('#appDialogModal');
    if (await dialog.isVisible().catch(() => false)) await page.locator('#appDialogOkBtn').click();
}

async function openChat(page, id) {
    const hamburger = page.locator('#hamburgerBtn');
    if (await hamburger.isVisible().catch(() => false)) {
        const sidebarOpen = await page.evaluate(() => document.getElementById('sidebar')?.classList.contains('open'));
        if (!sidebarOpen) await hamburger.click();
    }
    await page.locator(`.conv-item[data-conv-id="${id}"]`).waitFor({ state: 'attached', timeout: 15000 });
    await page.evaluate((convId) => {
        const item = document.querySelector(`.conv-item[data-conv-id="${convId}"]`);
        if (!item) throw new Error('missing conversation ' + convId);
        item.click();
    }, id);
    await page.locator('#chatView:not(.hidden)').waitFor();
    await page.locator('#messageInput').waitFor();
}

async function configureApi(page) {
    await page.locator('#topSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor();
    await page.locator('[data-settings-tab="connection"]').click();
    await page.locator('#apiEndpoint').fill('https://example.test/v1/chat/completions?secret=private');
    await page.locator('#apiKey').fill('sk-phase2-accept');
    await page.locator('#modelName').fill('phase2-fixture');
    await page.locator('#promptContextCapacity').fill('0');
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden' });
}

async function setRange(page, selector, value) {
    await page.locator(selector).evaluate((el, next) => {
        el.value = String(next);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
}

async function openSettings(page, tab) {
    await page.locator('#topSettingsBtn').click();
    await page.locator('#settingsModal:not(.hidden)').waitFor();
    await page.locator(`[data-settings-tab="${tab}"]`).click();
}

async function closeSettings(page) {
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden' });
}

// 窄屏/矮屏（横屏手机）是互斥视图（分段控件），其余视口是内联折叠条；按当前布局选择控件。
async function expandPromptDiagnostics(page) {
    const paneBtn = page.locator('#promptViewerDiagnosticsPaneBtn');
    if (await paneBtn.isVisible()) await paneBtn.click();
    else await page.locator('#promptViewerDiagnosticsToggle').click();
}

// 窄屏下内联折叠条被隐藏，摘要改由分段控件承载；取当前真正可见的那一份。
async function readPromptViewerOverview(page) {
    return page.evaluate(() => {
        const visibleText = (id) => {
            const el = document.getElementById(id);
            return el && el.offsetParent !== null ? el.textContent : '';
        };
        const wide = document.getElementById('promptViewerDiagnosticsOverview');
        return visibleText('promptViewerDiagnosticsOverviewNarrow') ||
            visibleText('promptViewerDiagnosticsOverview') ||
            (wide ? wide.textContent : '') || '';
    });
}

async function readPreview(page) {
    // The prompt button sits at the bottom of the sidebar. A long conversation
    // list pushes it past the viewport, and the sidebar itself does not scroll.
    await page.evaluate(() => document.getElementById('viewPromptBtn').click());
    await page.locator('#promptViewerModal:not(.hidden)').waitFor();
    await page.locator('#promptViewNextBtn').click();
    assert.equal(await page.locator('#promptViewerDiagnosticsToggle').getAttribute('aria-expanded'), 'false');
    const overview = await readPromptViewerOverview(page);
    await expandPromptDiagnostics(page);
    // 窄屏诊断视图会隐藏正文，innerText 对被隐藏元素返回空串，因此统一用 textContent
    const diag = await page.locator('#promptViewerDiagnostics').textContent();
    const body = await page.locator('#promptViewerContent').textContent();
    await page.locator('#promptViewerCloseBtn').click();
    await page.locator('#promptViewerModal').waitFor({ state: 'hidden' });
    return { diag, body, overview };
}

function installRoute(page, requests) {
    return page.route('https://example.test/**', async route => {
        const req = route.request();
        if (req.method() === 'OPTIONS') {
            await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
            return;
        }
        const payload = req.postDataJSON();
        requests.push(payload);
        if (payload.stream) {
            await route.fulfill({
                status: 400, contentType: 'application/json',
                headers: { 'Access-Control-Allow-Origin': '*' },
                body: JSON.stringify({ error: { message: 'stream unsupported' } })
            });
            return;
        }
        const text = payloadText(payload);
        const reply = text.includes('second-user-turn') ? 'fixture reply' :
            (payload.messages || []).some(message => String(message.content || '').includes('<options>')) ? 'second options' :
            'fixture reply';
        await route.fulfill({
            status: 200, contentType: 'application/json',
            headers: { 'Access-Control-Allow-Origin': '*' },
            body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] })
        });
    });
}

async function sendAndWait(page, text, reply) {
    await page.locator('#messageInput').fill(text);
    await page.locator('#sendBtn').click();
    await page.waitForFunction(({ text, reply }) => {
        const body = document.getElementById('messagesContainer')?.textContent || '';
        return body.includes(text) && body.includes(reply);
    }, { text, reply });
}

async function sendGroupAndWait(page, text) {
    const before = await page.locator('#messagesContainer .mes.msg-assistant').count();
    await page.locator('#messageInput').fill(text);
    await page.locator('#sendBtn').click();
    await page.waitForFunction(count => document.querySelectorAll('#messagesContainer .mes.msg-assistant').length > count, before);
    await page.waitForFunction(() => {
        const send = document.getElementById('sendBtn');
        return send && !send.disabled && !send.classList.contains('hidden');
    });
}

const browser = await chromium.launch({ headless: true });
try {
    async function boot(snapshot, viewport) {
        const context = await browser.newContext({ viewport });
        const page = await context.newPage();
        const errors = [];
        const requests = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('dialog', dialog => dialog.accept());
        await installRoute(page, requests);
        await page.addInitScript((raw) => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern-last-backup', String(Date.now()));
            localStorage.setItem('opentavern-data-v1', raw);
        }, JSON.stringify(snapshot));
        await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' });
        // This suite checks prompt behavior against a confirmed primary archive.
        // A localStorage-only copy now waits for explicit recovery approval.
        await page.waitForFunction(() => document.querySelector('.conv-item'));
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
        await page.waitForFunction(() => typeof window.showGlassConfirm === 'function');
        await dismissStartup(page);
        return { context, page, errors, requests };
    }

    async function acceptNative(viewport, full) {
        const { context, page, errors, requests } = await boot(nativeSnapshot, viewport);
        await openChat(page, 'sidefx');
        if (full) await configureApi(page);
        await page.waitForTimeout(700);
        const before = await readConv(page, 'sidefx');
        assert.equal(before.vars.existing, 'keep');
        assert.equal(before.vars.phase2flag, undefined);
        assert.deepEqual(before.timed, {});

        const first = await readPreview(page);
        const second = await readPreview(page);
        assert.equal(second.body, first.body, 'opening the preview twice changes the prompt');
        assert.match(first.body, /STICKY-LORE (alpha|beta)/);
        assert.match(first.diag, /历史条数窗口/);
        assert.match(first.diag, /请求规模：.+约 \d+ token（估算）/);
        assert.match(first.diag, /模型容量未知；估算只供参考，不按 token 自动裁剪/);
        assert.match(first.diag, /character\/worldInfo/);
        assert.doesNotMatch(first.diag, /配置容量：\d+/);
        await page.waitForTimeout(700);
        const afterPreview = await readConv(page, 'sidefx');
        assert.deepEqual(afterPreview.vars, before.vars, 'preview committed macro variables');
        assert.deepEqual(afterPreview.timed, before.timed, 'preview committed world-info timers');
        assert.equal(afterPreview.messageCount, before.messageCount);

        if (!full) {
            assert.deepEqual(errors, []);
            await context.close();
            return;
        }

        await openChat(page, 'window');
        const wide = await readPreview(page);
        assert.match(wide.body, /SUM-ONE-第一段摘要/);
        assert.match(wide.body, /SUM-TWO-第二段摘要/);
        assert.equal(await page.locator('#tokenCount').innerText(), '5', 'recovered legacy summary lowers the raw-message progress count');
        assert.match(wide.body, /OLD-ZH-被窗口裁掉的中文/);
        assert.match(wide.body, /OLD-EN-dropped english/);
        assert.match(wide.body, new RegExp(keepZh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.match(wide.body, /KEEP-EN-recent english/);
        assert.match(wide.body, /KEEP-IMAGE-caption/);
        assert.match(wide.body, /\[图片\]/);
        assert.doesNotMatch(wide.body, /MID-ZH-摘要一覆盖|MID-EN-summary one|LATE-ZH-第二段|LATE-EN-second summary/);
        assert.doesNotMatch(wide.body, /SECOND-STAGE-HIDDEN/);
        assert.match(wide.body, /KEEP-IGNORE-BUDGET/);
        assert.match(wide.body, /SMALL-LORE-FITS/);
        assert.doesNotMatch(wide.body, /HUGE-LORE-SHOULD-TRIM/);
        assert.match(wide.diag, /budget_trimmed/);
        assert.match(wide.diag, /summary/);
        await page.evaluate(() => document.getElementById('viewPromptBtn').click());
        await page.locator('#promptViewerModal:not(.hidden)').waitFor();
        await page.locator('#promptStageSecondBtn').click();
        await expandPromptDiagnostics(page);
        const secondStage = await page.locator('#promptViewerContent').textContent();
        const secondDiag = await page.locator('#promptViewerDiagnostics').textContent();
        assert.match(secondDiag, /第二阶段使用独立上下文设置/);
        assert.match(secondStage, /<options>/);
        assert.match(secondStage, /KEEP-EN-recent english/);
        assert.doesNotMatch(secondStage, /SECOND-STAGE-HIDDEN/);
        assert.doesNotMatch(secondStage, /OLD-ZH-被窗口裁掉的中文/);
        await page.locator('#promptViewerCloseBtn').click();

        await openSettings(page, 'conversation');
        assert.equal(await page.locator('#contextLengthLimitEnabled').isChecked(), true);
        await page.locator('#contextLength').fill('2');
        await closeSettings(page);
        await openChat(page, 'window');
        const narrow = await readPreview(page);
        assert.match(narrow.diag, /2\/\d+ 条进入请求，上限 2 条/);
        assert.match(narrow.body, /KEEP-EN-recent english/);
        assert.match(narrow.body, /KEEP-IMAGE-caption/);
        assert.match(narrow.body, /SUM-ONE-第一段摘要/);
        assert.match(narrow.body, /SUM-TWO-第二段摘要/);
        assert.doesNotMatch(narrow.body, /KEEP-ZH-最近的中文|OLD-ZH|OLD-EN/);
        await openSettings(page, 'conversation');
        await page.locator('#contextLength').fill('20');
        await closeSettings(page);

        await openChat(page, 'sidefx');
        const sentAt = requests.length;
        await sendAndWait(page, 'phase2 hello', 'fixture reply');
        const sent = requests.slice(sentAt).filter(item => item.stream === false);
        assert.equal(sent.length, 1, 'side-effect send');
        assert.equal(sent[0].model, 'phase2-fixture');
        assert.ok(payloadText(sent[0]).includes('phase2 hello'));
        assert.match(payloadText(sent[0]), /STICKY-LORE (alpha|beta)/);
        await page.evaluate(() => document.getElementById('viewPromptBtn').click());
        await page.locator('#promptViewActualBtn').click();
        await expandPromptDiagnostics(page);
        const actualDiag = await page.locator('#promptViewerDiagnostics').textContent();
        const actualBody = await page.locator('#promptViewerContent').textContent();
        assert.match(actualDiag, /phase2-fixture/);
        assert.match(actualDiag, /example\.test\/v1\/chat\/completions/);
        assert.match(actualDiag, /与当前预览不同的消息位置/);
        assert.doesNotMatch(actualDiag, /private|sk-phase2-accept/);
        assert.match(actualBody, /phase2 hello/);
        await page.locator('#promptViewerCloseBtn').click();
        await page.waitForTimeout(800);
        const committed = await readConv(page, 'sidefx');
        assert.equal(committed.vars.phase2flag, 'previewed');
        assert.equal(committed.vars.existing, 'keep');
        assert.ok(Object.keys(committed.timed).length > 0, 'send commits the world-info timer once');

        await openChat(page, 'cont');
        const continueAt = requests.length;
        await page.locator('#messagesContainer .continue-btn').click({ force: true });
        await page.waitForFunction((needle) => {
            const text = document.getElementById('messagesContainer')?.textContent || '';
            return text.includes(needle) && text.includes('fixture reply');
        }, 'continue-assistant-text');
        const continued = requests.slice(continueAt).filter(item => item.stream === false);
        assert.equal(continued.length, 1, 'continue send');
        const continueText = payloadText(continued[0]);
        assert.match(continueText, /continue-assistant-text/);
        assert.match(continueText, /无缝续写/);
        assert.ok(continueText.indexOf('continue-assistant-text') < continueText.lastIndexOf('无缝续写'));

        await openChat(page, 'group');
        const groupPreview = await readPreview(page);
        assert.match(groupPreview.body, /多角色群组对话/);
        assert.match(groupPreview.body, /Ada-personality-marker/);
        assert.match(groupPreview.body, /Bea-personality-marker/);
        const groupAt = requests.length;
        await sendGroupAndWait(page, 'group hello');
        const groupSent = requests.slice(groupAt).filter(item => item.stream === false);
        assert.equal(groupSent.length, 1, 'group send');
        const groupText = payloadText(groupSent[0]);
        assert.match(groupText, /多角色群组对话/);
        assert.match(groupText, /Ada-personality-marker/);
        assert.match(groupText, /Bea-personality-marker/);
        assert.match(groupText, /GROUP-SHARED-Ada \+ Bea/);
        assert.match(groupText, /PROFILE-Ada/);
        assert.match(groupText, /PROFILE-Bea/);
        assert.ok(groupText.includes('group hello'));
        assert.equal(groupSent[0].messages.at(-1).content, '当前主要发言者：Ada');
        assert.equal(groupSent[0].messages.at(-1).role, 'system');
        assert.doesNotMatch(groupSent[0].messages[0].content, /本轮用户特别指定|当前主要发言者：Ada/);
        assert.equal((await readConv(page, 'group')).replyStrategy, 'sticky');

        await sendGroupAndWait(page, 'group second');
        const secondGroupRequest = requests.at(-1);
        assert.equal(secondGroupRequest.messages.at(-1).content, '当前主要发言者：Ada', 'speaker stays Ada without @');

        await page.locator('#composerPlusBtn').click();
        await page.locator('#composerPlusMentionItem').click();
        await page.locator('#groupMentionModal:not(.hidden)').waitFor();
        await page.locator('#groupMentionList > div').nth(1).click();
        await sendGroupAndWait(page, 'group switch');
        const switchedGroupRequest = requests.at(-1);
        assert.equal(switchedGroupRequest.messages.at(-1).content, '当前主要发言者：Bea');
        assert.equal(switchedGroupRequest.messages[0].content, groupSent[0].messages[0].content,
            'switching speakers must not change the shared prompt before history');
        assert.ok(switchedGroupRequest.messages.findIndex(m => String(m.content).includes('group switch')) < switchedGroupRequest.messages.length - 1);

        await sendGroupAndWait(page, 'group after switch');
        const stickyGroupRequest = requests.at(-1);
        assert.equal(stickyGroupRequest.messages.at(-1).content, '当前主要发言者：Bea', 'speaker stays Bea after @');
        assert.equal((await readConv(page, 'group')).activeSpeakerName, 'Bea');

        await openChat(page, 'window');
        const imageAt = requests.length;
        await sendAndWait(page, 'window hello', 'fixture reply');
        const imageSent = requests.slice(imageAt).filter(item => item.stream === false);
        assert.equal(imageSent.length, 1, 'window send');
        const imagePayload = JSON.stringify(imageSent[0]);
        assert.match(imagePayload, /image_url/);
        assert.match(imagePayload, /KEEP-ZH-最近的中文/);
        assert.match(imagePayload, /KEEP-EN-recent english/);
        assert.doesNotMatch(imagePayload, /HUGE-LORE-SHOULD-TRIM/);
        assert.match(imagePayload, /KEEP-IGNORE-BUDGET/);
        assert.match(imagePayload, /SMALL-LORE-FITS/);

        const blockedAt = requests.length;
        await openSettings(page, 'connection');
        await page.locator('#promptContextCapacity').fill('100');
        await closeSettings(page);
        await openChat(page, 'window');
        const blockedPreview = await readPreview(page);
        assert.match(blockedPreview.diag, /配置容量：100 token/);
        assert.match(blockedPreview.diag, /可能超限/);
        assert.match(blockedPreview.overview, /可能超限/);
        assert.match(blockedPreview.body, /KEEP-ZH-最近的中文/);
        await page.locator('#messageInput').fill('should not send');
        await page.locator('#sendBtn').click();
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        assert.match(await page.locator('#appDialogMessage').innerText(), /可能超过配置/);
        await page.locator('#appDialogOkBtn').click();
        assert.equal(requests.length, blockedAt, 'explicit capacity blocks dispatch without trimming the visible history');

        await openSettings(page, 'connection');
        await page.locator('#promptContextCapacity').fill('0');
        await closeSettings(page);
        const unknown = await readPreview(page);
        assert.match(unknown.diag, /模型容量未知/);
        assert.doesNotMatch(unknown.diag, /配置容量：/);

        await openSettings(page, 'conversation');
        await page.locator('#twoStageEnabled').check({ force: true });
        await closeSettings(page);
        await openChat(page, 'second');
        const stageAt = requests.length;
        await sendAndWait(page, 'second-user-turn', 'second options');
        const stageSent = requests.slice(stageAt).filter(item => item.stream === false);
        assert.equal(stageSent.length, 2, 'main request plus second stage');
        assert.ok(payloadText(stageSent[0]).includes('second-user-turn'));
        assert.ok(payloadText(stageSent[0]).includes('earlier-reply'));
        const stageTwo = payloadText(stageSent[1]);
        assert.match(stageTwo, /<options>/);
        assert.match(stageTwo, /fixture reply/);
        assert.doesNotMatch(stageTwo, /earlier-reply/);
        assert.doesNotMatch(stageTwo, /历史条数/);

        assert.deepEqual(errors, []);
        await context.close();
    }

    async function acceptPreset(viewport) {
        const { context, page, errors } = await boot(stSnapshot, viewport);
        await openChat(page, 'st-chat');
        const first = await readPreview(page);
        const second = await readPreview(page);
        assert.equal(second.body, first.body, 'preset preview changes between opens');
        const marker = first.body.indexOf('ST-MARKER-FIRST');
        const lore = first.body.indexOf('WI-BEFORE-MARKER');
        const description = first.body.indexOf('ST-CHAR-DESCRIPTION');
        const history = first.body.indexOf('ST-HISTORY-LINE');
        assert.ok(marker >= 0 && lore > marker && description > lore && history > description,
            'preset order: ' + [marker, lore, description, history].join(','));
        assert.match(first.body, /ST-MARKER-FIRST (red|blue)/);
        assert.match(first.diag, /preset：/);
        assert.match(first.diag, /worldInfo：/);
        assert.match(first.diag, /character：/);
        assert.match(first.diag, /history：/);
        assert.match(first.diag, /模型容量未知/);
        await openChat(page, 'st-group');
        const group = await readPreview(page);
        assert.match(group.body, /ST-GROUP-HISTORY/);
        assert.match(group.body, /ST-MARKER-FIRST (red|blue) Ada \+ Bea/);
        assert.match(group.body, /当前主要发言者：Bea/);
        assert.doesNotMatch(group.body, /本轮主要发言者：Bea/);
        assert.ok(group.body.indexOf('ST-GROUP-HISTORY') < group.body.indexOf('当前主要发言者：Bea'));
        await openChat(page, 'st-chat');
        if (viewport.width < 640) {
            await page.evaluate(() => document.getElementById('viewPromptBtn').click());
            await page.locator('#promptViewerModal:not(.hidden)').waitFor();
            const toggle = page.locator('#promptViewerDiagnosticsToggle');
            const paneDiag = page.locator('#promptViewerDiagnosticsPaneBtn');
            const paneContent = page.locator('#promptViewerContentPaneBtn');
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'diagnostics start collapsed');
            assert.ok(await paneDiag.isVisible(), '窄屏应显示互斥视图切换控件');
            assert.ok(!(await toggle.isVisible()), '窄屏应隐藏内联折叠条');
            await paneDiag.click();
            const diagSizes = await page.evaluate(() => {
                const diagnostics = document.getElementById('promptViewerDiagnostics');
                const content = document.getElementById('promptViewerContent');
                diagnostics.textContent += '\n' + Array.from({ length: 60 }, (_, i) => `preset-item-${i}: 1 条`).join('\n');
                content.textContent += ('\nLong prompt line for scrolling').repeat(80);
                diagnostics.scrollTop = diagnostics.scrollHeight;
                return {
                    diagnosticsHeight: diagnostics.clientHeight,
                    diagnosticsScrollHeight: diagnostics.scrollHeight,
                    diagnosticsScrollTop: diagnostics.scrollTop,
                    contentDisplay: getComputedStyle(content).display
                };
            });
            assert.ok(diagSizes.diagnosticsHeight >= 160, '窄屏诊断视图应占据面板主要高度');
            assert.ok(diagSizes.diagnosticsScrollHeight > diagSizes.diagnosticsHeight);
            assert.ok(diagSizes.diagnosticsScrollTop > 0, 'expanded diagnostics scroll independently');
            assert.equal(diagSizes.contentDisplay, 'none', '诊断视图下正文隐藏，两者互斥');
            await page.locator('#promptStageSecondBtn').click();
            assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'stage switch keeps diagnostics expanded');
            await paneContent.click();
            const contentSizes = await page.evaluate(() => {
                const content = document.getElementById('promptViewerContent');
                // 切换阶段会按新的计划重算预览文本，这里重新注入长文本以验证独立滚动
                content.textContent += ('\nLong prompt line for scrolling').repeat(80);
                content.scrollTop = content.scrollHeight;
                return {
                    contentDisplay: getComputedStyle(content).display,
                    contentHeight: content.clientHeight,
                    contentScrollHeight: content.scrollHeight,
                    contentScrollTop: content.scrollTop
                };
            });
            assert.notEqual(contentSizes.contentDisplay, 'none', '切回正文视图后正文应可见');
            assert.ok(contentSizes.contentHeight >= 160 && contentSizes.contentScrollHeight > contentSizes.contentHeight);
            assert.ok(contentSizes.contentScrollTop > 0, 'prompt remains independently scrollable');
            await page.locator('#promptViewerCloseBtn').click();
            await page.evaluate(() => document.getElementById('viewPromptBtn').click());
            assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'reopening resets diagnostics');
            await page.locator('#promptViewerCloseBtn').click();
        }
        await page.waitForTimeout(700);
        const stored = await readConv(page, 'st-chat');
        assert.deepEqual(stored.vars, {});
        assert.deepEqual(stored.timed, {});
        assert.deepEqual(errors, []);
        await context.close();
    }

    async function acceptPostProcessing() {
        const snapshot = structuredClone(nativeSnapshot);
        snapshot.settings.sillyTavernPreset = { prompts: [], promptOrder: [], assistantPrefill: 'PREFILL-MARKER' };
        const { context, page, errors, requests } = await boot(snapshot, { width: 1280, height: 800 });
        await openChat(page, 'group');
        await configureApi(page);
        await openSettings(page, 'connection');
        assert.equal(await page.locator('#promptPostProcessingMode').inputValue(), 'none');
        await closeSettings(page);

        for (const [mode, expectedLast] of [
            ['none', 'assistant'], ['merge', 'assistant'],
            ['semi', 'assistant'], ['semi_user', 'user']
        ]) {
            await openSettings(page, 'connection');
            await page.locator('#promptPostProcessingMode').selectOption(mode);
            await closeSettings(page);
            await sendGroupAndWait(page, `mode-${mode}`);
            const sent = requests.at(-1);
            assert.equal(sent.messages.at(-1).role, expectedLast, `${mode} final role`);
            if (mode === 'merge') assert.ok(sent.messages.some(message => message.role === 'system' && String(message.content).includes('当前主要发言者')));
            if (mode === 'semi' || mode === 'semi_user') {
                const firstTurn = sent.messages.findIndex(message => message.role !== 'system');
                assert.ok(sent.messages.slice(firstTurn).every(message => message.role !== 'system'), `${mode} has no mid-chat system`);
            }
            if (mode === 'semi_user') {
                assert.match(String(sent.messages.at(-1).content), /当前主要发言者：Ada|当前主要发言者：Bea/);
                assert.match(String(sent.messages.at(-1).content), /PREFILL-MARKER/);
                const preview = await readPreview(page);
                assert.match(preview.body, /=== USER/);
                assert.match(preview.body, /PREFILL-MARKER/);
            }
        }

        await openSettings(page, 'connection');
        assert.equal(await page.locator('#promptPostProcessingMode').inputValue(), 'semi_user', 'setting persists');
        await closeSettings(page);
        await openChat(page, 'cont');
        const continueAt = requests.length;
        await page.locator('#messagesContainer .continue-btn').click({ force: true });
        await page.waitForFunction((needle) => {
            const text = document.getElementById('messagesContainer')?.textContent || '';
            return text.includes(needle) && text.includes('fixture reply');
        }, 'continue-assistant-text');
        const continued = requests.slice(continueAt).filter(item => item.stream === false);
        assert.equal(continued.length, 1);
        assert.equal(continued[0].messages.at(-1).role, 'user');
        assert.ok(continued[0].messages.every((message, index, list) =>
            message.role !== 'system' || list.slice(0, index).every(previous => previous.role === 'system')));
        assert.match(payloadText(continued[0]), /无缝续写[\s\S]*PREFILL-MARKER/);

        await openSettings(page, 'conversation');
        await page.locator('#twoStageEnabled').check({ force: true });
        await closeSettings(page);
        await openChat(page, 'second');
        const stageAt = requests.length;
        await sendAndWait(page, 'second-user-turn', 'second options');
        const stageRequests = requests.slice(stageAt).filter(item => item.stream === false);
        assert.equal(stageRequests.length, 2, 'both generation stages use the selected mode');
        stageRequests.forEach((request, stage) => {
            assert.equal(request.messages.at(-1).role, 'user', `stage ${stage + 1} final role`);
            const firstTurn = request.messages.findIndex(message => message.role !== 'system');
            assert.ok(request.messages.slice(firstTurn).every(message => message.role !== 'system'));
        });
        assert.deepEqual(errors, []);
        await context.close();
    }

    async function acceptPresetPostProcessing() {
        const snapshot = structuredClone(stSnapshot);
        snapshot.settings.promptPostProcessingMode = 'semi_user';
        snapshot.settings.sillyTavernPreset.assistantPrefill = 'ST-PREFILL-MARKER';
        const { context, page, errors, requests } = await boot(snapshot, { width: 1280, height: 800 });
        await openChat(page, 'st-group');
        await configureApi(page);
        await sendGroupAndWait(page, 'preset strict mode');
        const sent = requests.at(-1);
        assert.equal(sent.messages.at(-1).role, 'user');
        const firstTurn = sent.messages.findIndex(message => message.role !== 'system');
        assert.ok(sent.messages.slice(firstTurn).every(message => message.role !== 'system'));
        assert.match(payloadText(sent), /ST-PREFILL-MARKER/);
        assert.match(payloadText(sent), /ST-MARKER-FIRST/);
        assert.deepEqual(errors, []);
        await context.close();
    }

    await acceptNative({ width: 1280, height: 800 }, true);
    await acceptPostProcessing();
    await acceptPresetPostProcessing();
    await acceptNative({ width: 390, height: 844 }, false);
    await acceptPreset({ width: 1280, height: 800 });
    await acceptPreset({ width: 390, height: 844 });
    await acceptPreset({ width: 375, height: 667 });
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
console.log('prompt-phase2-acceptance-browser: passed');

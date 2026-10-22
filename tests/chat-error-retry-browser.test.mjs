/** Reply request retries: actual wire payloads, history, lifecycle and stale dialogs. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const original = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tail = /(\r?\n\}\)\(\);\r?\n<\/script>\r?\n<\/body>)/;
assert.match(original, tail);
// Instrument the served copy only; no product hooks or shortened product timeouts.
const html = original.replace(tail, '\nwindow.__retryTest = { state, appStore, backupAccessCoordinator, persistState, newConversation, loadConversation, getActiveConv, normalizeConversation, renderAll, sendMessage, regenerateMessage, continueMessage, switchResponseVersion, runSecondStageGeneration, setActiveGroupSpeaker, normalizeImportedWorldInfo, applyTranslations, stopGeneration, dialogQueue: () => _appDialogQueue, presetBusy: (value) => { pendingPresetDraft = value ? { status: "saving" } : null; }, localEngine: (engine) => { webllmEngine = engine; webllmCurrentModel = getWebLLMModelId(); } };$1');
const requests = [];
let responses = [];
const sockets = new Set();
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const success = content => ({ content });
const fail = { status: 400, error: 'RETRY_FAILURE' };
const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/')) {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        requests.push(JSON.parse(raw));
        const action = responses.shift() || success('FINAL_REPLY');
        if (action.network) {
            res.writeHead(200, { 'Content-Type': 'application/json' }); res.flushHeaders();
            setTimeout(() => res.destroy(), 50);
            return;
        }
        if (action.partial || action.cot || action.hang) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
            res.flushHeaders();
            if (action.partial || action.cot) res.write('data: ' + JSON.stringify({ choices: [{ delta: {
                content: action.partial || '', reasoning_content: action.cot || ''
            } }] }) + '\n\n');
            if (!action.hang) setTimeout(() => res.destroy(), 100);
            return;
        }
        if (action.gate) await action.gate;
        if (action.delay) await new Promise(resolve => setTimeout(resolve, action.delay));
        res.writeHead(action.status || 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(action.status ? { error: { message: action.error } } : {
            choices: [{ message: { role: 'assistant', content: action.content }, finish_reason: 'stop' }]
        }));
        return;
    }
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); res.end(); return;
    }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': ext === '.html' ? 'text/html; charset=utf-8' :
        ['.js', '.mjs'].includes(ext) ? 'text/javascript; charset=utf-8' :
            ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream' });
    res.end(file === path.join(root, 'index.html') ? html : fs.readFileSync(file));
});
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;
let browser;
const errors = [];

async function load(page) {
    const ready = page.waitForEvent('console', {
        predicate: message => message.text().includes('[Storage] Final load state after init'), timeout: 20000
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await ready;
    if (await page.locator('#announceModal').isVisible()) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }
    await page.evaluate(() => {
        window.__retryEvents = [];
        window.__retryLifecycle = [];
        for (const name of ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED']) {
            document.addEventListener(name, () => {
                window.__retryEvents.push(name);
                const api = window.__retryTest;
                const last = api.getActiveConv()?.messages.at(-1);
                window.__retryLifecycle.push({ name, generating: api.state.isGenerating,
                    content: last?.content, stage: last?.stage });
            });
        }
    });
}
async function fixture(page, { reply = false, group = false, stream = false, twoStage = false, lang = 'zh-CN' } = {}) {
    requests.length = 0;
    responses = [];
    await page.evaluate(async ({ reply, group, stream, twoStage, lang, url, pixel }) => {
        const api = window.__retryTest;
        Object.assign(api.state.settings, {
            lang, apiEndpoint: url + '/api/chat/completions', apiKey: 'fixture', model: 'fixture',
            inferenceBackend: 'remote-api', apiProtocol: 'openai', streamEnabled: stream,
            saveApiKey: false, summaryEnabled: false, twoStageEnabled: twoStage, requestCotEnabled: true,
            contextLength: 50, streamIdleTimeoutSec: 0, streamIdleTimeoutSafeDefaultApplied: true,
            globalWorldBookIds: [], promptContextCapacity: 0
        });
        api.applyTranslations();
        const ada = { name: 'Ada', description: 'Retry fixture {{setvar::retryVar::once}}{{getvar::retryVar}} {{getvar::generationEvent}}' };
        const bea = { name: 'Bea', description: 'Group fixture' };
        api.newConversation(group ? [ada, bea] : ada);
        const conv = api.getActiveConv();
        conv.messages = reply ? [
            { role: 'user', id: 'user-1', content: 'ORIGINAL_USER', attachments: [{ type: 'image', source: 'user', dataUrl: pixel }] },
            { role: 'assistant', id: 'reply-1', stage: 'main', content: 'ORIGINAL_PREFIX', speaker: group ? 'Bea' : undefined }
        ] : [];
        conv.summaries = [];
        api.normalizeConversation(conv);
        if (group) api.setActiveGroupSpeaker(conv, 'Bea');
        api.state.worldBooks['retry-book'] = { id: 'retry-book', name: 'Retry lore', entries: api.normalizeImportedWorldInfo({ entries: {
            0: { uid: 0, key: ['RETRY_USER', 'ORIGINAL_USER'], content: 'RETRY_LORE', scanDepth: 50, sticky: 2, cooldown: 3 }
        } }).entries };
        conv.worldBookIds = ['retry-book'];
        conv._wiCache = null;
        conv._wiTimedEffects = {};
        api.renderAll();
        document.getElementById('messageInput').value = '';
        window.__retryEvents = [];
        window.__retryLifecycle = [];
        await api.persistState(true);
    }, { reply, group, stream, twoStage, lang, url, pixel });
}
const modal = page => page.locator('#appDialogModal');
async function errorDialog(page, initialFocus = true) {
    await page.locator('#appDialogModal:not(.hidden)').waitFor({ timeout: 20000 }).catch(async error => {
        console.error('Missing error dialog:', requests.length, errors, await page.evaluate(() => ({
            generating: window.__retryTest.state.isGenerating, events: window.__retryEvents,
            messages: window.__retryTest.getActiveConv()?.messages,
            modal: document.getElementById('appDialogModal').outerHTML
        })));
        throw error;
    });
    assert.equal(await page.locator('#appDialogOkBtn').innerText(), '重新发送请求');
    if (initialFocus) await page.waitForFunction(() => document.activeElement?.id === 'appDialogCancelBtn');
}
async function snapshot(page) {
    return page.evaluate(() => ({
        conv: structuredClone(window.__retryTest.getActiveConv()),
        events: window.__retryEvents.slice(), lifecycle: window.__retryLifecycle.slice(), generating: window.__retryTest.state.isGenerating
    }));
}
async function send(page, text = 'RETRY_USER') {
    await page.locator('#messageInput').fill(text);
    await page.locator('#sendBtn').click();
}
async function idle(page) {
    await page.waitForFunction(() => !window.__retryTest.state.isGenerating &&
        document.querySelector('#appDialogModal').classList.contains('hidden'));
    await page.evaluate(() => window.__retryTest.persistState(true));
}
async function retry(page) {
    await page.locator('#appDialogOkBtn').click();
    await idle(page);
}
function counts(events) {
    return ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED'].map(name => events.filter(value => value === name).length);
}
async function assertHistory(page, wanted, id) {
    const requestCount = requests.length;
    const before = await snapshot(page);
    const msg = id ? before.conv.messages.find(msg => msg.id === id) : before.conv.messages.at(-1);
    for (const text of wanted) assert.ok(msg.responseVersions.some(version => version.message.content === text), 'history contains ' + text);
    const active = msg.activeResponseVersion;
    const index = before.conv.messages.findIndex(item => item.id === msg.id);
    const partial = msg.responseVersions.findIndex(version => version.message.incomplete);
    assert.ok(partial >= 0, 'incomplete history exists');
    await page.evaluate(({ index, partial }) => window.__retryTest.switchResponseVersion(index, partial), { index, partial });
    assert.equal((await snapshot(page)).conv.messages.find(item => item.id === msg.id).incomplete, true);
    await page.evaluate(({ index, active }) => window.__retryTest.switchResponseVersion(index, active), { index, active });
    assert.equal((await snapshot(page)).conv.messages.find(item => item.id === msg.id).content, msg.content);
    assert.equal(requests.length, requestCount, 'history selection never sends');
    if (await page.locator('#replyHistoryModal').isVisible()) await page.locator('#replyHistoryCloseBtn').click();
}

try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    page.on('console', message => { if (message.type() === 'error' && !message.text().includes('status of 400')) console.error('page:', message.text()); });
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', async dialog => { errors.push('Unexpected native dialog: ' + dialog.message()); await dialog.dismiss(); });
    await load(page);

    // No new send may consume the composer or append a message during a read.
    await fixture(page);
    await page.evaluate(async () => { window.backupLease = await __retryTest.backupAccessCoordinator.acquireRead(); });
    await send(page, 'KEEP_THIS_DRAFT');
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    assert.equal((await snapshot(page)).conv.messages.length, 0);
    assert.equal(await page.locator('#messageInput').inputValue(), 'KEEP_THIS_DRAFT');
    assert.equal(requests.length, 0);
    await page.locator('#appDialogOkBtn').click();
    await page.evaluate(() => backupLease.release());

    // The read must span both stages, including the async gap between them.
    await fixture(page, { twoStage: true });
    let releaseBackupMain, releaseBackupSecond;
    responses = [
        { content: 'BACKUP_MAIN', gate: new Promise(resolve => { releaseBackupMain = resolve; }) },
        { content: 'BACKUP_SECOND', gate: new Promise(resolve => { releaseBackupSecond = resolve; }) }
    ];
    await send(page);
    await page.waitForFunction(() => __retryTest.state.isGenerating);
    await page.evaluate(() => {
        window.backupGranted = false;
        window.backupReading = __retryTest.backupAccessCoordinator.acquireRead().then(lease => {
            window.backupLease = lease; window.backupGranted = true;
        });
    });
    assert.equal(await page.evaluate(() => backupGranted), false);
    releaseBackupMain();
    await page.waitForFunction(() => __retryTest.getActiveConv().messages.some(msg => msg.content === 'BACKUP_MAIN'));
    assert.equal(await page.evaluate(() => backupGranted), false);
    releaseBackupSecond();
    await page.evaluate(() => backupReading);
    assert.equal((await snapshot(page)).conv.messages.at(-1).content, 'BACKUP_SECOND');
    assert.deepEqual(counts((await snapshot(page)).events), [1, 1, 1]);
    await page.evaluate(() => backupLease.release());
    await idle(page);

    // A failure prompt can remain open while export reads; accepting retry
    // cannot mutate/restart until release, and still uses the original payload.
    await fixture(page);
    responses = [fail, success('AFTER_BACKUP')];
    await send(page);
    await errorDialog(page);
    await page.evaluate(async () => { window.backupLease = await __retryTest.backupAccessCoordinator.acquireRead(); });
    await page.locator('#appDialogOkBtn').click();
    await page.waitForFunction(() => __retryTest.backupAccessCoordinator.getState().deferredWrites > 0);
    assert.equal(requests.length, 1);
    assert.equal((await snapshot(page)).generating, false);
    await page.evaluate(() => backupLease.release());
    await page.waitForFunction(() => __retryTest.getActiveConv().messages.at(-1)?.content === 'AFTER_BACKUP');
    await idle(page);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    console.log('backup: send guard, two-stage wait and delayed retry passed');

    // Three dismissal paths and a network failure issue no implicit retries.
    for (const dismissal of ['button', 'escape', 'backdrop']) {
        await fixture(page);
        responses = [dismissal === 'escape' ? { network: true } : fail];
        await send(page);
        await errorDialog(page);
        if (dismissal === 'button') await page.locator('#appDialogCancelBtn').click();
        else if (dismissal === 'escape') await page.keyboard.press('Escape');
        else await page.locator('#appDialogBackdrop').click({ position: { x: 2, y: 2 } });
        await idle(page);
        assert.equal(requests.length, 1);
        assert.deepEqual(counts((await snapshot(page)).events), [1, 1, 1]);
    }
    console.log('retry: dismissals and network errors passed');

    // Public events describe the entire turn, and STARTED still runs before prompt assembly.
    await fixture(page, { twoStage: true });
    let releaseSecond;
    const secondGate = new Promise(resolve => { releaseSecond = resolve; });
    responses = [success('LIFECYCLE_MAIN'), { content: 'LIFECYCLE_SECOND', gate: secondGate }];
    await page.evaluate(() => {
        document.addEventListener('GENERATION_STARTED', () => {
            const conv = window.__retryTest.getActiveConv();
            if (!conv.stLocalVars) conv.stLocalVars = {};
            conv.stLocalVars.generationEvent = 'PUBLIC_START_BEFORE_PROMPT';
        }, { once: true });
    });
    await send(page);
    await page.waitForFunction(() => window.__retryTest.getActiveConv().messages.at(-1)?.content === 'LIFECYCLE_MAIN' && window.__retryTest.state.isGenerating);
    const betweenStages = await snapshot(page);
    assert.deepEqual(betweenStages.events, ['MESSAGE_SENT', 'GENERATION_STARTED'], 'no public end or additional start between stages');
    assert.ok(JSON.stringify(requests[0]).includes('PUBLIC_START_BEFORE_PROMPT'), 'STARTED listeners can affect the initial assembled prompt');
    releaseSecond();
    await idle(page);
    const wholeTurn = await snapshot(page);
    assert.deepEqual(wholeTurn.events, ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED']);
    assert.deepEqual(wholeTurn.lifecycle.at(-1), { name: 'GENERATION_ENDED', generating: false, content: 'LIFECYCLE_SECOND', stage: 'second' });
    console.log('retry: whole-turn event order and pre-assembly STARTED passed');

    await fixture(page, { twoStage: true });
    let releaseRetriedSecond;
    const retriedSecondGate = new Promise(resolve => { releaseRetriedSecond = resolve; });
    responses = [fail, success('RETRIED_MAIN'), { content: 'RETRIED_SECOND', gate: retriedSecondGate }];
    await send(page);
    await errorDialog(page);
    await page.locator('#appDialogOkBtn').click();
    await page.waitForFunction(() => window.__retryTest.getActiveConv().messages.at(-1)?.content === 'RETRIED_MAIN' && window.__retryTest.state.isGenerating);
    assert.deepEqual((await snapshot(page)).events, ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STARTED'], 'retried primary shares its new turn with the second stage');
    releaseRetriedSecond();
    await idle(page);
    const retriedTurn = await snapshot(page);
    assert.deepEqual(retriedTurn.events, ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STARTED', 'GENERATION_ENDED']);
    assert.deepEqual(retriedTurn.lifecycle.at(-1), { name: 'GENERATION_ENDED', generating: false, content: 'RETRIED_SECOND', stage: 'second' });
    assert.deepEqual(requests[0], requests[1]);

    await fixture(page, { stream: true });
    responses = [{ status: 400, error: 'streaming is not supported' }, fail, success('FALLBACK_RETRY_OK')];
    await send(page);
    await errorDialog(page);
    assert.equal(requests.length, 2, 'existing automatic fallback happens before the manual retry dialog');
    await retry(page);
    assert.equal(requests.length, 3);
    assert.deepEqual(requests.map(req => req.stream), [true, false, true]);
    assert.deepEqual(requests[0], requests[2]);
    assert.deepEqual(counts((await snapshot(page)).events), [1, 2, 2]);

    await fixture(page);
    await page.evaluate(() => { window.__retryTest.state.settings.promptContextCapacity = 1; });
    await send(page);
    await page.locator('#appDialogModal:not(.hidden)').waitFor();
    assert.equal(await page.locator('#appDialogCancelBtn').isVisible(), false, 'preflight errors have no retry action');
    assert.equal(requests.length, 0);
    await page.locator('#appDialogOkBtn').click();
    await idle(page);
    console.log('retry: transport fallback and preflight boundary passed');

    // Images, live input, stateful prompt assembly, double activation and exact payload replay.
    await fixture(page);
    await page.evaluate(pixel => {
        const input = document.querySelector('#composerImageInput');
        const file = new File([Uint8Array.from(atob(pixel.split(',')[1]), c => c.charCodeAt(0))], 'pixel.png', { type: 'image/png' });
        const transfer = new DataTransfer(); transfer.items.add(file); input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }, pixel);
    await page.locator('#composerImagePreview:not([hidden])').waitFor();
    responses = [fail, { content: 'FINAL_REPLY', delay: 100 }];
    await send(page);
    await errorDialog(page);
    const failed = await snapshot(page);
    await page.evaluate(() => {
        document.getElementById('messageInput').value = 'UNSENT_DRAFT';
        const button = document.getElementById('appDialogOkBtn'); button.click(); button.click();
    });
    await idle(page);
    const done = await snapshot(page);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1], requests[0]);
    assert.ok(requests[0].messages.some(msg => Array.isArray(msg.content) && msg.content.some(part => part.type === 'image_url')));
    assert.equal(done.conv.messages.length, 2);
    assert.equal(done.conv.messages[0].id, failed.conv.messages[0].id);
    assert.deepEqual(done.conv._wiTimedEffects, failed.conv._wiTimedEffects);
    assert.deepEqual(done.conv.stLocalVars, failed.conv.stLocalVars);
    assert.equal(await page.locator('#messageInput').inputValue(), 'UNSENT_DRAFT');
    assert.deepEqual(counts(done.events), [1, 2, 2]);
    console.log('retry: exact payload, images, draft, assembly effects and double click passed');

    await fixture(page);
    responses = [fail, fail];
    await send(page);
    await errorDialog(page);
    await page.locator('#appDialogOkBtn').dblclick({ delay: 150 });
    await errorDialog(page, false);
    assert.equal(requests.length, 2, 'a physical double click does not activate a rapidly reopened error dialog');
    await page.locator('#appDialogCancelBtn').click();
    await idle(page);

    // Several incomplete generations become recoverable versions, including reasoning-only output.
    for (const cotOnly of [false, true]) {
        await fixture(page, { stream: true });
        responses = [cotOnly ? { cot: 'THOUGHT_ONLY' } : { partial: 'PARTIAL_ONE' }, { partial: 'PARTIAL_TWO' }, success('FINAL_REPLY')];
        await send(page);
        await errorDialog(page);
        const first = (await snapshot(page)).conv.messages.at(-1);
        assert.equal(first.incomplete, true);
        if (cotOnly) assert.equal(first.cot, 'THOUGHT_ONLY');
        await page.locator('#appDialogOkBtn').click();
        await errorDialog(page);
        await retry(page);
        assert.equal(requests.length, 3);
        assert.deepEqual(requests[0], requests[1]); assert.deepEqual(requests[1], requests[2]);
        await assertHistory(page, [cotOnly ? '' : 'PARTIAL_ONE', 'PARTIAL_TWO', 'FINAL_REPLY']);
        await page.evaluate(() => window.__retryTest.persistState(true));
        const id = (await snapshot(page)).conv.id;
        await load(page);
        await page.evaluate(id => window.__retryTest.loadConversation(id), id);
        const restored = (await snapshot(page)).conv.messages.at(-1);
        assert.equal(restored.content, 'FINAL_REPLY');
        assert.ok(restored.responseVersions.some(version => version.message.incomplete));
        assert.equal(await modal(page).isVisible(), false);
    }
    console.log('retry: partial/reasoning-only history, repeated failure and reload passed');

    // Existing operations preserve identity and retry the same logical task.
    for (const kind of ['regenerate', 'continue', 'edit']) {
        await fixture(page, { reply: true, group: true, stream: true });
        responses = [{ partial: 'FAILED_TAIL' }, success('RETRIED')];
        if (kind === 'edit') {
            const bubble = page.locator('[data-message-id="user-1"]');
            await bubble.locator('.msg-wrapper').hover();
            await bubble.locator('[data-action="edit"]').click();
            await bubble.locator('.msg-edit-textarea').fill('EDITED_RETRY_USER');
            await bubble.getByRole('button', { name: '保存并重新生成', exact: true }).click();
        } else await page.evaluate(kind => {
            const api = window.__retryTest;
            (kind === 'continue' ? api.continueMessage : api.regenerateMessage)(1);
        }, kind);
        await errorDialog(page);
        await retry(page);
        assert.equal(requests.length, 2, kind);
        assert.deepEqual(requests[1], requests[0], kind + ' same payload');
        const result = await snapshot(page);
        assert.equal(result.conv.messages.length, 2);
        assert.equal(result.conv.messages[1].id, 'reply-1');
        assert.equal(result.conv.messages[1].speaker, 'Bea');
        assert.equal(result.conv.messages[1].content, kind === 'continue' ? 'ORIGINAL_PREFIXRETRIED' : 'RETRIED');
        assert.deepEqual(counts(result.events), [kind === 'edit' ? 1 : 0, 2, 2]);
        await assertHistory(page, [kind === 'continue' ? 'ORIGINAL_PREFIXFAILED_TAIL' : 'FAILED_TAIL'], 'reply-1');
    }
    console.log('retry: regenerate, continue, edited user and group speaker passed');

    for (const kind of ['regenerate', 'continue']) {
        await fixture(page, { reply: true });
        responses = [fail, success('NO_TOKEN_RETRY')];
        await page.evaluate(kind => {
            const api = window.__retryTest;
            (kind === 'continue' ? api.continueMessage : api.regenerateMessage)(1);
        }, kind);
        await errorDialog(page);
        assert.equal((await snapshot(page)).conv.messages[1].content, 'ORIGINAL_PREFIX', 'failure restores original reply');
        await retry(page);
        assert.equal((await snapshot(page)).conv.messages[1].content, kind === 'continue' ? 'ORIGINAL_PREFIXNO_TOKEN_RETRY' : 'NO_TOKEN_RETRY');
        assert.deepEqual(requests[0], requests[1]);
    }

    // A tokenless failure following a partial continuation must not overwrite its saved history.
    await fixture(page, { reply: true, stream: true });
    responses = [{ partial: 'SAVED_TAIL' }, fail, success('FINAL_TAIL')];
    await page.evaluate(() => window.__retryTest.continueMessage(1));
    await errorDialog(page);
    await page.locator('#appDialogOkBtn').click();
    await errorDialog(page);
    await retry(page);
    await assertHistory(page, ['ORIGINAL_PREFIX', 'ORIGINAL_PREFIXSAVED_TAIL', 'ORIGINAL_PREFIXFINAL_TAIL'], 'reply-1');

    await fixture(page, { stream: true, twoStage: true });
    responses = [success('MAIN_OK'), { partial: 'SECOND_PARTIAL' }, success('SECOND_OK')];
    await send(page);
    await errorDialog(page);
    const secondFailure = await snapshot(page);
    const mainId = secondFailure.conv.messages[1].id;
    assert.equal(secondFailure.conv.messages[2].stage, 'second');
    assert.equal(secondFailure.conv.messages[2].parentId, mainId);
    assert.equal(secondFailure.conv.messages[2].incomplete, true);
    await retry(page);
    const secondDone = await snapshot(page);
    assert.equal(requests.length, 3);
    assert.deepEqual(requests[2], requests[1]);
    assert.equal(secondDone.conv.messages.length, 3);
    assert.equal(secondDone.conv.messages[1].id, mainId);
    assert.equal(secondDone.conv.messages[1].content, 'MAIN_OK');
    assert.equal(secondDone.conv.messages[2].content, 'SECOND_OK');
    assert.equal(secondDone.conv.messages[2].parentId, mainId);
    assert.deepEqual(secondFailure.events, ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED']);
    assert.equal(secondFailure.lifecycle.at(-1).generating, false);
    assert.deepEqual(secondDone.events, ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STARTED', 'GENERATION_ENDED']);
    assert.deepEqual(secondDone.lifecycle.at(-1), { name: 'GENERATION_ENDED', generating: false, content: 'SECOND_OK', stage: 'second' });
    await assertHistory(page, ['SECOND_PARTIAL', 'SECOND_OK']);
    console.log('retry: second-stage-only replay and parent/history links passed');

    // Failed second stages must not schedule a summary that invalidates their retry context.
    await fixture(page, { twoStage: true });
    await page.evaluate(() => {
        const api = window.__retryTest;
        const conv = api.getActiveConv();
        conv.messages = Array.from({ length: 16 }, (_, i) => ({
            id: 'summary-history-' + i, role: i % 2 ? 'assistant' : 'user',
            content: 'SUMMARY_HISTORY_' + i, ...(i % 2 ? { stage: 'main' } : {})
        }));
        api.normalizeConversation(conv);
        Object.assign(api.state.settings, { summaryEnabled: true, summaryThreshold: 8,
            summaryPrompt: 'SUMMARY_SYSTEM_MARKER', summarizeUseMainAPI: true });
        api.renderAll();
    });
    responses = [success('SUMMARY_MAIN'), fail, success('SUMMARY_SECOND'), success('VALID_SUMMARY_AFTER_SUCCESS')];
    await send(page);
    await errorDialog(page);
    await page.waitForTimeout(800); // The existing successful-turn summary delay is 500 ms.
    assert.equal(requests.length, 2, 'failed turn never starts auto-summary');
    assert.equal((await snapshot(page)).conv.summaries.length, 0);
    await retry(page);
    await page.waitForFunction(() => window.__retryTest.getActiveConv().summaries.length === 1);
    assert.equal(requests.length, 4, 'successful retry retains normal auto-summary');
    assert.deepEqual(requests[1], requests[2], 'second stage remains retryable after the summary timer interval');
    assert.ok(JSON.stringify(requests[3]).includes('SUMMARY_SYSTEM_MARKER'));
    assert.equal((await snapshot(page)).conv.summaries[0].text, 'VALID_SUMMARY_AFTER_SUCCESS');
    console.log('retry: failed second-stage summary suppression and successful retry summary passed');

    // An expired queued or visible dialog cannot send into changed context.
    for (const change of ['settings', 'message', 'switch', 'delete', 'preset', 'busy', 'new-generation', 'queue']) {
        await fixture(page);
        let release;
        const gate = change === 'queue' ? new Promise(resolve => { release = resolve; }) : null;
        responses = [{ ...fail, gate }];
        await send(page);
        if (change === 'queue') {
            await page.evaluate(() => {
                window.showGlassAlert('QUEUE_BLOCKER');
                window.__retryQueueBefore = window.__retryTest.dialogQueue();
            });
            release();
            await page.waitForFunction(() => window.__retryTest.dialogQueue() !== window.__retryQueueBefore);
            await page.evaluate(() => { window.__retryTest.state.settings.temperature += 0.1; });
            await page.locator('#appDialogOkBtn').click();
            await page.locator('#appDialogModal:not(.hidden)').waitFor();
            await page.waitForFunction(() => document.getElementById('appDialogMessage').textContent.includes('RETRY_FAILURE'));
            assert.match(await page.locator('#appDialogMessage').innerText(), /对话或请求设置已变化/);
            assert.equal(await page.locator('#appDialogCancelBtn').isVisible(), false, 'expired queued error offers dismissal only');
            assert.equal(await page.locator('#appDialogOkBtn').innerText(), '确定');
            await page.locator('#appDialogOkBtn').click();
            await idle(page);
        } else {
            await errorDialog(page);
            await page.evaluate(change => {
                const api = window.__retryTest;
                const conv = api.getActiveConv();
                if (change === 'settings') api.state.settings.temperature += 0.1;
                if (change === 'message') conv.messages[0].content = 'CHANGED';
                if (change === 'switch') api.newConversation({ name: 'Elsewhere' });
                if (change === 'delete') delete api.state.conversations[conv.id];
                if (change === 'preset') api.presetBusy(true);
                if (change === 'busy') api.state.isGenerating = true;
                if (change === 'new-generation') {
                    document.getElementById('messageInput').value = 'NEW_TURN';
                    api.sendMessage();
                }
            }, change);
            await page.locator('#appDialogOkBtn').click();
            if (change === 'preset') await page.evaluate(() => { window.__retryTest.presetBusy(false); });
            if (change === 'busy') await page.evaluate(() => { window.__retryTest.state.isGenerating = false; });
            await idle(page);
        }
        assert.equal(requests.length, change === 'new-generation' ? 2 : 1, change + ' prevents obsolete replay');
    }
    console.log('retry: stale settings/messages/conversations, busy and queued dialogs passed');

    // Real idle timeout and user-initiated stop retain their distinct behavior.
    await fixture(page, { stream: true });
    await page.evaluate(() => { window.__retryTest.state.settings.streamIdleTimeoutSec = 15; });
    responses = [{ partial: 'IDLE_PARTIAL', hang: true }, success('AFTER_IDLE')];
    await send(page);
    await errorDialog(page);
    await retry(page);
    assert.equal((await snapshot(page)).conv.messages.at(-1).content, 'AFTER_IDLE');
    await fixture(page, { stream: true });
    responses = [{ partial: 'STOP_PARTIAL', hang: true }];
    await send(page);
    await page.waitForFunction(() => !!window.__retryTest.getActiveConv().streamingDraft);
    await page.evaluate(() => window.__retryTest.stopGeneration());
    await idle(page);
    assert.equal(requests.length, 1);
    assert.equal(await modal(page).isVisible(), false);
    console.log('retry: real idle timeout and explicit stop passed');

    // A mocked local engine exercises the real WebLLM transport and retry lifecycle.
    await fixture(page);
    await page.evaluate(() => {
        const api = window.__retryTest;
        api.state.settings.inferenceBackend = 'webllm';
        window.__localRequests = [];
        api.localEngine({ chat: { completions: { create: async req => {
            window.__localRequests.push(structuredClone(req));
            if (window.__localRequests.length === 1) throw new Error('LOCAL_FAILURE');
            return { choices: [{ message: { content: 'LOCAL_OK' } }] };
        } } } });
    });
    await send(page);
    await errorDialog(page);
    await retry(page);
    const localRequests = await page.evaluate(() => window.__localRequests);
    assert.equal(localRequests.length, 2); assert.deepEqual(localRequests[0], localRequests[1]);
    assert.equal((await snapshot(page)).conv.messages.at(-1).content, 'LOCAL_OK');
    console.log('retry: local WebLLM generation failure passed');

    await fixture(page, { twoStage: true });
    await page.evaluate(() => {
        const api = window.__retryTest;
        api.state.settings.inferenceBackend = 'webllm';
        window.__localRequests = [];
        window.__releaseLocalSecond = null;
        api.localEngine({ chat: { completions: { create: async req => {
            window.__localRequests.push(structuredClone(req));
            if (window.__localRequests.length === 1) return { choices: [{ message: { content: 'LOCAL_MAIN' } }] };
            return new Promise(resolve => {
                window.__releaseLocalSecond = () => resolve({ choices: [{ message: { content: 'LOCAL_SECOND' } }] });
            });
        } } } });
    });
    await send(page);
    await page.waitForFunction(() => typeof window.__releaseLocalSecond === 'function');
    assert.deepEqual((await snapshot(page)).events, ['MESSAGE_SENT', 'GENERATION_STARTED'], 'async WebLLM stage setup never ends the primary turn early');
    await page.evaluate(() => window.__releaseLocalSecond());
    await idle(page);
    const localTurn = await snapshot(page);
    assert.deepEqual(localTurn.events, ['MESSAGE_SENT', 'GENERATION_STARTED', 'GENERATION_ENDED']);
    assert.deepEqual(localTurn.lifecycle.at(-1), { name: 'GENERATION_ENDED', generating: false, content: 'LOCAL_SECOND', stage: 'second' });
    console.log('retry: async local two-stage whole-turn events passed');

    const labels = { 'zh-CN': ['确定', '重新发送请求'], 'zh-TW': ['確定', '重新傳送請求'], en: ['OK', 'Resend request'] };
    fs.mkdirSync(path.join(root, 'tmp', 'chat-error-retry'), { recursive: true });
    for (const [lang, expected] of Object.entries(labels)) for (const width of [1280, 320, 390]) {
        await page.setViewportSize({ width, height: 700 });
        await fixture(page, { lang });
        responses = [{ status: 400, error: 'LONG_ERROR '.repeat(500) }];
        await send(page);
        await page.locator('#appDialogModal:not(.hidden)').waitFor();
        assert.deepEqual(await page.locator('#appDialogActions button:visible').allTextContents(), expected);
        for (const selector of ['#appDialogCancelBtn', '#appDialogOkBtn']) {
            const box = await page.locator(selector).boundingBox();
            assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 700, lang + ' ' + width + ' visible actions');
        }
        assert.ok(await page.locator('#appDialogBody').evaluate(el => el.scrollHeight > el.clientHeight));
        if (lang === 'zh-CN' && width === 390) {
            await modal(page).evaluate(el => Promise.all(el.getAnimations({ subtree: true })
                .filter(animation => animation.effect.getComputedTiming().iterations !== Infinity)
                .map(animation => animation.finished.catch(() => {}))));
            await page.screenshot({ path: path.join(root, 'tmp', 'chat-error-retry', 'error-390.png') });
        }
        await page.locator('#appDialogCancelBtn').click();
        await idle(page);
    }
    assert.deepEqual(errors, []);
    console.log('chat-error-retry-browser: all scenarios passed');
} finally {
    if (browser) await browser.close();
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
}

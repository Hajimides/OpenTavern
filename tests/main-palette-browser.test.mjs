/** Colours of existing controls stay equal to main 4d297bb across themes and viewports.
 * --record-main explicitly regenerates the fixture from that commit, never from the working tree.
 * OT_PALETTE_REF serves an older HTML revision to prove the assertions catch a regression.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtureFile = path.join(root, 'tests/fixtures/main-palette.json');
const record = process.argv.includes('--record-main');
const mainCommit = '4d297bbd5f7a0948d437eb04d01c3f24dedab208';
const ref = record ? mainCommit : process.env.OT_PALETTE_REF;
const source = ref ? execFileSync('git', ['show', `${ref}:index.html`], { cwd: root, maxBuffer: 10 * 1024 * 1024 }) : fs.readFileSync(path.join(root, 'index.html'));
const expected = record ? null : JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
const properties = ['color', 'backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'backgroundImage', 'boxShadow', 'outlineColor', 'opacity', 'colorScheme'];
const viewports = [
    { width: 1280, height: 800, touch: false }, { width: 820, height: 1180, touch: true },
    { width: 375, height: 812, touch: true }, { width: 430, height: 820, touch: true }
];
const themes = ['classic', 'new-light', 'new-dark', 'momotalk'];
const selectors = {
    body: 'body', sidebar: '#sidebar', header: '#chatTopBar', title: '#chatTitle',
    send: '#sendBtn', input: '#messageInput', plus: '#composerPlusBtn', newChat: '#newChatBtn',
    worldBook: '#worldBookBtn', worldBookStrategy: '#wiActivationOverrideBtn', authorsNote: '#authorsNoteBtn',
    conversation: '.conv-item.active', avatar: '#sidebar .ot-avatar-fill',
    mention: '#mentionPill', copyPrompt: '#copyPromptBtn', summaryGenerate: '#summaryGenerateBtn',
    dialogue: '.msg-bubble .dialogue-highlight', messageAction: '.msg-actions .msg-action-btn', swipeCount: '.msg-swipe-count',
    settings: '#settingsDialog', settingsTab: '[data-settings-tab="connection"]', endpoint: '#apiEndpoint',
    activeSettingsTab: '.settings-tab-btn.active',
    nativeThemeSelect: '#uiTheme', libraryTab: '#tabMy', inactiveLibraryTab: '#tabPublic',
    language: '#announceModal .lang-btn.active',
    sender: '#paletteSamples .msg-sender-name', gray500: '#paletteSamples .text-zinc-500', gray600: '#paletteSamples .text-zinc-600',
    blue: '#paletteSamples .text-blue-300', primary: '#palettePrimary', filter: '#paletteSamples .filter-btn',
    trust: '#paletteSamples .ot-frontend-trust-btn', cot: '#paletteSamples .msg-cot summary', worldBookMove: '#paletteSamples .world-book-move-btn'
};
const samples = `<div id="paletteSamples">
    <div class="msg-sender-row"><span class="msg-sender-name">Sender</span></div>
    <span class="text-zinc-500">Gray 500</span><span class="text-zinc-600">Gray 600</span><span class="text-blue-300">Blue</span>
    <button id="palettePrimary" class="bg-amber-500 text-white hover:bg-amber-400 active:bg-amber-600">Primary</button>
    <button class="filter-btn bg-amber-500/20">Selected filter</button>
    <div class="ot-frontend-frame-placeholder"><button class="ot-frontend-trust-btn">Trust card</button></div>
    <details class="msg-cot"><summary>Reasoning</summary></details>
    <button class="world-book-move-btn">Move entry</button>
</div>`;
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' })[path.extname(file)] || 'application/octet-stream');
    res.end(file === path.join(root, 'index.html') ? source : fs.readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
const snapshots = {};
const differences = [];
try {
    browser = await chromium.launch({ headless: true });
    for (const viewport of viewports) {
        const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.touch, isMobile: viewport.width < 768 });
        // Resolve the native keyword in an isolated document so application styles cannot
        // override the probe itself. Explicit non-native outline colours remain exact values.
        // Phone emulation can resolve it to either the mobile or the desktop ring colour, and the
        // desktop colour depends on the OS (macOS rgb(0, 95, 204), Linux CI rgb(16, 16, 16)),
        // so both probes count as native.
        const probeNativeRing = async (probeContext) => {
            const probe = await probeContext.newPage();
            await probe.setContent('<span id="nativeRing" style="outline: auto 1px -webkit-focus-ring-color"></span>');
            const color = await probe.locator('#nativeRing').evaluate((el) => getComputedStyle(el).outlineColor);
            await probe.close();
            return color;
        };
        const desktopContext = await browser.newContext();
        const nativeFocusColors = [...new Set([await probeNativeRing(context), await probeNativeRing(desktopContext)])];
        await desktopContext.close();
        await context.addInitScript(() => {
            localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
            localStorage.setItem('opentavern_onboarding_completed_v1', '1');
            localStorage.setItem('opentavern-last-backup', String(Date.now()));
        });
        const page = await context.newPage();
        page.on('dialog', async (dialog) => dialog.accept());
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
        await page.waitForFunction(() => document.querySelector('.lang-btn.active'));
        await page.locator('#importFileInput').setInputFiles({ name: 'palette.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
            spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Palette character', first_mes: '正文。「用于核对对白颜色。」', alternate_greetings: ['第二条开场白。'], tags: ['test'] }
        })) });
        await page.locator('#appDialogOkBtn').waitFor({ state: 'visible' });
        await page.locator('#appDialogOkBtn').click();
        await page.locator('#myCardsGrid .group').filter({ hasText: 'Palette character' }).first().click();
        await page.locator('#chatView').waitFor({ state: 'visible' });
        await page.evaluate((html) => document.getElementById('messagesContainer').insertAdjacentHTML('beforeend', html), samples);
        const cdp = await context.newCDPSession(page);
        await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
        const { root: documentNode } = await cdp.send('DOM.getDocument');
        const settle = async () => {
            await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'
                || animation.effect?.getComputedTiming().iterations === Infinity), null, { timeout: 5000 });
        };
        const pseudo = async (selector, forcedPseudoClasses) => {
            const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: documentNode.nodeId, selector });
            assert.ok(nodeId, 'Missing state target ' + selector);
            await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses });
            await settle();
        };
        for (const theme of themes) {
            await page.evaluate(() => document.getElementById('sidebarSettingsBtn').click());
            await page.locator('[data-settings-tab="interface"]').click();
            await page.selectOption('#uiTheme', theme);
            await page.locator('#settingsCloseBtn').click();
            await page.mouse.move(0, 0);
            await settle();
            const key = `${viewport.width}/${theme}`;
            const rows = {};
            const capture = async (name, selector, pseudoElement = null) => {
                const values = await page.evaluate(({ selector, properties, pseudoElement, phone, nativeFocusColors }) => {
                    const el = document.querySelector(selector);
                    if (!el) throw new Error('Missing palette element ' + selector);
                    const style = getComputedStyle(el, pseudoElement);
                    return properties.map((property) => {
                        if (phone && selector === '#settingsDialog' && property === 'backgroundColor') return '<approved-opaque-phone-surface>';
                        if (property === 'outlineColor' && nativeFocusColors.includes(style.outlineColor)) return '<native-focus-ring>';
                        return style[property];
                    });
                }, { selector, properties, pseudoElement, phone: viewport.width < 768, nativeFocusColors });
                rows[name] = values.join(' | ');
            };
            for (const [name, selector] of Object.entries(selectors)) await capture(name, selector);
            await capture('settingsUnderline', selectors.settingsTab, '::after');
            await capture('activeSettingsUnderline', selectors.activeSettingsTab, '::after');
            await capture('inputPlaceholder', selectors.input, '::placeholder');
            for (const [name, selector] of Object.entries({ newChat: selectors.newChat, messageAction: selectors.messageAction, primary: selectors.primary, trust: selectors.trust, settingsTab: selectors.settingsTab, title: selectors.title, worldBookMove: selectors.worldBookMove, endpoint: selectors.endpoint })) {
                for (const [state, classes] of [['hover', ['hover']], ['active', ['hover', 'active']], ['focus', ['focus', 'focus-visible']]]) {
                    await pseudo(selector, classes);
                    await capture(`${name}/${state}`, selector);
                }
                await pseudo(selector, []);
            }
            // Use the actual send control for enabled and disabled colours without calling an API.
            const wasDisabled = await page.locator(selectors.send).isDisabled();
            await page.locator(selectors.send).evaluate((el) => { el.disabled = false; });
            await settle();
            await capture('send/enabled', selectors.send);
            await pseudo(selectors.send, ['hover']); await capture('send/enabledHover', selectors.send); await pseudo(selectors.send, []);
            await page.locator(selectors.send).evaluate((el, disabled) => { el.disabled = disabled; }, wasDisabled);
            snapshots[key] = rows;
            if (!record) {
                assert.equal(expected.mainCommit, mainCommit);
                for (const [name, actual] of Object.entries(rows)) {
                    if (actual !== expected.snapshots[key][name]) differences.push({ key, name, expected: expected.snapshots[key][name], actual });
                }
                if (viewport.width < 768) {
                    const solid = await page.locator('#settingsDialog').evaluate((el) => getComputedStyle(el).backgroundColor);
                    const solids = { classic: 'rgb(24, 24, 30)', 'new-light': 'rgb(255, 253, 248)', 'new-dark': 'rgb(43, 41, 37)', momotalk: 'rgb(255, 255, 255)' };
                    assert.equal(solid, solids[theme], `${key}: opaque settings exception`);
                }
                const mediaColor = await page.evaluate(() => {
                    const el = document.createElement('span'); el.className = 'ot-on-media text-zinc-100'; document.body.appendChild(el);
                    const color = getComputedStyle(el).color; el.remove(); return color;
                });
                assert.equal(mediaColor, 'rgb(255, 255, 255)', `${key}: media badge stays white`);
                // New settings actions use the restored primary palette, rather than the body ink.
                const done = await page.locator('#settingsDoneBtn').evaluate((el) => ({ fg: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
                if (done.fg !== 'rgb(255, 255, 255)') differences.push({ key, name: 'Done foreground', expected: 'rgb(255, 255, 255)', actual: done.fg });
                if (done.bg !== rows.primary.split(' | ')[1]) differences.push({ key, name: 'Done background', expected: rows.primary.split(' | ')[1], actual: done.bg });
            }
        }
        await context.close();
        console.log(`main-palette: ${viewport.width}px captured`);
    }
    if (record) {
        assert.ok(Object.values(snapshots).some((rows) => Object.values(rows).some((row) => row.includes('<native-focus-ring>'))), 'Native focus ring normalization must be exercised');
        fs.writeFileSync(fixtureFile, JSON.stringify({ mainCommit, properties, viewports, snapshots }, null, 2) + '\n');
        console.log('Recorded fixture exclusively from main ' + mainCommit);
    } else {
        if (differences.length) {
            const out = path.join(root, 'tmp', 'palette-restore'); fs.mkdirSync(out, { recursive: true });
            fs.writeFileSync(path.join(out, `differences-${ref || 'current'}.json`), JSON.stringify(differences, null, 2) + '\n');
            console.error('First colour differences:', JSON.stringify(differences.slice(0, 6), null, 2));
        }
        assert.equal(differences.length, 0, 'Control colours differ from main; details in tmp/palette-restore (fields: ' + properties.join(', ') + ')');
        console.log('main-palette: 16 theme/viewport combinations match main; approved exceptions verified');
    }
} finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

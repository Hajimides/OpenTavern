/**
 * Browser check: library "新建角色" opens a blank editor even when a card is already loaded.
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
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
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

async function dismissGlassDialogs(page, times = 4) {
    const dialog = page.locator('#appDialogModal');
    const ok = page.locator('#appDialogOkBtn');
    for (let i = 0; i < times; i += 1) {
        const visible = await dialog.isVisible().catch(() => false);
        if (!visible) break;
        if (await ok.isVisible().catch(() => false)) {
            await ok.click();
            await dialog.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
        } else {
            break;
        }
    }
}

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
    });
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });

    const announce = page.locator('#announceModal');
    if (await announce.isVisible().catch(() => false)) {
        await page.locator('#announceDontShow').check();
        await page.locator('#announceGotItBtn').click();
    }

    await page.locator('#tabMy').click();
    await page.locator('#myCardsGrid').getByText('导入角色卡', { exact: true }).click();
    await page.locator('#importModal:not(.hidden)').waitFor({ timeout: 8000 });
    await page.locator('#importFileInput').setInputFiles(path.join(root, 'tests', 'fixtures', 'phase0-card-v3.json'));
    await page.waitForFunction(() => {
        const grid = document.getElementById('myCardsGrid');
        const dialog = document.getElementById('appDialogModal');
        const hasCard = !!(grid && /Phase Zero/.test(grid.textContent || ''));
        const dialogOpen = !!(dialog && !dialog.classList.contains('hidden'));
        return hasCard || dialogOpen;
    }, null, { timeout: 15000 });
    await dismissGlassDialogs(page, 6);

    await page.locator('#myCardsGrid').getByText('Phase Zero', { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });

    await page.locator('#myCardsGrid').getByText('新建角色', { exact: true }).click();
    await page.locator('#charEditorModal:not(.hidden)').waitFor({ timeout: 8000 });

    const fieldValues = await page.evaluate(() => ({
        name: document.getElementById('charEditName').value,
        tags: document.getElementById('charEditTags').value,
        description: document.getElementById('charEditDescription').value,
        personality: document.getElementById('charEditPersonality').value,
        scenario: document.getElementById('charEditScenario').value,
        firstMes: document.getElementById('charEditFirstMes').value,
        mesExample: document.getElementById('charEditMesExample').value,
        systemPrompt: document.getElementById('charEditSystemPrompt').value,
        postHistory: document.getElementById('charEditPostHistory').value,
        creatorNotes: document.getElementById('charEditCreatorNotes').value,
        title: document.querySelector('#charEditorModal h2')?.textContent || ''
    }));

    assert.equal(fieldValues.name, '', 'Create mode must not preload the previous card name');
    assert.equal(fieldValues.tags, '', 'Create mode must not preload tags');
    assert.equal(fieldValues.description, '', 'Create mode must not preload description');
    assert.equal(fieldValues.personality, '', 'Create mode must not preload personality');
    assert.equal(fieldValues.scenario, '', 'Create mode must not preload scenario');
    assert.equal(fieldValues.firstMes, '', 'Create mode must not preload first message');
    assert.equal(fieldValues.mesExample, '', 'Create mode must not preload examples');
    assert.equal(fieldValues.systemPrompt, '', 'Create mode must not preload system prompt');
    assert.equal(fieldValues.postHistory, '', 'Create mode must not preload post-history');
    assert.equal(fieldValues.creatorNotes, '', 'Create mode must not preload creator notes');
    assert.equal(await page.locator('#charEditGreetingsList textarea').count(), 0, 'Create mode must start with no alternate greetings');
    assert.equal(await page.locator('#charEditDepthPrompt').inputValue(), '');
    assert.match(fieldValues.title, /创建新角色|New Character/);

    await page.fill('#charEditName', 'Blank Hero');
    await page.fill('#charEditDescription', 'Freshly created');
    await page.fill('#charEditTags', 'new');
    await page.locator('#charEditorSaveBtn').click();
    await page.locator('#charEditorModal').waitFor({ state: 'hidden', timeout: 8000 });

    await page.locator('#myCardsGrid').getByText('Blank Hero', { exact: false }).first().waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('#myCardsGrid').getByText('Phase Zero', { exact: false }).first().waitFor({ state: 'visible', timeout: 8000 });

    await page.locator('#myCardsGrid').getByText('Phase Zero', { exact: false }).first().click();
    await page.waitForSelector('#chatView:not(.hidden)', { timeout: 10000 });
    await page.locator('#charEditBtn').click();
    await page.locator('#charEditorModal:not(.hidden)').waitFor({ timeout: 8000 });
    assert.equal(await page.locator('#charEditName').inputValue(), 'Phase Zero');
    assert.equal(await page.locator('#charEditDescription').inputValue(), 'Original description');
    assert.equal(await page.locator('#charEditGreetingsList textarea').count(), 2);
    assert.equal(await page.locator('#charEditDepthPrompt').inputValue(), 'Keep the lantern lit.');
    assert.match(await page.locator('#charEditorModal h2').innerText(), /编辑角色卡|Edit Character Card/);

    console.log('character-editor-create-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

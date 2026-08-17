/**
 * Browser check: Sgw-style JSONPatch updates affinity, option clicks write
 * into the host composer, and trusted frontends may load HTTPS images/fonts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8771;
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

function createStaticServer(rootDir) {
    return http.createServer((req, res) => {
        try {
            const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
            let rel = decodeURIComponent(url.pathname);
            if (rel.includes('\0') || rel.includes('..')) {
                res.writeHead(400);
                res.end('bad path');
                return;
            }
            if (rel.endsWith('/')) rel += 'index.html';
            const filePath = path.join(rootDir, rel);
            if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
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
}

const server = createStaticServer(root);
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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

    const checks = await page.evaluate(() => {
        const runtime = window.OpenTavernRuntimeDiagnostics;
        const patched = runtime.applyMvuContent({
            stat_data: { 高松灯: { 好感度: 100 }, 千早爱音: { 好感度: 100 } },
            display_data: {},
            schema: {},
            initialized_lorebooks: {}
        }, '<UpdateVariable><JSONPatch>[{"op":"replace","path":"/高松灯/好感度","value":116}]</JSONPatch></UpdateVariable>');
        const source = [
            '<!doctype html><html><head><style>@import url("https://fonts.googleapis.com/css2?family=Inter");</style></head>',
            '<body>',
            '<button id="opt" data-action="走过去帮她翻译">1. 走过去帮她翻译</button>',
            '<img id="hero" src="https://example.com/hero.png" alt="">',
            '<script>',
            'document.getElementById("opt").addEventListener("click", function() {',
            '  var textToAppend = this.getAttribute("data-action");',
            '  try {',
            '    var input = window.parent.document.querySelector("#send_textarea");',
            '    if (input) {',
            '      var currentValue = input.value.trim();',
            '      input.value = currentValue ? currentValue + "\\n" + textToAppend : textToAppend;',
            '      input.dispatchEvent(new Event("input", { bubbles: true }));',
            '    }',
            '  } catch (error) { console.error(error); }',
            '});',
            '<\/script></body></html>'
        ].join('');
        const html = runtime.buildFrontendFrameDocument(source, 'sgw-b', 'm1', patched.data, null, null, {
            'input.write': true,
            'media.remote': true,
            'variables.read': true,
            'message.current.read': true
        });
        runtime.mountTrustedFrontendForTests(source, {
            'input.write': true,
            'media.remote': true,
            'variables.read': true,
            'message.current.read': true
        }, patched.data);
        return {
            affinity: patched.data.stat_data['高松灯']['好感度'],
            patchErrors: patched.patchErrors.length,
            rewritten: html.indexOf('__OT_PARENT_DOCUMENT__') >= 0 && html.indexOf('window.parent.document') < 0,
            cspImages: /img-src data: blob: https:/.test(html),
            cspFonts: /font-src data: https:/.test(html),
            keepsImport: html.indexOf('fonts.googleapis.com') >= 0,
            connectNone: /connect-src 'none'/.test(html)
        };
    });

    assert.equal(checks.affinity, 116);
    assert.equal(checks.patchErrors, 0);
    assert.equal(checks.rewritten, true);
    assert.equal(checks.cspImages, true);
    assert.equal(checks.cspFonts, true);
    assert.equal(checks.keepsImport, true);
    assert.equal(checks.connectNone, true);

    await page.waitForSelector('iframe.ot-sgw-test-frame', { timeout: 8000 });
    const frame = page.frameLocator('iframe.ot-sgw-test-frame');
    await frame.locator('#opt').click();
    await page.waitForFunction(() => {
        const input = document.getElementById('messageInput');
        return input && input.value.indexOf('走过去帮她翻译') >= 0;
    }, null, { timeout: 8000 });

    console.log('sgw-frontend-browser: all assertions passed');
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

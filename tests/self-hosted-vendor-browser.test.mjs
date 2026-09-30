/**
 * Browser check: with every other origin blocked (as on networks where cdn.tailwindcss.com and
 * jsdelivr are unreachable), the page still gets Tailwind and its libraries, so the layout holds.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const PORT = 8816;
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

const appOrigin = `http://127.0.0.1:${PORT}`;
const browser = await chromium.launch();

async function openApp() {
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
    const errors = [];
    const blocked = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = route.request().url();
        if (!url.startsWith(appOrigin)) {
            blocked.push(url);
            return route.abort();
        }
        return route.continue();
    });
    await page.goto(appOrigin + '/index.html', { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => typeof window.showGlassConfirm === 'function', null, { timeout: 20000 });
    return { page, errors, blocked };
}

try {
    const { page, errors, blocked } = await openApp();
    assert.ok(!blocked.some(url => /tailwindcss|purify|marked|json5|js-yaml/.test(url)),
        'no vendor script is requested from another origin: ' + blocked.join(', '));
    const libs = await page.evaluate(() => ({
        tailwind: typeof window.tailwind,
        purify: typeof window.DOMPurify,
        marked: typeof window.marked,
        json5: typeof window.JSON5,
        yaml: typeof window.jsyaml
    }));
    assert.deepEqual(libs, { tailwind: 'object', purify: 'function', marked: 'object', json5: 'object', yaml: 'object' });
    assert.ok(!errors.some(message => /tailwind is not defined/.test(message)), 'Tailwind config ran: ' + errors.join(' | '));

    await page.waitForFunction(() => getComputedStyle(document.getElementById('settingsModal')).display === 'none', null, { timeout: 10000 });
    const layout = await page.evaluate(() => {
        const sidebar = document.getElementById('sidebar');
        return {
            sidebarDisplay: getComputedStyle(sidebar).display,
            sidebarWidth: Math.round(sidebar.getBoundingClientRect().width)
        };
    });
    assert.equal(layout.sidebarDisplay, 'flex', 'Tailwind utilities apply to the sidebar');
    assert.equal(layout.sidebarWidth, 270, 'sidebar keeps its Tailwind width');
    await page.close();
    console.log('self-hosted vendor browser: ok');
} finally {
    await browser.close();
    server.close();
}

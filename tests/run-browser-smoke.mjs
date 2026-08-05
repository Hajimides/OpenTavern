/**
 * Browser smoke runner for Phase 2/3/4 fixtures.
 * Serves the repo on 127.0.0.1:8765 (app) and :8766 (L3 second origin),
 * then drives Chromium via Playwright until each fixture reports pass/fail.
 *
 * Usage: node tests/run-browser-smoke.mjs
 * Optional: node tests/run-browser-smoke.mjs --only phase2,phase4
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const APP_PORT = 8765;
const L3_PORT = 8766;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function contentType(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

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
      if (!filePath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const body = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': contentType(filePath),
        'Cache-Control': 'no-store',
        // L3 broker may fetch same-origin test endpoints from broker origin;
        // simple CORS for loopback smoke.
        'Access-Control-Allow-Origin': '*',
      });
      res.end(body);
    } catch (error) {
      res.writeHead(500);
      res.end(String(error && error.message || error));
    }
  });
}

function listen(server, port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
}

const ALL_CASES = [
  {
    id: 'phase2',
    name: 'Phase 2 L1 browser smoke',
    url: `http://127.0.0.1:${APP_PORT}/tests/fixtures/phase2-browser-smoke.html`,
    timeoutMs: 20000,
  },
  {
    id: 'phase3',
    name: 'Phase 3 L2 isolation smoke',
    url: `http://127.0.0.1:${APP_PORT}/tests/fixtures/phase3-browser-smoke.html`,
    timeoutMs: 30000,
  },
  {
    id: 'phase3-real',
    name: 'Phase 3 real card closure',
    url: `http://127.0.0.1:${APP_PORT}/tests/fixtures/phase3-real-card-closure.html`,
    timeoutMs: 45000,
    requireFile: path.join(repoRoot, 'tmp', 'card-32832.json'),
  },
  {
    id: 'phase4',
    name: 'Phase 4 L3 dual-origin smoke',
    url: `http://127.0.0.1:${APP_PORT}/tests/fixtures/phase4-l3-browser-smoke.html`,
    timeoutMs: 25000,
  },
];

function parseOnly(argv) {
  const idx = argv.indexOf('--only');
  if (idx < 0 || !argv[idx + 1]) return null;
  return new Set(argv[idx + 1].split(',').map((s) => s.trim()).filter(Boolean));
}

async function runCase(browser, testCase) {
  if (testCase.requireFile && !fs.existsSync(testCase.requireFile)) {
    return {
      id: testCase.id,
      name: testCase.name,
      status: 'skipped',
      detail: { error: `missing fixture file: ${testCase.requireFile}` },
    };
  }

  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  const consoleLines = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    consoleLines.push(`[${msg.type()}] ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err && err.message || err));
  });

  try {
    await page.goto(testCase.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(
      () => {
        const el = document.getElementById('result');
        if (!el) return false;
        const status = el.dataset.status;
        return status === 'passed' || status === 'failed';
      },
      { timeout: testCase.timeoutMs }
    );
    const status = await page.getAttribute('#result', 'data-status');
    const text = await page.textContent('#result');
    let detail;
    try {
      detail = JSON.parse(text || '{}');
    } catch {
      detail = { raw: text };
    }
    return {
      id: testCase.id,
      name: testCase.name,
      status,
      detail,
      console: consoleLines.slice(-20),
      pageErrors,
    };
  } catch (error) {
    let partial = null;
    try {
      partial = {
        status: await page.getAttribute('#result', 'data-status'),
        text: await page.textContent('#result'),
      };
    } catch {
      /* ignore */
    }
    return {
      id: testCase.id,
      name: testCase.name,
      status: 'failed',
      detail: {
        error: String(error && error.message || error),
        partial,
        console: consoleLines.slice(-20),
        pageErrors,
      },
    };
  } finally {
    await context.close();
  }
}

async function main() {
  const only = parseOnly(process.argv.slice(2));
  const cases = ALL_CASES.filter((c) => !only || only.has(c.id));
  if (!cases.length) {
    console.error('No cases selected. Known ids:', ALL_CASES.map((c) => c.id).join(', '));
    process.exit(2);
  }

  const appServer = createStaticServer(repoRoot);
  const l3Server = createStaticServer(repoRoot);
  await listen(appServer, APP_PORT);
  await listen(l3Server, L3_PORT);
  console.log(`Serving ${repoRoot}`);
  console.log(`  app origin: http://127.0.0.1:${APP_PORT}`);
  console.log(`  l3 origin:  http://127.0.0.1:${L3_PORT}`);

  const browser = await chromium.launch({ headless: true });
  const results = [];
  try {
    for (const testCase of cases) {
      process.stdout.write(`→ ${testCase.name} ... `);
      const result = await runCase(browser, testCase);
      results.push(result);
      console.log(result.status.toUpperCase());
      if (result.status !== 'passed' && result.status !== 'skipped') {
        console.log(JSON.stringify(result.detail, null, 2));
        if (result.pageErrors?.length) console.log('pageErrors:', result.pageErrors);
        if (result.console?.length) console.log('console tail:', result.console);
      } else if (result.status === 'passed') {
        console.log(JSON.stringify(result.detail, null, 2));
      } else {
        console.log(JSON.stringify(result.detail, null, 2));
      }
    }
  } finally {
    await browser.close();
    await closeServer(appServer);
    await closeServer(l3Server);
  }

  console.log('\n=== Browser smoke summary ===');
  for (const r of results) {
    console.log(`${r.status.padEnd(8)} ${r.id} — ${r.name}`);
  }
  const failed = results.filter((r) => r.status !== 'passed' && r.status !== 'skipped');
  const skipped = results.filter((r) => r.status === 'skipped');
  if (skipped.length) console.log(`Skipped: ${skipped.length}`);
  if (failed.length) {
    console.error(`FAILED: ${failed.length}/${results.length}`);
    process.exit(1);
  }
  console.log(`PASSED: ${results.filter((r) => r.status === 'passed').length}/${results.length - skipped.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

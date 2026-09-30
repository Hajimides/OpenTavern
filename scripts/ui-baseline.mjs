/**
 * UI regression baseline (UI-00).
 *
 * Captures the main pages for every theme × viewport and measures:
 *   - unnamed: interactive controls without an accessible name
 *   - smallTargets: 44×44 touch targets, with explicit compact-phone component sizes below
 *   - lowContrast: text below WCAG AA (4.5:1, or 3:1 for large text)
 *   - layoutIssues: phone header height, overlap, action wrapping and dialog geometry (must be zero)
 * Screenshots and the full report go to tmp/ui-baseline/ (ignored by git).
 *
 * Usage:
 *   node scripts/ui-baseline.mjs            capture + report
 *   node scripts/ui-baseline.mjs --check    also fail if any count exceeds tests/fixtures/ui-baseline-metrics.json
 *   node scripts/ui-baseline.mjs --update   rewrite the committed baseline counts
 *   --only=new-light,momotalk  --viewports=desktop,mobile   restrict the run
 *
 * The baseline records the current state; it does not fail on existing violations.
 * Later changes must not raise any count.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { auditMobileLayout } from '../tests/helpers/mobile-layout-audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tmp', 'ui-baseline');
const baselinePath = path.join(root, 'tests', 'fixtures', 'ui-baseline-metrics.json');
const PORT = 8804;
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
    const hit = args.find((arg) => arg.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3).split(',').filter(Boolean) : null;
};

const THEMES = option('only') || ['classic', 'new-light', 'new-dark', 'momotalk'];
const VIEWPORTS = {
    desktop: { viewport: { width: 1280, height: 800 }, touch: false },
    tablet: { viewport: { width: 820, height: 1180 }, touch: true },
    mobile: { viewport: { width: 375, height: 812 }, touch: true }
};
const viewportNames = option('viewports') || Object.keys(VIEWPORTS);
const SETTINGS_TABS = ['connection', 'conversation', 'memory', 'extensions', 'interface'];
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp'
};

const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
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

// Runs inside the page. Only elements that are on screen and on top (hit-testable) count.
function audit({ touch }) {
    const minTarget = touch ? 44 : 24;
    const onTop = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return false;
        if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
        const s = getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none') return false;
        const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
        const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
        const hit = document.elementFromPoint(x, y);
        if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) return false;
        for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
            if (Number(getComputedStyle(node).opacity) < 0.05) return false;
        }
        return true;
    };
    const describe = (el) => {
        const id = el.id ? '#' + el.id : '';
        const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '';
        const text = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
        return `${el.tagName.toLowerCase()}${id}${cls}${text ? ` "${text}"` : ''}`;
    };
    const accessibleName = (el) => {
        const labelled = el.getAttribute('aria-labelledby');
        if (labelled) {
            const text = labelled.split(/\s+/).map((id) => (document.getElementById(id) || {}).textContent || '').join(' ').trim();
            if (text) return text;
        }
        const direct = el.getAttribute('aria-label') || el.getAttribute('title');
        if (direct && direct.trim()) return direct.trim();
        if (el.labels && el.labels.length) {
            const text = Array.from(el.labels).map((label) => label.textContent).join(' ').trim();
            if (text) return text;
        }
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return (el.getAttribute('placeholder') || '').trim();
        if (el.tagName === 'SELECT') return '';
        const text = (el.textContent || '').trim();
        if (text) return text;
        const img = el.querySelector('img[alt]');
        return img ? img.alt.trim() : '';
    };

    const controls = Array.from(document.querySelectorAll(
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="checkbox"], [role="switch"]'
    )).filter(onTop);
    const unnamed = controls.filter((el) => !accessibleName(el)).map(describe);
    const smallTargets = controls.filter((el) => {
        if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type) && el.labels && el.labels.length) return false;
        const r = el.getBoundingClientRect();
        // PR #12 phone policy: restore main's compact components; tablets still require 44px.
        // Unknown controls retain the usual threshold instead of silently exempting all buttons.
        let target = [minTarget, minTarget];
        if (touch && innerWidth <= 767) {
            const compact = [
                ['#hamburgerBtn, #libraryHamburgerBtn, #chatMessageSearchBtn, #favoritesManagerBtn, #chatMoreBtn, #settingsCloseBtn, #apiSetupBtn', [32, 32]],
                ['#chatTitle', [24, 20]],
                ['.msg-action-btn', [30, 30]],
                ['#charEditBtn, #charExportBtn, #charRemoveBtn', [24, 24]],
                ['.conv-rename-btn, .conv-export-btn, .conv-delete-btn', [20, 20]],
                ['#worldBookBtn, #wiActivationOverrideBtn, #authorsNoteBtn', [28, 28]],
                ['#exportAllBtn, #importConvBtn, #sidebarSettingsBtn, #viewPromptBtn', [24, 29]],
                ['#mentionPillClear', [12, 12]],
                ['.settings-footer-btn', [36, 36]]
            ];
            target = compact.find(([selector]) => el.matches(selector))?.[1] || target;
        }
        return r.width + 0.5 < target[0] || r.height + 0.5 < target[1];
    }).map((el) => {
        const r = el.getBoundingClientRect();
        return `${describe(el)} ${Math.round(r.width)}×${Math.round(r.height)}`;
    });

    const parse = (value) => {
        const m = String(value).match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?/);
        if (!m) return null;
        let a = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (String(m[4]).endsWith('%')) a /= 100;
        return [Number(m[1]), Number(m[2]), Number(m[3]), a];
    };
    const blend = (top, bottom) => {
        const a = top[3];
        return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1);
    };
    const luminance = (c) => {
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const backgroundOf = (el) => {
        const layers = [];
        for (let node = el; node; node = node.parentElement) {
            const s = getComputedStyle(node);
            if (s.backgroundImage && s.backgroundImage !== 'none') return null; // gradient/image: cannot judge
            const c = parse(s.backgroundColor);
            if (c && c[3] > 0) {
                layers.push(c);
                if (c[3] >= 1) break;
            }
        }
        let color = [255, 255, 255, 1];
        if (!layers.length || layers[layers.length - 1][3] < 1) {
            const body = parse(getComputedStyle(document.body).backgroundColor);
            if (body && body[3] >= 1) color = body;
        }
        for (let i = layers.length - 1; i >= 0; i -= 1) color = blend(layers[i], color);
        return color;
    };
    const lowContrast = [];
    const seen = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.nodeValue.trim()) continue;
        const el = node.parentElement;
        if (!el || seen.has(el) || el.closest('script, style, noscript, iframe, svg, [aria-hidden="true"]')) continue;
        seen.add(el);
        if (!onTop(el)) continue;
        const s = getComputedStyle(el);
        const fg = parse(s.color);
        const bg = backgroundOf(el);
        if (!fg || !bg) continue;
        const text = blend(fg, bg);
        const l1 = luminance(text);
        const l2 = luminance(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        const size = parseFloat(s.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) {
            lowContrast.push(`${describe(el)} ${ratio.toFixed(2)}:1 @${size}px`);
        }
    }
    return { unnamed, smallTargets, lowContrast };
}

async function clickIfVisible(locator) {
    if (await locator.isVisible().catch(() => false)) {
        await locator.click();
        return true;
    }
    return false;
}

// Below 768px the sidebar is an off-canvas drawer: present in layout but translated off screen.
async function openSidebarIfNeeded(page) {
    const drawer = await page.evaluate(() => window.innerWidth < 768);
    if (!drawer) return;
    if (await page.locator('#sidebar.open').count()) return;
    for (const id of ['#hamburgerBtn', '#libraryHamburgerBtn']) {
        if (await clickIfVisible(page.locator(id))) break;
    }
    await page.locator('#sidebar.open').waitFor({ state: 'attached', timeout: 5000 });
    await page.waitForTimeout(400); // slide-in transition
}

async function closeSidebarIfOpen(page) {
    if (!(await page.locator('#sidebar.open').count())) return;
    const drawer = await page.evaluate(() => window.innerWidth < 768);
    if (!drawer) return;
    await page.locator('#sidebarBackdrop').click({ position: { x: 360, y: 400 }, force: true });
    await page.waitForFunction(() => !document.getElementById('sidebar').classList.contains('open'), null, { timeout: 5000 });
    await page.waitForTimeout(400);
}

async function openSettings(page) {
    if (!(await clickIfVisible(page.locator('#topSettingsBtn')))) {
        await openSidebarIfNeeded(page);
        await page.locator('#sidebarSettingsBtn').click();
    }
    await page.locator('#settingsModal:not(.hidden)').waitFor({ timeout: 8000 });
}

async function closeSettings(page) {
    await page.locator('#settingsCloseBtn').click();
    await page.locator('#settingsModal').waitFor({ state: 'hidden', timeout: 5000 });
    await closeSidebarIfOpen(page);
}

async function setTheme(page, theme) {
    await openSettings(page);
    await page.locator('[data-settings-tab="interface"]').click();
    await page.selectOption('#uiTheme', theme);
    await closeSettings(page);
    await page.waitForFunction((t) => t === 'classic'
        ? !/theme-(new-light|new-dark|momotalk)/.test(document.body.className)
        : document.body.classList.contains('theme-' + t), theme, { timeout: 5000 });
}

async function settle(page) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForTimeout(250);
}

async function runCombination(browser, theme, viewportName) {
    const { viewport, touch } = VIEWPORTS[viewportName];
    const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: viewportName === 'mobile' });
    await context.addInitScript(() => {
        localStorage.setItem('opentavern_disclaimer_acknowledged_v1', '1');
        localStorage.setItem('opentavern_onboarding_completed_v1', '1');
        localStorage.setItem('opentavern-last-backup', String(Date.now()));
    });
    const page = await context.newPage();
    const results = {};
    const capture = async (name) => {
        await settle(page);
        const key = `${theme}/${viewportName}/${name}`;
        await page.screenshot({ path: path.join(outDir, `${theme}-${viewportName}-${name}.png`) });
        results[key] = await page.evaluate(audit, { touch });
        results[key].layoutIssues = await page.evaluate(auditMobileLayout);
    };

    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.lang-btn[aria-pressed="true"]') && typeof window.showOnboardingWizard === 'function', null, { timeout: 20000 });
    await setTheme(page, theme);

    await page.locator('#tabPublic').click();
    await capture('library-public');
    await page.locator('#publicSeriesGrid > *').first().click();
    await page.locator('#publicCardsGrid > *').first().waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(600);
    await capture('library-series');
    await page.locator('#publicCardsGrid > *').first().click();
    await page.locator('#publicCardDetailModal:not(.hidden)').waitFor({ timeout: 8000 });
    await capture('card-detail');
    await page.locator('#publicDetailImport').click();
    await page.locator('#chatView').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#messagesContainer .msg-wrapper').first().waitFor({ state: 'attached', timeout: 8000 });
    // The import toast is transient; wait it out so captures do not depend on timing.
    await page.waitForFunction(() => !document.querySelector('#otToastRegion .ot-toast') && !Array.from(document.querySelectorAll('body > div.fixed'))
        .some((el) => /成功导入/.test(el.textContent || '')), null, { timeout: 10000 });
    await capture('chat');

    await openSettings(page);
    for (const tab of SETTINGS_TABS) {
        await page.locator(`[data-settings-tab="${tab}"]`).click();
        await capture(`settings-${tab}`);
    }
    await closeSettings(page);

    await openSidebarIfNeeded(page);
    await page.locator('#worldBookBtn').click();
    await page.locator('#worldBookModal:not(.hidden)').waitFor({ timeout: 8000 });
    await capture('world-book');
    await page.locator('#wiCloseBtn').click();
    await page.locator('#worldBookModal').waitFor({ state: 'hidden', timeout: 5000 });
    await closeSidebarIfOpen(page);

    await openSidebarIfNeeded(page);
    await page.locator('#sidebarCloseBtn').click();
    await page.locator('#libraryView').waitFor({ state: 'visible', timeout: 8000 });
    await closeSidebarIfOpen(page);
    await page.locator('#tabMy').click();
    await capture('library-my');

    await context.close();
    return results;
}

fs.mkdirSync(outDir, { recursive: true });
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const report = {};
try {
    for (const theme of THEMES) {
        for (const viewportName of viewportNames) {
            process.stdout.write(`${theme}/${viewportName} … `);
            Object.assign(report, await runCombination(browser, theme, viewportName));
            process.stdout.write('done\n');
        }
    }
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
}

const counts = {};
const totals = { unnamed: 0, smallTargets: 0, lowContrast: 0, layoutIssues: 0 };
for (const [key, result] of Object.entries(report)) {
    counts[key] = {};
    for (const metric of Object.keys(totals)) {
        counts[key][metric] = result[metric].length;
        totals[metric] += result[metric].length;
    }
}
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ totals, counts, details: report }, null, 2));
console.log('totals', totals, `(${Object.keys(report).length} captures, details in tmp/ui-baseline/report.json)`);
if (totals.layoutIssues) {
    console.error('Phone layout regressions:', Object.fromEntries(Object.entries(report).filter(([, value]) => value.layoutIssues.length).map(([key, value]) => [key, value.layoutIssues])));
    process.exitCode = 1;
}

if (flag('update') && !totals.layoutIssues) {
    const previous = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : {};
    const merged = { ...previous, ...counts };
    fs.writeFileSync(baselinePath, JSON.stringify(Object.fromEntries(Object.entries(merged).sort()), null, 2) + '\n');
    console.log('baseline updated:', path.relative(root, baselinePath));
}

if (flag('check')) {
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const regressions = [];
    for (const [key, metrics] of Object.entries(counts)) {
        const base = baseline[key];
        if (!base) {
            regressions.push(`${key}: no baseline entry (run with --update after review)`);
            continue;
        }
        for (const [metric, value] of Object.entries(metrics)) {
            if (value > base[metric]) regressions.push(`${key} ${metric}: ${base[metric]} → ${value}`);
        }
    }
    if (regressions.length) {
        console.error('UI baseline regressions:\n  ' + regressions.join('\n  '));
        process.exitCode = 1;
    } else {
        console.log('ui-baseline: no metric above baseline');
    }
}

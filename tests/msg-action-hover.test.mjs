/**
 * New workspace themes must keep message-action hover tints, including copy/edit/delete.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// UI-13: one theme-workspace rule now serves new-light, new-dark and momotalk; the computed
// hover colours for both workspace themes are checked in the browser below.
assert.match(source, /body\.theme-workspace \.msg-action-btn:hover/);
assert.match(source, /body\.theme-workspace \.msg-action-btn\.copy-btn:hover/);
assert.match(source, /body\.theme-workspace \.msg-action-btn\.edit-btn:hover/);
assert.match(source, /body\.theme-workspace \.msg-action-btn\.del-btn:hover/);

const styleMatch = source.match(/<style\b[^>]*>([\s\S]*?)<\/style>/i);
assert.ok(styleMatch, 'missing inline stylesheet');
const styles = styleMatch[1];
assert.ok(styles.includes('.msg-action-btn.copy-btn:hover'), 'missing base copy hover');

function rgb(r, g, b) {
    return 'rgb(' + r + ', ' + g + ', ' + b + ')';
}

function parseRgb(value) {
    const match = String(value || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    assert.ok(match, 'expected rgb color, got ' + value);
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function colorsClose(value, expected, delta) {
    const actual = parseRgb(value);
    const target = parseRgb(expected);
    for (let i = 0; i < 3; i += 1) {
        assert.ok(
            Math.abs(actual[i] - target[i]) <= delta,
            'color ' + value + ' not close to ' + expected
        );
    }
}

const probeHtml = `<!DOCTYPE html>
<html>
<head><style>${styles}</style></head>
<body>
  <button class="msg-action-btn copy-btn" id="copy">c</button>
  <button class="msg-action-btn edit-btn" id="edit">e</button>
  <button class="msg-action-btn del-btn" id="del">d</button>
  <button class="msg-action-btn fav-btn" id="fav">f</button>
  <button class="msg-action-btn retry-btn" id="retry">r</button>
  <button class="msg-action-btn continue-btn" id="continue">n</button>
  <button class="msg-action-btn history-btn" id="history">h</button>
</body>
</html>`;

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(probeHtml, { waitUntil: 'domcontentloaded' });

    await page.addStyleTag({ content: '.msg-action-btn { transition: none !important; }' });

    async function readButton(id, hover) {
        if (hover) await page.locator('#' + id).hover();
        else await page.mouse.move(0, 0);
        return page.locator('#' + id).evaluate((el) => {
            const styles = getComputedStyle(el);
            return {
                color: styles.color,
                background: styles.backgroundColor,
                border: styles.borderTopColor
            };
        });
    }

    async function assertHoverTint(themeClass, id, expectedColor) {
        await page.evaluate((nextClass) => {
            document.body.className = nextClass;
        }, themeClass);
        const rest = await readButton(id, false);
        const hover = await readButton(id, true);
        assert.notEqual(hover.color, rest.color, themeClass + ' ' + id + ' hover color should change');
        colorsClose(hover.color, expectedColor, 2);
        const restBg = parseRgb(rest.background);
        const hoverBg = parseRgb(hover.background);
        const restTint = restBg[0] + restBg[1] + restBg[2];
        const hoverTint = hoverBg[0] + hoverBg[1] + hoverBg[2];
        assert.notEqual(hoverTint, restTint, themeClass + ' ' + id + ' hover background should change');
    }

    // Body classes as applyUiTheme() sets them (UI-13 structural classes included).
    for (const theme of ['theme-workspace theme-light theme-new-light', 'theme-workspace theme-dark theme-new-dark']) {
        await assertHoverTint(theme, 'copy', rgb(96, 165, 250));
        await assertHoverTint(theme, 'edit', rgb(167, 139, 250));
        await assertHoverTint(theme, 'del', rgb(248, 113, 113));
        await assertHoverTint(theme, 'continue', rgb(52, 211, 153));
        await page.evaluate((nextClass) => {
            document.body.className = nextClass;
        }, theme);
        const favHover = await readButton('fav', true);
        const retryHover = await readButton('retry', true);
        colorsClose(favHover.color, rgb(213, 108, 78), 2);
        colorsClose(retryHover.color, rgb(213, 108, 78), 2);
    }

    await page.close();
} finally {
    await browser.close();
}

console.log('msg-action-hover: copy/edit/delete theme hovers match other action buttons');

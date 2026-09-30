/**
 * Source check (UI-13): themes are token sets over shared structural classes.
 * - :root (classic) and each workspace theme define the same semantic tokens.
 * - Shared overrides use body.theme-workspace / theme-light / theme-dark; body.theme-new-light and
 *   body.theme-new-dark only carry token blocks (and the workspace font).
 * - Tailwind exposes semantic colours backed by the tokens.
 * - applyUiTheme() and the first-paint script set the structural classes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const css = source.slice(source.indexOf('<style>'), source.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');

function blocksFor(selector) {
    const out = [];
    const re = new RegExp('(^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}', 'g');
    let m;
    while ((m = re.exec(css))) out.push(m[2]);
    return out.join('\n');
}

const TOKENS = ['--ot-bg', '--ot-bg-soft', '--ot-panel', '--ot-panel-muted', '--ot-border', '--ot-border-strong',
    '--ot-ink', '--ot-ink-muted', '--ot-ink-faint', '--ot-accent-soft', '--ot-focus', '--ot-danger',
    '--ot-brand', '--ot-brand-rgb', '--ot-brand-text', '--ot-brand-strong', '--ot-on-brand'];
for (const selector of [':root', 'body.theme-new-light', 'body.theme-new-dark', 'body.theme-momotalk']) {
    const block = blocksFor(selector);
    const missing = TOKENS.filter((token) => !new RegExp(token.replace(/-/g, '\\-') + '\\s*:').test(block));
    assert.deepEqual(missing, [], `${selector} must define every semantic token`);
}

const legacySelectors = (css.match(/body\.theme-new-(light|dark)\b[^,{]*/g) || []).map((s) => s.trim());
assert.ok(legacySelectors.every((s) => /^body\.theme-new-(light|dark)$/.test(s)),
    'body.theme-new-light / -dark only name token blocks now: ' + legacySelectors.filter((s) => !/^body\.theme-new-(light|dark)$/.test(s)).slice(0, 5).join(' | '));
const structural = (css.match(/body(?:\.[\w-]+)*\.theme-(workspace|light|dark)\b/g) || []).length;
assert.ok(structural > 150 && structural <= 250, `theme override selectors stay consolidated (was 443 before UI-13, now ${structural})`);

assert.match(source, /colors: \{\s*surface: 'var\(--ot-panel\)'/, 'Tailwind semantic colours map to tokens');
for (const name of ['ink', 'ink-muted', 'brand-text', 'brand-strong', 'on-brand', 'line', 'danger']) {
    assert.match(source, new RegExp(`'?${name}'?: 'var\\(--ot-`), `Tailwind colour ${name} is token-backed`);
}

assert.match(source, /classList\.add\('theme-workspace', value === 'new-dark' \? 'theme-dark' : 'theme-light', 'theme-' \+ value\)/);
assert.match(source, /classList\.add\('theme-workspace', theme === 'new-dark' \? 'theme-dark' : 'theme-light', 'theme-' \+ theme\)/,
    'first-paint script sets the same structural classes');
assert.doesNotMatch(source, /classList\.contains\('theme-new-light'\) \|\| document\.body\.classList\.contains\('theme-new-dark'\)/,
    'theme checks use theme-workspace');

// Migrated components read tokens directly; their per-theme colour overrides are gone.
assert.match(css, /\.settings-tab-btn \{[^}]*color: var\(--ot-ink-muted\)/);
assert.match(css, /\.settings-tab-btn\.active \{ color: var\(--ot-brand-text\); \}/);
assert.match(css, /\.lang-btn\.active \{\s*background: var\(--ot-brand-strong\);\s*color: var\(--ot-on-language\);/);
assert.match(css, /--ot-on-language: #000000;/, 'classic language selection keeps main\'s black text');
assert.match(css, /--ot-on-language: var\(--ot-on-brand\);/, 'workspace language selection follows its white button text');
assert.doesNotMatch(css, /theme-workspace \.settings-tab-btn(?:\.active)?(?::hover)? \{ color:/);
assert.doesNotMatch(css, /theme-workspace \.lang-btn\.active \{/);

console.log('theme-tokens: ok (' + structural + ' structural theme selectors)');

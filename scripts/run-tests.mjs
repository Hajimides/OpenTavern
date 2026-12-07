import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = path.join(root, 'tests');
const mode = process.argv[2] || 'core';
const communityNames = new Set(['community-set3-compat.test.mjs', 'community-sqk-compat.test.mjs']);
const coreBrowserNames = new Set([
    'anthropic-protocol-browser.test.mjs',
    'authors-note-dialog-browser.test.mjs',
    'blank-conversation-create-browser.test.mjs',
    'card-library-browser.test.mjs',
    'chat-error-retry-browser.test.mjs',
    'color-scheme-browser.test.mjs',
    'context-limit-and-summary-defaults-browser.test.mjs',
    'control-labels-browser.test.mjs',
    'corner-radius-browser.test.mjs',
    'empty-states-browser.test.mjs',
    'first-run-overlays-browser.test.mjs',
    'global-world-book-binding-browser.test.mjs',
    'icon-buttons-browser.test.mjs',
    'main-palette-browser.test.mjs',
    'message-edit-browser.test.mjs',
    'message-search-browser.test.mjs',
    'modal-stack-browser.test.mjs',
    'mobile-layout-browser.test.mjs',
    'preset-quick-switch-label-browser.test.mjs',
    'preset-status-bar-render.test.mjs',
    'prompt-phase2-acceptance-browser.test.mjs',
    'prompt-phase2-browser.test.mjs',
    'prompt-viewer-diagnostics-layout-browser.test.mjs',
    'reading-layout-browser.test.mjs',
    'self-hosted-vendor-browser.test.mjs',
    'settings-interaction-browser.test.mjs',
    'storage-rollback-browser.test.mjs',
    'summary-xss-browser.test.mjs',
    'theme-tokens-browser.test.mjs',
    'top-bar-layout-browser.test.mjs',
    'touch-focus-actions-browser.test.mjs',
    'ui-theme-momotalk-browser.test.mjs',
    'world-info-activation-override-browser.test.mjs'
]);
if (!['core', 'browser', 'browser-core', 'community'].includes(mode)) {
    console.error('Usage: node scripts/run-tests.mjs core|browser|browser-core|community');
    process.exit(2);
}

const files = fs.readdirSync(testsDir)
    .filter(name => name.endsWith('.test.mjs'))
    .sort()
    .filter(name => {
        const browser = fs.readFileSync(path.join(testsDir, name), 'utf8').includes("from 'playwright'");
        if (mode === 'community') return communityNames.has(name);
        if (mode === 'core') return !browser && !communityNames.has(name);
        if (mode === 'browser-core') return coreBrowserNames.has(name);
        return browser;
    });

let passed = 0;
let skipped = 0;
let failed = 0;
for (const name of files) {
    const result = spawnSync(process.execPath, [path.join(testsDir, name)], {
        cwd: root,
        encoding: 'utf8',
        timeout: browserTimeout(name),
        maxBuffer: 8 * 1024 * 1024
    });
    const output = [result.stdout, result.stderr].filter(Boolean).join('').trim();
    const optionalSkipped = mode === 'community' && /skipped \(/.test(output);
    const label = result.status === 0 ? (optionalSkipped ? 'SKIP' : 'PASS') : 'FAIL';
    console.log(`${label} ${name}`);
    if (optionalSkipped) {
        skipped++;
        console.log(output.split('\n').find(line => line.includes('skipped (')));
    } else if (result.status === 0) {
        passed++;
    } else {
        failed++;
        console.error(output || String(result.error || 'No test output'));
    }
}
console.log(`${mode}: ${passed} passed, ${skipped} skipped, ${failed} failed`);
if (failed) process.exitCode = 1;

function browserTimeout(name) {
    if (mode === 'core' || mode === 'community') return 60000;
    if (name === 'mobile-layout-browser.test.mjs' || name === 'main-palette-browser.test.mjs') return 240000;
    return name.includes('phase') ? 180000 : 120000;
}

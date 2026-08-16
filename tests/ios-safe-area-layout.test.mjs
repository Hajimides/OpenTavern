/**
 * iPhone Home Screen must not stack column safe-area padding on top of
 * the composer inset — that left a large empty band under the input.
 *
 * Focusing the composer pins the shell to the visual viewport so Safari
 * cannot scroll the textarea to the top. Blur restores the last closed
 * height immediately instead of waiting for the keyboard animation.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const columnStart = source.indexOf('#main-layout > .flex-1 {');
const columnEnd = source.indexOf('#sidebar {', columnStart);
assert.ok(columnStart >= 0 && columnEnd > columnStart, 'Missing main-column safe-area rule');
const columnCss = source.slice(columnStart, columnEnd);
assert.match(columnCss, /padding-top:\s*var\(--safe-top\)/);
assert.doesNotMatch(columnCss, /padding-bottom:\s*var\(--safe-bottom\)/, 'Main column must not also consume the bottom safe area');

assert.match(source, /#chatView \.ot-composer \{[\s\S]*?padding-bottom:\s*calc\(0\.75rem \+ var\(--safe-bottom\)\)/);
assert.match(source, /html\.keyboard-open #chatView \.ot-composer \{[\s\S]*?padding-bottom:\s*0\.75rem/);
assert.match(source, /class="ot-composer /);
assert.match(source, /function updateAppHeight\(/);
assert.match(source, /visualViewport\.addEventListener\('resize', updateAppHeight\)/);
assert.match(source, /function restoreClosedAppViewport\(/);
assert.match(source, /lastClosedAppHeight/);
assert.match(source, /appViewportMode === 'closing'/);
assert.match(source, /--app-top/);
assert.match(source, /html \{[\s\S]*?position:\s*fixed/);
assert.match(source, /body \{[\s\S]*?position:\s*fixed/);
assert.doesNotMatch(source, /interactive-widget=resizes-content/, 'resizes-content delays dismiss height');
assert.doesNotMatch(source, /setTimeout\(updateAppHeight, 300\)/, 'do not re-apply the shrunken height after blur');

const shaderStart = source.indexOf('// ==================== WebGL Background ====================');
assert.ok(source.indexOf('function updateAppHeight()') < shaderStart, 'Viewport height must update even when WebGL fails');

console.log('ios-safe-area-layout: all assertions passed');

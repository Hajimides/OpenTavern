/**
 * iPhone Home Screen must not stack column safe-area padding on top of
 * the composer inset — that left a large empty band under the input.
 *
 * Keyboard feel matches the backup: size the shell from innerHeight only.
 * Following visualViewport shrinks the page with the keyboard and lets
 * Safari shove the composer to the top.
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
assert.match(source, /class="ot-composer /);
assert.match(source, /function updateAppHeight\(/);
assert.match(source, /var h = window\.innerHeight/);
assert.doesNotMatch(source, /visualViewport\.height/);
assert.doesNotMatch(source, /html\.keyboard-open/);
assert.doesNotMatch(source, /function restoreClosedAppViewport\(/);
assert.doesNotMatch(source, /--app-top/);

const heightFn = source.slice(
    source.indexOf('function updateAppHeight()'),
    source.indexOf('// ==================== WebGL Background ====================')
);
assert.match(heightFn, /window\.innerHeight/);
assert.doesNotMatch(heightFn, /visualViewport/);

const shaderStart = source.indexOf('// ==================== WebGL Background ====================');
assert.ok(source.indexOf('function updateAppHeight()') < shaderStart, 'Viewport height must update even when WebGL fails');

console.log('ios-safe-area-layout: all assertions passed');

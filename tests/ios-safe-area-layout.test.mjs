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
import vm from 'node:vm';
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
assert.match(source, /html\.keyboard-open #chatView \.ot-composer/);
assert.match(source, /function restoreClosedAppViewport\(/);

const heightFn = source.slice(
    source.indexOf('function updateAppHeight()'),
    source.indexOf('// ==================== WebGL Background ====================')
);
assert.match(heightFn, /readAppViewportSize\(\)/);
assert.match(heightFn, /focused && inset > 80/);
assert.match(heightFn, /applyAppViewport\(inner, 0, 0, false\)/);

const styles = new Map();
const classes = new Set();
const textarea = { tagName: 'TEXTAREA' };
const body = {};
const document = {
    body,
    documentElement: {
        style: { setProperty: (name, value) => styles.set(name, value) },
        classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) }
    },
    activeElement: body
};
const window = {
    innerHeight: 800,
    visualViewport: { height: 500, offsetTop: 12, offsetLeft: 0 },
    scrollX: 0,
    scrollY: 0
};
const context = { document, window, isFinite, Math, Number, lastClosedAppHeight: 800 };
vm.createContext(context);
const viewportStart = source.indexOf('function isAppEditableFocus()');
vm.runInContext(source.slice(viewportStart, source.indexOf('function onAppEditableFocus()', viewportStart)), context);
context.updateAppHeight();
assert.equal(styles.get('--app-height'), '800px', 'Idle viewport keeps the layout height');
assert.equal(classes.has('keyboard-open'), false);
document.activeElement = textarea;
context.updateAppHeight();
assert.equal(styles.get('--app-height'), '500px', 'Focused composer follows keyboard viewport');
assert.equal(styles.get('--app-top'), '12px');
assert.equal(classes.has('keyboard-open'), true);
document.activeElement = body;
context.restoreClosedAppViewport();
assert.equal(styles.get('--app-height'), '800px', 'Closing keyboard restores layout height');
assert.equal(classes.has('keyboard-open'), false);

const shaderStart = source.indexOf('// ==================== WebGL Background ====================');
assert.ok(source.indexOf('function updateAppHeight()') < shaderStart, 'Viewport height must update even when WebGL fails');

console.log('ios-safe-area-layout: all assertions passed');

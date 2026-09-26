/**
 * Mobile shell height + soft-keyboard follow (simulated, DOM-free).
 *
 * Current expected behaviour, which the assertions below pin down:
 *   - `body` / `#main-layout` are sized by `--app-height`, written by
 *     `applyAppViewport()` from `updateAppHeight()`.
 *   - No editable element focused  -> `--app-height = innerHeight`, `--app-top = 0`.
 *   - Editable focused AND the visible area shrank by a keyboard-sized inset
 *     (> 80px) -> follow `visualViewport` (height + offsetTop) and set
 *     `html.keyboard-open`, so the composer sits on the keyboard's top edge
 *     instead of being covered by it.
 *   - Focus lost -> restore the full innerHeight shell.
 *   - Pinch-zoom must NOT be read as a keyboard inset.
 *
 * iPhone Home Screen must also not stack column safe-area padding on top of
 * the composer inset — that left a large empty band under the input.
 *
 * This is a logic simulation: it does not model the real CSS cascade, real
 * soft-keyboard event ordering, `interactive-widget=resizes-content`, or real
 * zoom. A pass here is a regression guard, not device verification.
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
assert.match(heightFn, /focused && !isPinchZoomed\(size\.scale\) && inset > 80/);
assert.match(heightFn, /applyAppViewport\(inner, 0, 0, false\)/);

const viewportStart = source.indexOf('function isAppEditableFocus()');
const viewportSource = source.slice(
    viewportStart,
    source.indexOf('function onAppEditableFocus()', viewportStart)
);
assert.match(viewportSource, /function isPinchZoomed\(/);

/** Fresh vm context holding only the viewport helpers plus a fake document. */
function createHarness() {
    const styles = new Map();
    const classes = new Set();
    const body = { tagName: 'BODY' };
    const document = {
        body,
        documentElement: {
            style: { setProperty: (name, value) => styles.set(name, value) },
            classList: {
                toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name)
            }
        },
        activeElement: body
    };
    const window = {
        innerHeight: 800,
        visualViewport: { height: 800, offsetTop: 0, offsetLeft: 0, scale: 1 },
        scrollX: 0,
        scrollY: 0,
        scrollTo: () => {}
    };
    const context = { document, window, isFinite, Math, Number, lastClosedAppHeight: 0 };
    vm.createContext(context);
    vm.runInContext(viewportSource, context);

    return {
        styles,
        classes,
        focusEditable: (tagName = 'TEXTAREA') => { document.activeElement = { tagName }; },
        blur: () => { document.activeElement = body; },
        keyboardOpen: () => classes.has('keyboard-open'),
        resize(innerHeight, visualHeight, offsetTop = 0, scale = 1) {
            window.innerHeight = innerHeight;
            window.visualViewport.height = visualHeight;
            window.visualViewport.offsetTop = offsetTop;
            window.visualViewport.scale = scale;
            context.updateAppHeight();
        },
        updateAppHeight: () => context.updateAppHeight(),
        restoreClosedAppViewport: () => context.restoreClosedAppViewport()
    };
}

// --- First paint: nothing focused, both viewports at full height ------------
const shell = createHarness();
shell.updateAppHeight();
assert.equal(shell.styles.get('--app-height'), '800px', 'Idle viewport keeps the layout height');
assert.equal(shell.styles.get('--app-top'), '0px', 'Idle viewport is not offset');
assert.equal(shell.keyboardOpen(), false);

// --- Focus, then the keyboard opens ----------------------------------------
shell.focusEditable();
shell.resize(800, 500, 12);
assert.equal(shell.styles.get('--app-height'), '500px', 'Focused composer follows keyboard viewport');
assert.equal(shell.styles.get('--app-top'), '12px');
assert.equal(shell.keyboardOpen(), true);

// --- Focus lost: full height comes back ------------------------------------
shell.blur();
shell.restoreClosedAppViewport();
assert.equal(shell.styles.get('--app-height'), '800px', 'Closing keyboard restores layout height');
assert.equal(shell.keyboardOpen(), false);

// --- Stale baseline: an interim resize poisons the closed reference --------
// The IME animation fires resize events on the way up and on the way down.
// The last one can arrive at an interim height, before the viewport is fully
// restored. If that interim value becomes the "closed" reference, and the user
// taps the input again inside the same window, `inset = ref - height` can stay
// under the 80px threshold even for a full-size keyboard: the composer keeps
// `--app-height` at the IME-shrunk layout height and stays under the keyboard.
// The reference must therefore only ever grow while no editable is focused.
// Note: this is a narrow, timing-dependent case. The values below do not
// diverge from the previous implementation (an interim frame has to undershoot
// by more than the keyboard inset minus the threshold), so this scenario
// documents the required behaviour rather than proving the past bug.
const stale = createHarness();

// First open settles correctly.
stale.updateAppHeight();
stale.focusEditable();
stale.resize(520, 520, 0);
assert.equal(stale.styles.get('--app-height'), '520px', 'First open follows the keyboard');
stale.blur();
assert.equal(stale.styles.get('--app-height'), '520px', 'Blur alone does not relift the shell');

// Close animation: full height first, then one interim frame at 760.
stale.resize(880, 880);
assert.equal(stale.styles.get('--app-height'), '880px', 'Closing the keyboard restores the full shell');
stale.resize(760, 760);

// Same window: the user taps the input again, keyboard fully open.
stale.focusEditable();
stale.resize(760, 520, 0);
assert.equal(
    stale.styles.get('--app-height'),
    '520px',
    'An interim frame during the close animation must not disable keyboard following'
);
assert.equal(stale.keyboardOpen(), true, 'Keyboard branch must still engage');
stale.blur();
stale.resize(880, 880);
assert.equal(stale.styles.get('--app-height'), '880px', 'Shell height recovers after the cycle');

// --- Pinch-zoom is not a keyboard ------------------------------------------
// Without the scale guard, zooming in shrinks `visualViewport.height` by more
// than 80px while an editable is focused, so the composer-side branch fires:
// `--app-height` drops to the zoomed height and a blank band appears under the
// page instead of the shell staying at the layout height.
shell.focusEditable();
shell.resize(800, 640, 0, 2);
assert.equal(shell.styles.get('--app-height'), '800px', 'Pinch-zoom must not shrink the shell');
assert.equal(shell.keyboardOpen(), false, 'Pinch-zoom must not set keyboard-open');

const shaderStart = source.indexOf('// ==================== WebGL Background ====================');
assert.ok(source.indexOf('function updateAppHeight()') < shaderStart, 'Viewport height must update even when WebGL fails');

console.log('ios-safe-area-layout: all assertions passed');

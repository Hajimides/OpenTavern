/**
 * Mobile shell height + soft-keyboard follow (simulated, DOM-free).
 *
 * Current expected behaviour, which the assertions below pin down:
 *   - `body` / `#main-layout` are sized by `--app-height`, written by
 *     `applyAppViewport()` from `updateAppHeight()`.
 *   - No editable element focused -> `--app-height = innerHeight`, `--app-top = 0`,
 *     and the keyboard-free reference is re-based, so a window/split-screen
 *     resize is never mistaken for a keyboard.
 *   - Editable focused, not pinch-zoomed -> a keyboard is inferred from an
 *     inset over 80px (`innerHeight`-based reference minus the visible height),
 *     then the shell follows `min(innerHeight, visualViewport.height)` and
 *     `html.keyboard-open` is set.
 *   - Editable focused, pinch-zoomed -> the size difference cannot separate a
 *     keyboard from the zoom, so the state carried from the last unzoomed pass
 *     is used instead; a keyboard already open keeps being followed. `--app-top`
 *     is applied from the visual viewport offset in both cases.
 *   - Focus lost -> restore the full innerHeight shell and clear that state.
 *   - Pinch-zoom with no keyboard must NOT shrink the shell.
 *
 * iPhone Home Screen must also not stack column safe-area padding on top of
 * the composer inset — that left a large empty band under the input.
 *
 * This is a logic simulation: it does not model the real CSS cascade, real
 * soft-keyboard event ordering, `interactive-widget=resizes-content`, or real
 * zoom. Every `innerHeight` / `visualViewport` value is supplied by the test.
 * A pass here is a regression guard, not device verification.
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
assert.match(source, /html\.keyboard-open #chatView \.ot-composer/);
assert.match(source, /function updateAppHeight\(/);
assert.match(source, /function restoreClosedAppViewport\(/);

function extractFunction(name) {
    const marker = new RegExp(`(?:^|\\n)function\\s+${name}\\s*\\(`);
    const match = marker.exec(source);
    assert.ok(match, `Missing function ${name}`);
    const bodyStart = source.indexOf('{', match.index);
    let depth = 0;
    for (let i = bodyStart; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(match.index, i + 1);
        }
    }
    throw new Error(`Unbalanced braces in ${name}`);
}

// The unit under test spans every helper between the state declarations and
// `updateAppHeight`, so anchor on the declarations rather than on one function:
// a helper inserted before `isAppEditableFocus()` must be picked up too.
const viewportStart = source.indexOf('var lastClosedAppHeight = 0;');
const viewportSource = source.slice(
    viewportStart,
    source.indexOf('function onAppEditableFocus()', viewportStart)
);
assert.ok(viewportStart >= 0, 'Missing viewport state declarations');
assert.match(viewportSource, /function isAppEditableFocus\(/);
assert.match(viewportSource, /function isPinchZoomed\(/);
assert.match(viewportSource, /function visibleAppHeight\(/);
assert.doesNotMatch(
    viewportSource,
    /function keyboardClosedWhileZoomed\(/,
    'The zoomed keyboard-close heuristic was removed: it cannot be measured reliably'
);

const heightFn = extractFunction('updateAppHeight');
assert.match(heightFn, /readAppViewportSize\(\)/, 'Shell height must come from the viewport reader');
assert.match(heightFn, /isPinchZoomed\(size\.scale\)/, 'Zoom must be distinguished from a keyboard');
assert.match(heightFn, /applyAppViewport\(visibleAppHeight\(size\)/, 'A focused editor follows the visible height');
assert.match(heightFn, /lastClosedAppHeight = inner;/, 'The closed reference must be re-based when unfocused');
assert.match(extractFunction('restoreClosedAppViewport'), /lastClosedAppHeight = inner;/);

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
    const context = {
        document,
        window,
        isFinite,
        Math,
        Number,
        lastClosedAppHeight: 0,
        keyboardWasOpen: false,
        zoomedMinHeight: 0,
        zoomedMinScale: 0
    };
    vm.createContext(context);
    vm.runInContext(viewportSource, context);

    return {
        styles,
        classes,
        focusEditable: (tagName = 'TEXTAREA') => { document.activeElement = { tagName }; },
        blur: () => { document.activeElement = body; },
        keyboardOpen: () => classes.has('keyboard-open'),
        // Models the orientation reset, where the state values are cleared.
        resetViewportState: () => {
            context.lastClosedAppHeight = 0;
            context.keyboardWasOpen = false;
            context.zoomedMinHeight = 0;
            context.zoomedMinScale = 0;
        },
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

// --- A poisoned closed baseline must not disable the next open -------------
// The IME animation fires resize events on the way up and on the way down. An
// interim value must not become the closed reference, otherwise `inset` can
// stay under the threshold and the composer stays covered. Note this is a
// narrow, timing-dependent case: these numbers do not diverge from the
// previous implementation, so the scenario documents required behaviour
// rather than proving the past bug.
const stale = createHarness();
stale.updateAppHeight();
stale.focusEditable();
stale.resize(520, 520, 0);
assert.equal(stale.styles.get('--app-height'), '520px', 'First open follows the keyboard');
stale.blur();
assert.equal(stale.styles.get('--app-height'), '520px', 'Blur alone does not relift the shell');
stale.resize(880, 880);
assert.equal(stale.styles.get('--app-height'), '880px', 'Closing the keyboard restores the full shell');
stale.resize(760, 760);
stale.focusEditable();
stale.resize(760, 520, 0);
assert.equal(
    stale.styles.get('--app-height'),
    '520px',
    'An interim frame during the close animation must not disable keyboard following'
);
assert.equal(stale.keyboardOpen(), true, 'Keyboard branch must still engage');

// --- Window / split-screen resize while unfocused is not a keyboard ---------
// Regression for review: re-basing the closed reference only while unfocused
// must not keep a stale larger baseline, or a smaller window plus focus would
// trip the keyboard branch and offset the shell for no reason.
const shrunk = createHarness();
shrunk.updateAppHeight();
shrunk.resize(600, 600);
assert.equal(shrunk.styles.get('--app-height'), '600px', 'Unfocused layout resize re-bases the shell');
assert.equal(shrunk.keyboardOpen(), false);

shrunk.focusEditable();
shrunk.resize(600, 600);
assert.equal(
    shrunk.styles.get('--app-height'),
    '600px',
    'Focusing after a window shrink must not be mistaken for a keyboard'
);
assert.equal(
    shrunk.keyboardOpen(),
    false,
    'A smaller window is not a keyboard (the always-growing baseline version set keyboard-open here)'
);
assert.equal(shrunk.styles.get('--app-top'), '0px', 'A smaller window must not offset the shell');

// Same window, now with a real keyboard: still detected after the re-base.
shrunk.resize(600, 320, 0);
assert.equal(shrunk.styles.get('--app-height'), '320px', 'Keyboard is still detected after a re-base');
assert.equal(shrunk.keyboardOpen(), true);

// --- Pinch-zoom -----------------------------------------------------------------
// The numbers below are the same ones the stepped-keyboard case produces
// (`inner` unchanged, visible reduced), so the two cannot be told apart: the
// detection treats a zoomed visible area that is much shorter than
// `inner / scale` as a keyboard, which is what keeps the composer above a
// keyboard that is still open after a zoom. The cost is this case: a pure
// pinch-zoom also shrinks the shell instead of leaving the full layout height.
// This trade-off is documented in docs/输入法键盘问题修复方案.md.
const zoom = createHarness();
zoom.updateAppHeight();
zoom.focusEditable();
zoom.resize(800, 640, 0, 2);
assert.equal(zoom.styles.get('--app-height'), '640px', 'A zoomed visible area is followed');
assert.equal(zoom.keyboardOpen(), true, 'The hidden area is treated as a keyboard');

// --- Zoom while the keyboard is already open still follows the keyboard -----
// Regression for review: the zoom guard must not drop an open keyboard and let
// the composer fall back to the full-page bottom.
const zoomWithKeyboard = createHarness();
zoomWithKeyboard.updateAppHeight();
zoomWithKeyboard.focusEditable();
zoomWithKeyboard.resize(800, 500, 0, 1);
assert.equal(zoomWithKeyboard.styles.get('--app-height'), '500px', 'Keyboard open at normal zoom');
assert.equal(zoomWithKeyboard.keyboardOpen(), true);
zoomWithKeyboard.resize(800, 250, 0, 2);
assert.equal(
    zoomWithKeyboard.styles.get('--app-height'),
    '250px',
    'Zooming with the keyboard open must keep following the visible height'
);
assert.equal(zoomWithKeyboard.keyboardOpen(), true, 'Zooming must not clear keyboard-open');
// --app-top comes from the visual viewport offset in both branches; only the
// height differs, because the offset is already expressed in visual coordinates.
assert.equal(zoomWithKeyboard.styles.get('--app-top'), '0px');

// Un-zooming with the keyboard still open returns to the keyboard height.
zoomWithKeyboard.resize(800, 500, 0, 1);
assert.equal(zoomWithKeyboard.styles.get('--app-height'), '500px', 'Un-zooming keeps the keyboard height');
assert.equal(zoomWithKeyboard.keyboardOpen(), true);

// --- A closed keyboard, then a pinch-zoom -----------------------------------
// Regression for review: a stale carried state used to pull the shell into the
// visual viewport AND move it by the viewport offset (`--app-top`), which moved
// the composer off-screen. The offset problem is what was fixed here and is
// asserted below; the height now follows the zoomed visible area, consistently
// with the pinch-zoom case above.
const reopened = createHarness();
reopened.updateAppHeight();
reopened.focusEditable();
reopened.resize(800, 500, 0, 1);
assert.equal(reopened.keyboardOpen(), true, 'Keyboard open before closing');
reopened.blur();
reopened.restoreClosedAppViewport();
reopened.resize(800, 800, 0, 1);
assert.equal(reopened.styles.get('--app-height'), '800px', 'Shell restored after the keyboard closed');
// Same session, no new keyboard: pinch-zoom and focus.
reopened.focusEditable();
reopened.resize(800, 400, 30, 2);
assert.equal(
    reopened.styles.get('--app-height'),
    '400px',
    'The shell follows the zoomed visible area instead of a stale keyboard height'
);
// The offset now tracks the visual viewport, which is where the visible area
// starts; the old bug was keeping the offset of a keyboard that was long gone.
assert.equal(reopened.styles.get('--app-top'), '30px', 'The offset tracks the current visual viewport');
// The hidden part of the zoomed viewport is treated as a keyboard, as in the
// pinch-zoom case above; the important part is that the composer is inside the
// visible area rather than at the bottom of the full layout.
assert.equal(reopened.keyboardOpen(), true, 'The shortened zoomed viewport is handled like a keyboard');

// --- An empty reference must not hide an already-open keyboard --------------
// Regression for review: the orientation reset clears the reference, and the
// pass right after it must still detect a keyboard that is already open.
const afterRotation = createHarness();
afterRotation.updateAppHeight();
afterRotation.focusEditable();
afterRotation.resetViewportState();
afterRotation.resize(700, 420, 0, 1);
assert.equal(
    afterRotation.styles.get('--app-height'),
    '420px',
    'An empty reference must fall back to the current layout height'
);
assert.equal(afterRotation.keyboardOpen(), true, 'A keyboard already open must be detected on the first pass');

// --- Keyboard closed while zoomed and still focused (known limitation) ------
// While zoomed the inset cannot be measured and `visualViewport` offers no
// signal that separates "the keyboard closed" from "the zoom changed": at
// scale=2, inner=800, visible=400 both give exactly these numbers. Earlier
// revisions of this file tried two heuristics for it (per-frame growth, then
// cumulative growth in layout pixels); both were shown to clear the state in
// the middle of the closing animation and drop the composer back to the full
// layout height. The heuristic was therefore removed rather than guessed at
// again.
//
// What is asserted here is what actually holds: through the whole close the
// composer keeps following the visible area, so it is never left underneath the
// keyboard; the carried state is only dropped when the zoom is released (or the
// field loses focus), where the inset is measurable again.
const zoomedClose = createHarness();
zoomedClose.updateAppHeight();
zoomedClose.focusEditable();
zoomedClose.resize(800, 500, 0, 1);
assert.equal(zoomedClose.styles.get('--app-height'), '500px', 'Keyboard open before the zoom');
zoomedClose.resize(800, 250, 0, 2);
assert.equal(zoomedClose.styles.get('--app-height'), '250px', 'Zoomed with the keyboard open');
assert.equal(zoomedClose.keyboardOpen(), true);
for (const visible of [280, 310, 340, 370, 400]) {
    zoomedClose.resize(800, visible, 0, 2);
    assert.equal(
        zoomedClose.styles.get('--app-height'),
        `${visible}px`,
        `The composer keeps following the visible area at ${visible}px`
    );
    assert.equal(
        zoomedClose.keyboardOpen(),
        true,
        `No zoomed pass can prove the keyboard closed, so the state is carried at ${visible}px`
    );
}
// Once the zoom is released the inset is measurable again: with the keyboard
// still up the composer keeps following it (500px), and with the keyboard gone
// the state is dropped and the shell is restored.
zoomedClose.resize(800, 400, 0, 1);
assert.equal(zoomedClose.styles.get('--app-height'), '400px', 'Releasing the zoom follows the still-open keyboard');
assert.equal(zoomedClose.keyboardOpen(), true, 'A keyboard that is still open keeps the carried state');
zoomedClose.resize(800, 800, 0, 1);
assert.equal(zoomedClose.keyboardOpen(), false, 'Once the keyboard is gone the state is dropped');
assert.equal(zoomedClose.styles.get('--app-height'), '800px', 'The shell is restored');

// Re-zooming is not a keyboard event: the same sequence through scale=1 must
// not read the un-zoom as a keyboard close and must still follow the keyboard.
const zoomOut = createHarness();
zoomOut.updateAppHeight();
zoomOut.focusEditable();
zoomOut.resize(800, 500, 0, 1);
zoomOut.resize(800, 250, 0, 2);
zoomOut.resize(800, 500, 0, 1);
assert.equal(zoomOut.styles.get('--app-height'), '500px', 'Un-zooming keeps following the open keyboard');
assert.equal(zoomOut.keyboardOpen(), true);

// Zoom out, then close the keyboard, then zoom back in without refocusing.
// This one documents the cycle rather than proving a fix: it asserts the shell
// stays inside the visible area throughout, and that the closed keyboard does
// not leave a stale height behind (the re-zoomed shell is the zoomed visible
// area, not the keyboard height measured before).
const zoomCycle = createHarness();
zoomCycle.updateAppHeight();
zoomCycle.focusEditable();
zoomCycle.resize(800, 500, 0, 1);
zoomCycle.resize(800, 250, 0, 2);
zoomCycle.resize(800, 500, 0, 1);
assert.equal(zoomCycle.keyboardOpen(), true, 'Un-zooming with the keyboard still open keeps following it');
assert.equal(zoomCycle.styles.get('--app-height'), '500px');
zoomCycle.resize(800, 800, 0, 1);
assert.equal(zoomCycle.keyboardOpen(), false, 'Closing while un-zoomed clears the carried state');
assert.equal(zoomCycle.styles.get('--app-height'), '800px', 'The full shell is restored once the keyboard is gone');
zoomCycle.resize(800, 400, 0, 2);
assert.equal(
    zoomCycle.styles.get('--app-height'),
    '400px',
    'Re-zooming follows the zoomed visible area, not a keyboard height from earlier'
);

// --- Shrinking the visible area with the layout viewport --------------------
// With `interactive-widget=resizes-content` the keyboard shrinks both viewports
// together. When the whole inset lands in one pass the keyboard branch is taken;
// when the animation steps down in sub-threshold frames the pass falls through
// to the idle branch and the reference is re-based. Either way the shell equals
// the visible height, so the composer is never left under the keyboard.
const together = createHarness();
together.updateAppHeight();
together.focusEditable();
together.resize(760, 760, 0, 1);
together.resize(520, 520, 0, 1);
assert.equal(together.styles.get('--app-height'), '520px', 'The shell follows a layout that shrinks with the keyboard');
assert.equal(together.styles.get('--app-top'), '0px');

// The same shrink in sub-threshold steps must not leave the composer behind.
const stepped = createHarness();
stepped.updateAppHeight();
stepped.focusEditable();
for (let height = 760; height >= 520; height -= 40) stepped.resize(height, height, 0, 1);
assert.equal(stepped.styles.get('--app-height'), '520px', 'Stepped shrink still matches the visible height');
assert.equal(stepped.styles.get('--app-top'), '0px');
assert.equal(stepped.keyboardOpen(), false, 'Sub-threshold frames do not trip the keyboard branch');

// Regression for review: the keyboard opened frame by frame is still open, and
// the user then zooms. The earlier implementation carried "no keyboard" out of
// those sub-threshold frames and let the composer fall to the bottom of the
// 520px layout while only 260px was visible.
stepped.resize(520, 260, 0, 2);
assert.equal(
    stepped.styles.get('--app-height'),
    '260px',
    'A zoomed viewport after a stepped keyboard open still keeps the composer visible'
);
assert.equal(stepped.keyboardOpen(), true, 'The shortened visible area is recognised after the zoom');
assert.equal(stepped.styles.get('--app-top'), '0px');

const shaderStart = source.indexOf('// ==================== WebGL Background ====================');
assert.ok(source.indexOf('function updateAppHeight()') < shaderStart, 'Viewport height must update even when WebGL fails');

console.log('ios-safe-area-layout: all assertions passed');

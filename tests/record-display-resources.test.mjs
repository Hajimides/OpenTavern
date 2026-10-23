import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = source.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(source.slice(start + 10)); assert.ok(end, name);
    return source.slice(start, start + 10 + end.index);
}
const functions = ['displayResourceLimit', 'replaceTextWithDisplayBudget', 'createExplicitRegexRemoteHtmlRewriter',
    'applyMessageTagWidgetHtmlWithBudget', 'createExplicitMessageTagWidgetRenderer', 'extractRegexRemoteHtmlLoadUrl',
    'rewriteRegexRemoteHtmlReplacement', 'applyMessageTagWidgetHtml', 'getMessageTagWidgetHtml'];
const context = { console, Map, widgets: [], frontendRegexRemoteHtmlCache: Object.create(null),
    collectCharacterMessageTagWidgets: () => context.widgets };
vm.createContext(context); vm.runInContext(functions.map(extract).join('\n'), context);
const url = 'https://example.invalid/widget.html', load = "$('body').load('" + url + "')";
const cache = context.frontendRegexRemoteHtmlCache;
cache[url] = '<html>cached {{char}} 😀</html>'; cache['https://example.invalid/empty'] = '';
const rewrite = context.createExplicitRegexRemoteHtmlRewriter(cache);
for (const text of ['plain', load, 'prefix ' + load + ' suffix', 'jQuery("body").load("' + url + '");',
    "$('body').load('https://example.invalid/missing')", "$('body').load('https://example.invalid/empty')", "$('body').load('/local')"]) {
    assert.equal(rewrite(text), context.rewriteRegexRemoteHtmlReplacement(text));
}
cache[url] = 'new'; assert.ok(rewrite(load).includes('cached'), 'Cache was not captured');
const budgetError = error => error.code === 'RECORD_READ_BUDGET';
assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter(cache, { maxEntries: 1 }), budgetError);
assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter(cache, { maxPreparedCodeUnits: 10 }), budgetError);
assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter({ [url]: 'x'.repeat(200) }, { maxOutputCodeUnits: 205 })(load), budgetError);
assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter({}, { maxOutputCodeUnits: 4 })('12345'), budgetError);
assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter({ [url]: 0 }), /contain text/);
assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter(null), /cache required/);
const accessor = {}; Object.defineProperty(accessor, url, { enumerable: true, get() { throw Error('Getter ran'); } });
assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter(accessor), /plain values/);
const names = ['', 'A,B', ' A ， B; C； D ', ',,,,', '$&,$$,$`,$\', $1', '<x>&"\\\n\ud800,😀',
    'a'.repeat(4095) + '😀' + 'b'.repeat(4095) + '\ud800', '控制\u0000\u0001\u2028\u2029,中文'];
const templates = ['<b>static</b>', 'var PLAYER_NAMES = null;',
    '<script>var\n PLAYER_NAMES = null ;</script>TAIL', 'var PLAYER_NAMES = null; var PLAYER_NAMES = null;'];
let comparisons = 0;
for (const html of templates) {
    context.widgets = [{ tag: 'tile', html }, { tag: 'tile', html: 'ignored' }];
    const render = context.createExplicitMessageTagWidgetRenderer(context.widgets);
    for (const inner of names) {
        const text = '<tile data-attr="yes">' + inner + '</tile>';
        assert.equal(render(text), context.getMessageTagWidgetHtml(null, text)); comparisons++;
    }
    for (const text of ['<tile/>', '<other>A</other>', 'prefix<tile>A</tile>', '<Tile>A</Tile>', '<tile>A</Tile>']) {
        assert.equal(render(text), context.getMessageTagWidgetHtml(null, text)); comparisons++;
    }
    context.widgets[0].html = 'mutated';
    assert.equal(render('<tile>A</tile>'), context.applyMessageTagWidgetHtml(html, 'A'), 'Widget HTML was not captured');
}
const widgets = [{ tag: 'tile', html: 'var PLAYER_NAMES = null;' }];
assert.throws(() => context.createExplicitMessageTagWidgetRenderer(widgets, { maxPreparedCodeUnits: 2 }), budgetError);
assert.throws(() => context.createExplicitMessageTagWidgetRenderer(widgets, { maxOutputCodeUnits: 40 })('<tile>' + '\u0000'.repeat(20) + '</tile>'), budgetError, 'Escaped JSON exceeded output cap');
assert.throws(() => context.createExplicitMessageTagWidgetRenderer(widgets, { maxOutputCodeUnits: 25 })('<tile>small</tile>'), budgetError);
assert.throws(() => context.createExplicitMessageTagWidgetRenderer(widgets, { maxNameSegments: 3 })('<tile>,,,</tile>'), budgetError, 'Empty segments bypassed count cap');
assert.equal(context.createExplicitMessageTagWidgetRenderer([{ tag: 'tile', html: 'static' }], { maxNameSegments: 1 })('<tile>,,,</tile>'), 'static');
assert.throws(() => context.createExplicitMessageTagWidgetRenderer(widgets, { maxOutputCodeUnits: 20 })('<tile>x</tile>'), budgetError, 'Initial HTML bypassed output cap');
assert.throws(() => context.createExplicitMessageTagWidgetRenderer([{ tag: 'tile', html: '<b>' + 'x'.repeat(80) + '</b>var PLAYER_NAMES = null;' }],
    { maxOutputCodeUnits: 150 })('<tile>$`,$`,$`</tile>'), budgetError, 'Dollar expansion bypassed output cap');
for (const invalid of [0, -1, 1.5, Infinity, '10']) {
    assert.throws(() => context.createExplicitMessageTagWidgetRenderer(widgets, { maxNameSegments: invalid }), /Invalid display resource budget/);
    assert.throws(() => context.createExplicitRegexRemoteHtmlRewriter(cache, { maxOutputCodeUnits: invalid }), /Invalid display resource budget/);
}
console.log(`Record display resources: ${comparisons} widget comparisons, cache parity/isolation, bounded JSON/dollar expansion and segment caps passed`);

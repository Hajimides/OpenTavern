import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = source.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const tail = source.slice(start + 10), boundary = /\n(?:async )?function /.exec(tail);
    assert.ok(boundary, name); return source.slice(start, start + 10 + boundary.index);
}
const helpers = ['normalizeRegexSourcePlacement', 'getRegexScriptPlacements', 'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase', 'getRegexScriptFindSource', 'getRegexScriptReplacement', 'buildRegexScriptPattern',
    'regexScriptNumericBound', 'regexScriptMatchesDepth', 'expandRegexReplacement', 'replaceTextWithDisplayBudget', 'removeDisplayTextOccurrences', 'canonicalizeCommunityCardNewlines',
    'canonicalizeStatusPlaceholders', 'unwrapCommunityCardMarkup', 'stripMvuControlBlocks', 'applyRegexScripts', 'formatMessage'];
const placementStart = source.indexOf('var REGEX_SOURCE_PLACEMENTS =');
const placementEnd = source.indexOf('function normalizeRegexSourcePlacement', placementStart);
function runtime(explicit, scripts, callbacks) {
    const context = { console, ...callbacks };
    vm.createContext(context); vm.runInContext(source.slice(placementStart, placementEnd) + helpers.map(extract).join('\n'), context);
    if (explicit) {
        for (const key of ['state', 'getEnabledRegexScripts', 'getCurrentSpeakerCharacter', 'getMessageRegexDepth',
            'isGroupChat', 'replacePlaceholders', 'rewriteRegexRemoteHtmlReplacement', 'getMessageTagWidgetHtml']) {
            Object.defineProperty(context, key, { get() { throw Error('Implicit access: ' + key); }, configurable: true });
        }
    } else {
        context.state = { settings: { userName: 'Reader' } }; context.getEnabledRegexScripts = () => scripts;
        context.isGroupChat = () => false;
    }
    return context;
}
const macro = (text, char, user) => text.replaceAll('{{char}}', char).replaceAll('{{user}}', user).replaceAll('{{score}}', '42');
const rewrite = text => text.replaceAll('REMOTE_HTML', '<p>cached</p>');
const widget = match => match === '<widget/>' ? '<b>widget</b>' : '';
const rule = (find, replace, extra = {}) => ({ findRegex: find, replaceString: replace, placement: [2], ...extra });
const scenarios = [
    { text: 'hello Bob', scripts: [rule('/hello (\\w+)/g', '$1 {{char}} {{user}} {{score}}')] },
    { text: 'a12b', scripts: [rule('/(?<digits>\\d+)/g', '$`:$&:$1:$<digits>:$\'')] },
    { text: 'hello', scripts: [rule('hello', 'one'), rule('one', 'two'), rule('two', 'disabled', { disabled: true })] },
    { text: 'hello', scripts: [rule('hello', 'trim:keep:trim', { trimStrings: ['trim:'] })] },
    { text: 'hello', scripts: [rule('hello', 'REMOTE_HTML')] },
    { text: '<widget/>', scripts: [rule('<widget/>', '')] },
    { text: '<widget/>', scripts: [rule('<widget/>', '')], context: { forPrompt: true } },
    { text: 'hello', scripts: [rule('hello', 'no', { placement: [1] }), rule('hello', 'yes', { minDepth: 2, maxDepth: 2 })] },
    { text: 'hello', scripts: [rule('hello', 'prompt', { promptOnly: true }), rule('hello', 'display', { markdownOnly: true })] },
    { text: 'hello', scripts: [rule('hello', 'skip'), rule('hello', 'edit', { runOnEdit: true })], context: { isEdit: true } },
    { text: 'hello', scripts: [rule('[', 'bad'), rule('hello', 'valid')] },
    { text: '<content>A\r\nB</content><UpdateVariable>secret</UpdateVariable>', scripts: [] },
    { text: '<StatusPlaceHolder/>', scripts: [] },
    { text: '<style>x{color:red}</style>hello', scripts: [], context: { forPrompt: true } },
    { text: '😀x', scripts: [rule('/()/gu', '$1-')] },
    { text: '😀x', scripts: [rule('/(?:)/g', '-')] },
    { text: '😀x', scripts: [rule('/(?:)/gv', '-')] },
    { text: 'bbab', scripts: [rule('/(?<x>a)?b/g', '$0:$1:$2:$3:$99:$<x>:{{match}}')] },
    { text: 'pre$&post', scripts: [rule('/.+/g', '{{match}}')] },
    { text: 'hello', scripts: [rule('hello', 'abxxaby', { trimStrings: ['ab', 'x', []] })] },
    { text: 'aa ba', scripts: [rule('/a/gy', 'x')] },
    { text: 'aa', scripts: [rule('/(?<=a)/g', 'x')] }
];
for (const item of scenarios) {
    const callbacks = { replacePlaceholders: macro, rewriteRegexRemoteHtmlReplacement: rewrite, getMessageTagWidgetHtml: (_, match) => widget(match) };
    const old = runtime(false, item.scripts, callbacks), explicit = runtime(true, item.scripts, callbacks);
    const options = { depth: 2, ...item.context };
    const environment = { scripts: item.scripts, characterName: 'Card', userName: 'Reader',
        replacePlaceholders: macro, rewriteReplacement: rewrite, renderEmptyMatch: widget };
    const guarded = { ...options, regexEnvironment: environment };
    for (const key of ['conv', 'character']) Object.defineProperty(guarded, key, { get() { throw Error('Implicit context access: ' + key); } });
    const expected = old.formatMessage(item.text, { ...options, character: { name: 'Card' } });
    assert.equal(explicit.formatMessage(item.text, guarded), expected, item.text);
}
const context = runtime(true, [], {});
const base = { scripts: [rule('hello', '{{char}}:{{user}}')], characterName: 'Card', userName: 'Reader',
    replacePlaceholders: macro, rewriteReplacement: rewrite, renderEmptyMatch: widget };
assert.equal(context.formatMessage('hello', { depth: 0, regexEnvironment: base }), 'Card:Reader');
for (const field of Object.keys(base)) {
    const incomplete = { ...base }; delete incomplete[field];
    assert.throws(() => context.formatMessage('hello', { depth: 0, regexEnvironment: incomplete }), /Complete explicit regex environment/);
}
for (const bad of [null, undefined, {}]) assert.throws(() => context.formatMessage('hello', { depth: 0, regexEnvironment: bad }), /Complete explicit regex environment/);
for (const depth of [undefined, null, NaN, -1, '0', 1.5]) assert.throws(() => context.formatMessage('hello', { depth, regexEnvironment: base }), /Explicit message regex depth/);
for (const field of ['rewriteReplacement', 'replacePlaceholders']) {
    assert.throws(() => context.formatMessage('hello', { depth: 0, regexEnvironment: { ...base, [field]: () => Promise.resolve('later') } }), /synchronously/);
    assert.throws(() => context.formatMessage('hello', { depth: 0, regexEnvironment: { ...base, [field]: () => { throw Error('adapter failed'); } } }), /adapter failed/);
}
assert.throws(() => context.formatMessage('<widget/>', { depth: 0,
    regexEnvironment: { ...base, scripts: [rule('<widget/>', '')], renderEmptyMatch: () => undefined } }), /synchronously/);
assert.throws(() => context.formatMessage('<widget/>', { depth: 0,
    regexEnvironment: { ...base, scripts: [rule('<widget/>', '')], renderEmptyMatch: () => { throw Error('widget failed'); } } }), /widget failed/);
assert.throws(() => context.formatMessage('x', { depth: 0, regexEnvironment: { ...base, scripts: [null] } }), /Complete explicit regex environment/);
function limited(text, scripts, overrides = {}) {
    return context.formatMessage(text, { depth: 0, regexEnvironment: { ...base, scripts,
        replacePlaceholders: text => text, rewriteReplacement: text => text, maxOutputCodeUnits: 256, maxReplacementSteps: 10000, ...overrides } });
}
const budgetError = error => error.code === 'RECORD_READ_BUDGET';
assert.throws(() => limited('x'.repeat(100), [rule('x', 'y'.repeat(100))]), budgetError, 'Many matches expanded without a whole-result budget');
assert.throws(() => limited('x'.repeat(100), [rule('x+', '$&'.repeat(50))]), budgetError, 'Capture expansion assembled an oversized string');
assert.throws(() => limited('x'.repeat(100), [rule('x+', '{{match}}'.repeat(20))]), budgetError, 'Match expansion assembled an oversized string');
assert.throws(() => limited('xxx', [rule('x', 'x'), rule('x', 'x')], { maxReplacementSteps: 5 }), budgetError, 'Step count reset between scripts');
assert.throws(() => limited('hello', [rule('hello', 'a'.repeat(60), { trimStrings: ['a'] })], { maxReplacementSteps: 20 }), budgetError, 'Trim work ignored the step budget');
assert.throws(() => limited('<widget/>', [rule('<widget/>', '')], { maxOutputCodeUnits: 100, renderEmptyMatch: () => 'w'.repeat(100) }), budgetError, 'Widget fence bypassed output budget');
assert.throws(() => limited('x'.repeat(257), []), budgetError, 'No-rule input bypassed output budget');
const placeholder = '<StatusPlaceHolder/>';
assert.throws(() => limited(placeholder, [], { maxOutputCodeUnits: placeholder.length }), budgetError, 'Canonicalized status exceeded budget');
assert.throws(() => limited('hello', [rule('hello', 'x')], { rewriteReplacement: () => 'x'.repeat(257) }), budgetError);
for (const invalid of [0, -1, 1.5, Infinity, '10', 64 * 1024 * 1024 + 1]) {
    assert.throws(() => limited('hello', [], { maxOutputCodeUnits: invalid }), /Invalid explicit regex output budget/);
}
for (const invalid of [0, 1.5, 1000001]) assert.throws(() => limited('hello', [], { maxReplacementSteps: invalid }), /Invalid explicit regex output budget/);
assert.equal(context.replaceTextWithDisplayBudget('ab', /(?<part>a)b/g, (...args) => args.at(-1).part, 16), 'a', 'Named groups were omitted from callback arguments');
assert.equal(limited('xxx', [rule('x', 'x')], { maxReplacementSteps: 3 }), 'xxx');
assert.equal(limited('xxx', [rule('x', 'x')], { maxReplacementSteps: 3 }), 'xxx', 'Independent render reused exhausted budget');
console.log(`Explicit regex formatting: ${scenarios.length} legacy comparisons, bounded expansion/trim/widgets, Unicode empty matches and dependency guards passed`);

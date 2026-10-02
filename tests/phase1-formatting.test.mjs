import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(testDir, 'fixtures', 'phase1-format-card-v3.json'), 'utf8'));

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const context = {
    console,
    Date,
    JSON,
    Number,
    String,
    Array,
    Object,
    RegExp,
    structuredClone,
    state: { settings: { userName: 'Tester' } },
    isGroupChat: () => false,
    getCurrentSpeakerCharacter: conv => conv && conv.character
};
vm.createContext(context);
const placementStart = source.indexOf('var REGEX_SOURCE_PLACEMENTS =');
const placementEnd = source.indexOf('function normalizeRegexSourcePlacement', placementStart);
assert.notEqual(placementStart, -1, 'Missing REGEX_SOURCE_PLACEMENTS');
assert.notEqual(placementEnd, -1, 'Missing normalizeRegexSourcePlacement');
vm.runInContext(source.slice(placementStart, placementEnd), context);
[
    'isPlainObject',
    'getCharacterRegexScripts',
    'characterHasRegexScripts',
    'normalizeRegexSourcePlacement',
    'getRegexScriptPlacements',
    'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase',
    'getRegexScriptFindSource',
    'getRegexScriptReplacement',
    'getRegexScriptDisplayName',
    'buildRegexScriptPattern',
    'regexScriptNumericBound',
    'regexScriptMatchesDepth',
    'expandRegexReplacement',
    'normalizeSillyTavernMarkerId',
    'getSillyTavernPresetPromptContent',
    'resolveSillyTavernCharacterFieldOwner',
    'resolveSillyTavernCharacterPromptText',
    'sillyTavernMacroOpenToken',
    'sillyTavernMacroCloseToken',
    'replacePlaceholders',
    'getEnabledRegexScripts',
    'applyRegexScripts',
    'isAssistantHtmlFenceLanguage',
    'isFrontendHtmlDocument',
    'looksLikeHtmlFragment',
    'htmlWidgetNeedsScript',
    'extractHtmlWidgetBody',
    'splitAssistantMessageSegments',
    'extractFrontendSource',
    'getMessageDomId',
    'sanitizeCardCss',
    'scopeCssText',
    'extractAndScopeStyles',
    'formatMessage'
].forEach(name => vm.runInContext(extractFunction(name), context));

const character = {
    name: fixture.data.name,
    extensions: fixture.data.extensions,
    regexScriptsEnabled: true,
    regexScriptsPromptEnabled: true
};

assert.equal(context.characterHasRegexScripts(character), true);
assert.equal(
    context.formatMessage('HP: 42', { character, depth: 3 }),
    '<span class="status">HP=42</span>'
);
assert.equal(
    context.formatMessage('secret', { character, forPrompt: true, depth: 0 }),
    '[redacted]'
);
assert.equal(context.formatMessage('LATEST', { character, depth: 0 }), 'DEPTH_OK');
assert.equal(context.formatMessage('LATEST', { character, depth: 1 }), 'LATEST');
assert.equal(context.regexScriptMatchesDepth({ minDepth: 2, maxDepth: null }, 3), true);
assert.equal(context.regexScriptMatchesDepth({ minDepth: 0, maxDepth: 0 }, 1), false);

const editedCharacter = structuredClone(character);
editedCharacter.extensions.regex_scripts.push({
    findRegex: '/EDIT/g',
    replaceString: 'EDITED',
    placement: [2],
    markdownOnly: true,
    runOnEdit: false
});
assert.equal(context.formatMessage('EDIT', { character: editedCharacter, isEdit: true }), 'EDIT');
editedCharacter.extensions.regex_scripts.at(-1).runOnEdit = true;
assert.equal(context.formatMessage('EDIT', { character: editedCharacter, isEdit: true }), 'EDITED');

assert.equal(context.formatMessage('HP: 42', {
    character,
    sourcePlacement: 'USER_INPUT',
    processingPhase: 'display'
}), 'HP: 42');
assert.equal(context.formatMessage('HP: 42', {
    character,
    sourcePlacement: 'AI_OUTPUT',
    processingPhase: 'prompt'
}), 'HP: 42');

const disabled = structuredClone(character);
disabled.regexScriptsEnabled = false;
assert.equal(context.formatMessage('HP: 42', { character: disabled }), 'HP: 42');

// RP Hub / CN exporter field aliases: name/regex/flags/replacement
const hubCharacter = {
    name: 'RP Hub Card',
    regexScriptsEnabled: true,
    regexScriptsPromptEnabled: true,
    extensions: {
        regex_scripts: [{
            name: '信纸正文面板',
            regex: '^([\\s\\S]+)$',
            flags: 'g',
            replacement: '<div class="letter">$1</div>',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
            disabled: false
        }]
    }
};
assert.equal(context.getRegexScriptFindSource(hubCharacter.extensions.regex_scripts[0]), '^([\\s\\S]+)$');
assert.match(context.getRegexScriptReplacement(hubCharacter.extensions.regex_scripts[0]), /letter/);
assert.equal(
    context.formatMessage('霸凌正文', { character: hubCharacter, depth: 0, sourcePlacement: 'AI_OUTPUT', processingPhase: 'display' }),
    '<div class="letter">霸凌正文</div>'
);

// Narrative + embedded HTML app document extraction
const mixedGreeting = '开场旁白。\n\n<!DOCTYPE html><html><head><title>APP</title></head><body><div id="app">常识修改</div><script>window.__APP_OK=true</script></body></html>';
const extracted = context.extractFrontendSource(mixedGreeting);
assert.ok(extracted);
assert.match(extracted, /^<!DOCTYPE html>/i);
assert.doesNotMatch(extracted, /开场旁白/);
assert.match(extracted, /常识修改/);

const mixedFence = '她抬起头。\n\n```html\n<!DOCTYPE html><html><body><div class="bar">状态栏</div><script>true</script></body></html>\n```';
const fenceSegments = context.splitAssistantMessageSegments(mixedFence);
assert.equal(fenceSegments.length, 2);
assert.equal(fenceSegments[0].type, 'text');
assert.match(fenceSegments[0].value, /她抬起头/);
assert.equal(fenceSegments[1].type, 'widget');
assert.match(fenceSegments[1].value, /状态栏/);
assert.doesNotMatch(fenceSegments[1].value, /```/);

const fourTick = '正文。\n\n````html\n<!DOCTYPE html><html><body><div>状态栏</div></body></html>\n````';
const fourSegments = context.splitAssistantMessageSegments(fourTick);
assert.equal(fourSegments.some(seg => seg.type === 'widget' && /状态栏/.test(seg.value)), true);

const foxFence = '故事结束。\n``` \n<!DOCTYPE html><html><body><div>狐策</div></body></html>\n```';
const foxSegments = context.splitAssistantMessageSegments(foxFence);
assert.equal(foxSegments.some(seg => seg.type === 'widget' && /狐策/.test(seg.value)), true);

const detailsOnly = '旁白。\n<details open><summary>状态栏</summary>\n好感度: 80\n</details>';
const detailsSegments = context.splitAssistantMessageSegments(detailsOnly);
assert.equal(detailsSegments.some(seg => seg.type === 'text' && /旁白/.test(seg.value)), true);
assert.equal(detailsSegments.some(seg => seg.type === 'widget' && /<details/i.test(seg.value)), true);
assert.equal(context.looksLikeHtmlFragment(detailsOnly), true);
assert.equal(context.looksLikeHtmlFragment('<状态面板>\n内容\n</状态面板>'), false);
assert.equal(context.htmlWidgetNeedsScript('<head><script type="module"></script></head><body><div>ok</div></body>'), false);
assert.equal(context.htmlWidgetNeedsScript('<script>!function(){}()</script>'), true);
assert.equal(context.isFrontendHtmlDocument('<head><script type="module"></script></head><body><div>ok</div></body>'), true);

assert.equal(context.htmlWidgetNeedsScript('<details style="x"><summary>札记</summary></details>'), false);
assert.equal(context.htmlWidgetNeedsScript('<div onclick="x()">x</div>'), true);
assert.match(context.extractHtmlWidgetBody('<!DOCTYPE html><html><head><style>.x{color:red}</style></head><body><div class="x">状态栏</div></body></html>'), /<style>\.x\{color:red\}<\/style><div class="x">状态栏<\/div>/);

const scoped = context.extractAndScopeStyles(
    '<style>@import url(https://example.invalid/x.css); .status, body { background: url(https://example.invalid/a.png); position: fixed; z-index: 99999; color: red; }</style>ok',
    { msg: { id: 'message-1' }, actualIdx: 4 }
);
assert.equal(scoped.text, 'ok');
assert.match(scoped.styles, /\.mes\[data-message-id="message-1"\] \.status/);
assert.match(scoped.styles, /\.mes\[data-message-id="message-1"\] \{/);
assert.doesNotMatch(scoped.styles, /@import|https:\/\//i);
assert.doesNotMatch(scoped.styles, /position:\s*fixed|z-index/i);

const lastDeclaration = context.sanitizeCardCss('.a{color:red;z-index:1}.b{position:absolute;color:blue}.c{pointer-events:none}\n.d{display:grid}');
assert.equal(lastDeclaration, '.a{color:red;}.b{position:absolute;color:blue}.c{}\n.d{display:grid}', 'a removed last declaration does not swallow the next rule');

assert.match(source, /<script src="\.\/mobile\/vendor\/marked\.min\.js"><\/script>/);
assert.match(fs.readFileSync(path.join(root, 'mobile', 'vendor', 'marked.min.js'), 'utf8'), /marked v15\.0\.7/);
assert.match(source, /function formatMessage\(message, context\)/);
assert.match(source, /data-mesid=/);
assert.match(source, /mesid=/);
assert.match(source, /msg-bubble mes_text/);
assert.match(source, /charEditRegexEnabled/);
assert.match(source, /requestCharacterRegexConsent/);
assert.match(source, /FORBID_TAGS: \['script', 'iframe'/);
assert.match(source, /forPrompt: true/);
assert.match(source, /html = highlightDialogueInRenderedHtml\(html\)/);
assert.match(source, /html = normalizeRenderedMessageLayout\(html\)/);

console.log('phase1-formatting: all assertions passed');

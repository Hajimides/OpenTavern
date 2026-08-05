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
const placementEnd = source.indexOf('\n\nfunction normalizeRegexSourcePlacement', placementStart);
vm.runInContext(source.slice(placementStart, placementEnd), context);
[
    'isPlainObject',
    'getCharacterRegexScripts',
    'characterHasRegexScripts',
    'normalizeRegexSourcePlacement',
    'getRegexScriptPlacements',
    'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase',
    'buildRegexScriptPattern',
    'regexScriptMatchesDepth',
    'expandRegexReplacement',
    'replacePlaceholders',
    'applyRegexScripts',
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

const scoped = context.extractAndScopeStyles(
    '<style>@import url(https://example.invalid/x.css); .status, body { background: url(https://example.invalid/a.png); position: fixed; z-index: 99999; color: red; }</style>ok',
    { msg: { id: 'message-1' }, actualIdx: 4 }
);
assert.equal(scoped.text, 'ok');
assert.match(scoped.styles, /\.mes\[data-message-id="message-1"\] \.status/);
assert.match(scoped.styles, /\.mes\[data-message-id="message-1"\] \{/);
assert.doesNotMatch(scoped.styles, /@import|https:\/\//i);
assert.doesNotMatch(scoped.styles, /position:\s*fixed|z-index/i);

assert.match(source, /marked@15\.0\.7\/marked\.min\.js/);
assert.match(source, /function formatMessage\(message, context\)/);
assert.match(source, /data-mesid=/);
assert.match(source, /mesid=/);
assert.match(source, /msg-bubble mes_text/);
assert.match(source, /charEditRegexEnabled/);
assert.match(source, /requestCharacterRegexConsent/);
assert.match(source, /FORBID_TAGS: \['script', 'iframe'/);
assert.match(source, /forPrompt: true/);

console.log('phase1-formatting: all assertions passed');

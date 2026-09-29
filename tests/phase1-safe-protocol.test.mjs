import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const mobileSyncSource = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'sync-www.mjs'), 'utf8');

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
    JSON,
    Number,
    String,
    Object,
    Array,
    RegExp,
    URL,
    structuredClone,
    state: { settings: { userName: 'Tester' } },
    t: key => key,
    cloneJsonData: value => structuredClone(value),
    FRONTEND_L2_MAX_CARD_SCRIPTS: 32,
    FRONTEND_L2_MAX_MODULE_BYTES: 3 * 1024 * 1024,
    FRONTEND_L2_MAX_CARD_SCRIPT_BYTES: 8 * 1024 * 1024,
    collectCharacterRegexRemoteHtmlUrls: () => [],
    collectCharacterMessageTagWidgets: () => [],
    isMvuInitVarEntry: () => false,
    window: {
        JSON5: { parse: text => JSON.parse(text) },
        jsyaml: { load: () => null }
    }
};
vm.createContext(context);
vm.runInContext("var CHARACTER_CARD_V3_SPEC = 'chara_card_v3';", context);

const placementStart = source.indexOf('var REGEX_SOURCE_PLACEMENTS =');
const placementEnd = source.indexOf('function normalizeRegexSourcePlacement', placementStart);
assert.notEqual(placementStart, -1, 'Missing REGEX_SOURCE_PLACEMENTS');
assert.notEqual(placementEnd, -1, 'Missing normalizeRegexSourcePlacement');
vm.runInContext(source.slice(placementStart, placementEnd), context);

[
    'isPlainObject',
    'cloneStringArray',
    'resolveCharacterCardPayload',
    'normalizeRegexSourcePlacement',
    'getRegexScriptPlacements',
    'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase',
    'createEmptyMvuData',
    'normalizeMvuData',
    'deepMergeMvuObject',
    'canonicalizeCommunityCardNewlines',
    'parseMvuIndentYaml',
    'parseMvuStructuredText',
    'extractMvuTaggedBlocks',
    'unwrapDeclarativeTemplateIife',
    'rewriteDeclarativeLodashGet',
    'canonicalizeDeclarativeTemplateSource',
    'parseDeclarativeScriptLocals',
    'resolveDeclarativeTemplateLocals',
    'parseDeclarativeTemplateSubset',
    'lookupMvuTemplateValue',
    'evaluateDeclarativeTemplateCondition',
    'renderDeclarativeTemplateSubset',
    'replaceMvuPromptMacrosInData',
    'splitMvuArguments',
    'parseMvuLiteral',
    'parseMvuSetCommands',
    'extractFirstJsonArrayText',
    'parseMvuJsonPatchOperationsWithDiagnostics',
    'parseMvuJsonPatchOperations',
    'parseJsonPointer',
    'getJsonPointerValue',
    'getJsonPointerParent',
    'removeJsonPointerValue',
    'addJsonPointerValue',
    'isMvuValueWithDescription',
    'applyMvuJsonPatchOperations',
    'mvuJsonPatchUsesEnvelopePaths',
    'applyMvuJsonPatchToMvuData',
    'collectMvuUpdateBlocks',
    'collectMvuUpdateCommands',
    'parseMvuPath',
    'getMvuPathValue',
    'setMvuPathValue',
    'isMvuTypeCompatible',
    'applyMvuContent',
    'collectCharacterCardDiagnosticStrings',
    'findUnknownCardMacros',
    'frontendScriptByteLength',
    'formatFrontendMib',
    'tavernHelperScriptHasRemoteImport',
    'isHostProtocolTavernHelperScript',
    'isHostDocumentMounterTavernHelperScript',
    'isMessageDomInjectorTavernHelperScript',
    'tavernHelperScriptDedupeKey',
    'getCharacterTavernHelperScriptRecords',
    'selectFrontendPinnedCardScripts',
    'getFrontendPinnedCardScripts',
    'analyzeCharacterCardCompatibility',
    'formatWorldInfoEntriesForPrompt'
].forEach(name => vm.runInContext(extractFunction(name), context));

const matrix = [
    { script: { placement: [2], markdownOnly: true }, source: 'AI_OUTPUT', phase: 'display', expected: true },
    { script: { placement: [2], markdownOnly: true }, source: 'AI_OUTPUT', phase: 'prompt', expected: false },
    { script: { placement: [2], promptOnly: true }, source: 'AI_OUTPUT', phase: 'prompt', expected: true },
    { script: { placement: [2], promptOnly: true }, source: 'USER_INPUT', phase: 'prompt', expected: false },
    { script: { placement: [1] }, source: 'USER_INPUT', phase: 'display', expected: true },
    { script: { placement: [1] }, source: 'USER_INPUT', phase: 'prompt', expected: true },
    { script: { placement: [5] }, source: 'WORLD_INFO', phase: 'prompt', expected: true }
];
matrix.forEach(row => {
    const actual = context.regexScriptHasPlacement(row.script, row.source)
        && context.regexScriptMatchesProcessingPhase(row.script, row.phase);
    assert.equal(actual, row.expected, `${row.source} x ${row.phase}`);
});
assert.equal(context.normalizeRegexSourcePlacement('REASONING'), 6);
assert.equal(context.normalizeRegexSourcePlacement(4), null);

const worldInfoContexts = [];
context.formatMessage = (value, regexContext) => {
    worldInfoContexts.push(regexContext);
    return `formatted:${value}`;
};
const originalWorldInfo = { 0: [{ content: 'lore', depth: 3 }] };
const formattedWorldInfo = context.formatWorldInfoEntriesForPrompt(originalWorldInfo, { name: 'Card' }, { id: 'chat' });
assert.equal(formattedWorldInfo[0][0].content, 'formatted:lore');
assert.equal(originalWorldInfo[0][0].content, 'lore', 'World Info formatting must not mutate stored entries');
assert.equal(worldInfoContexts[0].sourcePlacement, 'WORLD_INFO');
assert.equal(worldInfoContexts[0].processingPhase, 'prompt');
assert.equal(worldInfoContexts[0].depth, 3);

const update = `<UpdateVariable>
[
  {"op":"test","path":"/stat_data/hp","value":1},
  {"op":"replace","path":"/stat_data/hp","value":2},
  {"op":"add","path":"/stat_data/items/1","value":"b"},
  {"op":"copy","from":"/stat_data/hp","path":"/stat_data/copied"},
  {"op":"move","from":"/stat_data/copied","path":"/stat_data/moved"},
  {"op":"remove","path":"/stat_data/items/0"}
]
_.set('hp', 2, 3);//set wins after patch
</UpdateVariable>`;
const patched = context.applyMvuContent({
    stat_data: { hp: 1, items: ['a'], label: 'ready' },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
}, update);
assert.equal(patched.data.stat_data.hp, 3);
assert.deepEqual(patched.data.stat_data.items, ['b']);
assert.equal(patched.data.stat_data.moved, 2);
assert.equal(patched.data.stat_data.copied, undefined);
assert.equal(patched.commands.length, 7);
assert.equal(patched.commands.at(-1).type, 'set');
assert.equal(patched.patchErrors.length, 0);

const sgwPatched = context.applyMvuContent({
    stat_data: { 高松灯: { 好感度: 100 }, 千早爱音: { 好感度: 100 } },
    display_data: { 高松灯: { 好感度: 100 }, 千早爱音: { 好感度: 100 } },
    schema: {},
    initialized_lorebooks: {}
}, `<UpdateVariable>
<Analysis>在场角色好感小幅提升</Analysis>
<JSONPatch>
[
  { "op": "replace", "path": "/高松灯/好感度", "value": 112 },
  { "op": "replace", "path": "/千早爱音/好感度", "value": 108 }
]
</JSONPatch>
</UpdateVariable>`);
assert.equal(sgwPatched.patchErrors.length, 0);
assert.equal(sgwPatched.data.stat_data['高松灯']['好感度'], 112);
assert.equal(sgwPatched.data.stat_data['千早爱音']['好感度'], 108);
assert.equal(sgwPatched.data.display_data['高松灯']['好感度'], 112);

const rejected = context.applyMvuJsonPatchOperations(patched.data, [
    { op: 'add', path: '/stat_data/__proto__/polluted', value: true },
    { op: 'move', from: '/stat_data/hp', path: '/missing/child' }
]);
assert.equal(rejected.errors.length, 2);
assert.equal(rejected.data.stat_data.hp, 3, 'Failed move must not partially remove its source');
assert.equal(Object.prototype.polluted, undefined);

const template = '<%_ if (getvar("stat_data.hp") >= 3) { _%>HP=<%= getvar("stat_data.hp") %><%_ } else { _%>low<%_ } _%>';
const rendered = context.renderDeclarativeTemplateSubset(template, patched.data);
assert.equal(rendered.supported, true);
assert.equal(rendered.output, 'HP=3');
assert.equal(context.replaceMvuPromptMacrosInData('{{getvar::stat_data.moved}}', patched.data), '2');
assert.equal(context.replaceMvuPromptMacrosInData('{{getvar::stat_data.label}}', patched.data), 'ready');
assert.equal(context.renderDeclarativeTemplateSubset('<%= getvar("stat_data.label") %>', patched.data).output, 'ready');

const unsupported = '<% for (const item of getvar("stat_data.items")) { %>x<% } %>';
const refused = context.renderDeclarativeTemplateSubset(unsupported, patched.data);
assert.equal(refused.supported, false);
assert.equal(refused.output, unsupported);
assert.match(refused.diagnostics[0].code, /unsupported/);

const lodashIf = '<%_ if (_.get(stat_data, "hp", 0) >= 3) { _%>ok<%_ } else { _%>no<%_ } _%>';
const lodashRendered = context.renderDeclarativeTemplateSubset(lodashIf, patched.data);
assert.equal(lodashRendered.supported, true, JSON.stringify(lodashRendered.diagnostics));
assert.equal(lodashRendered.output, 'ok');

const diagnosticCard = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
        name: 'Diagnostic Fixture',
        first_mes: '<JSONPatch>[{"op":"add","path":"/stat_data/hp","value":1}]</JSONPatch><% while (true) { %>x<% } %>{{mystery::x}}',
        extensions: {
            TavernHelper_scripts: ['https://cdn.example.invalid/runtime.js']
        },
        character_book: {
            entries: [{ comment: '[InitVar] state', content: '{"stat_data":{"hp":0}}' }]
        }
    }
};
const diagnostics = context.analyzeCharacterCardCompatibility(diagnosticCard);
assert.equal(diagnostics.cardVersion, 'v3');
assert.equal(diagnostics.scripts.length, 1);
assert.deepEqual(diagnostics.domains, ['cdn.example.invalid']);
assert.equal(diagnostics.initVarCount, 1);
assert.equal(diagnostics.jsonPatchCount, 1);
assert.deepEqual(diagnostics.unknownMacros, ['mystery']);
assert.ok(diagnostics.unsupportedTemplates.length >= 1);
assert.equal(diagnostics.details.length >= 6, true);

assert.match(source, /sourcePlacement: String\(m\.role/);
assert.match(source, /sourcePlacement: isUser \? 'USER_INPUT' : 'AI_OUTPUT'/);
assert.match(source, /sourcePlacement: 'REASONING'/);
assert.match(source, /UpdateVariable\|JSONPatch\|json_patch\|initvar/);
assert.match(source, /appDialogDetails/);
assert.match(source, /showCharacterImportDiagnostics/);
assert.doesNotMatch(extractFunction('importPublicCard'), /showCharacterImportDiagnostics/);
assert.match(extractFunction('importPublicCard'), /fromPublicLibrary\s*=\s*true/);

[
    ['marked.min.js', 10000],
    ['json5.min.js', 10000],
    ['js-yaml.min.js', 10000]
].forEach(([file, minimumBytes]) => {
    assert.match(mobileSyncSource, new RegExp(file.replace('.', '\\.')));
    assert.ok(fs.statSync(path.join(root, 'mobile', 'vendor', file)).size > minimumBytes, `${file} must be bundled`);
});
['LICENSE.marked.txt', 'LICENSE.json5.txt', 'LICENSE.js-yaml.txt'].forEach(file => {
    assert.match(mobileSyncSource, new RegExp(file.replace('.', '\\.')));
    assert.ok(fs.statSync(path.join(root, 'mobile', 'vendor', file)).size > 500, `${file} must be bundled`);
});
const vendorContext = {};
vendorContext.window = vendorContext;
vendorContext.self = vendorContext;
vm.createContext(vendorContext);
['marked.min.js', 'json5.min.js', 'js-yaml.min.js'].forEach(file => {
    vm.runInContext(fs.readFileSync(path.join(root, 'mobile', 'vendor', file), 'utf8'), vendorContext);
});
assert.equal(typeof vendorContext.marked.parse, 'function');
assert.equal(typeof vendorContext.JSON5.parse, 'function');
assert.equal(typeof vendorContext.jsyaml.load, 'function');

console.log('phase1-safe-protocol: all assertions passed');

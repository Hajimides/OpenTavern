import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const yamlLoad = text => {
    const result = {};
    let section = null;
    String(text).split(/\r?\n/).forEach(line => {
        if (!line.trim()) return;
        const match = line.match(/^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/);
        if (!match) return;
        const indent = match[1].length;
        const value = match[3];
        if (!indent) {
            if (value) result[match[2]] = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
            else { result[match[2]] = {}; section = match[2]; }
        } else if (section) {
            result[section][match[2]] = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
        }
    });
    return result;
};

const context = {
    console,
    Date,
    JSON,
    Number,
    String,
    Math,
    Object,
    Array,
    RegExp,
    Set,
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value),
    cloneJsonData: value => JSON.parse(JSON.stringify(value)),
    hashFrontendText: text => String(text).split('').reduce((sum, char) => (sum + char.charCodeAt(0)) >>> 0, 0).toString(16),
    getConversationCharacters: conv => conv && conv.character ? [conv.character] : [],
    isGroupChat: () => false,
    state: { worldBooks: {} },
    MVU_STATE_VERSION: 1,
    MVU_CHECKPOINT_INTERVAL: 100,
    MVU_MAX_DATA_BYTES: 1024 * 1024,
    window: {
        JSON5: { parse: text => {
            if (/^\s*\{\s*stat_data\s*:/.test(text)) {
                const normalized = text.replace(/([{,]\s*)([A-Za-z_][\w]*)(\s*:)/g, '$1"$2"$3');
                return JSON.parse(normalized.replace(/'/g, '"'));
            }
            return JSON.parse(text);
        } },
        jsyaml: { load: yamlLoad }
    },
    persistState: () => {},
    document: { dispatchEvent: () => {} },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init.detail; }
};
vm.createContext(context);

[
    'createEmptyMvuData',
    'normalizeMvuData',
    'deepMergeMvuObject',
    'canonicalizeCommunityCardNewlines',
    'parseMvuIndentYaml',
    'parseMvuStructuredText',
    'getMvuEntryLabel',
    'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'passesCharacterFilter', 'passesConversationCharacterFilter', 'collectMvuWorldBookEntries',
    'isMvuInitVarEntry',
    'collectMvuInitVarEntries',
    'listCharacterGreetingSources',
    'extractNonEmptyInitVarBlocks',
    'collectMvuGreetingInitVarTexts',
    'extractMvuTaggedBlocks',
    'stripMvuControlBlocks',
    'unwrapDeclarativeTemplateIife',
    'rewriteDeclarativeLodashGet',
    'canonicalizeDeclarativeTemplateSource',
    'parseDeclarativeScriptLocals',
    'resolveDeclarativeTemplateLocals',
    'parseDeclarativeTemplateSubset',
    'lookupMvuTemplateValue',
    'evaluateDeclarativeTemplateCondition',
    'renderDeclarativeTemplateSubset',
    'replaceMvuPromptMacros',
    'replaceMvuPromptMacrosInData',
    'lookupWorldInfoEntryContent',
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
    'emitMvuUpdateEvents',
    'mergeParsedMvuInit',
    'unwrapMvuInitVarPayload',
    'collectMvuExtensionInitVarTexts',
    'parseMvuZodDefaultLiteral',
    'extractMvuZodObjectDefaults',
    'extractMvuDefaultsFromZodSchema',
    'collectMvuZodDefaultObjects',
    'tavernHelperScriptDedupeKey',
    'getCharacterTavernHelperScriptRecords',
    'tavernHelperScriptHasRemoteImport',
    'isHostProtocolTavernHelperScript',
    'getCharacterTavernHelperVariables',
    'seedConversationTavernHelperVariables',
    'buildMvuInitialData',
    'conversationHasMvuMarkers',
    'getMvuRuntimeState',
    'invalidateMvuRuntime',
    'getActiveMvuMessageContent',
    'getActiveMvuManualData',
    'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt',
    'updateMvuForAppendedMessage',
    'initializeMvuConversation',
    'rebuildMvuSnapshots',
    'ensureMvuConversation',
    'getMvuDataForMessage',
    'replaceMvuDataForMessage'
].forEach(name => vm.runInContext(extractFunction(name), context));

const conversation = {
    id: 'mvu-test',
    messages: [
        { role: 'assistant', id: 'greeting', swipes: ['hello', 'hello <UpdateVariable>_.set(\'stats.score\', 0, 8);</UpdateVariable>'], swipe_id: 0, content: 'hello' },
        { role: 'user', id: 'user-1', content: 'go' },
        { role: 'assistant', id: 'reply-1', content: '<UpdateVariable>_.set(\'stats.score\', 7, 9);//quest\n</UpdateVariable>Answer' }
    ],
    worldBookIds: ['book-1']
};
context.state.worldBooks['book-1'] = {
    name: 'MVU book',
    entries: {
        disabled: { comment: '[InitVar] disabled is still scanned', disable: true, content: "{stat_data: {stats: {score: 7, hp: 10}}}" },
        yaml: { comment: '[InitVar] yaml', enabled: false, content: 'stat_data:\n  mood: calm\n  level: 2' }
    }
};

assert.equal(context.conversationHasMvuMarkers(conversation), true);
assert.equal(context.conversationHasMvuMarkers({
    messages: [{ role: 'assistant', content: '<JSONPatch>[]</JSONPatch>' }]
}), true);
const mvu = context.initializeMvuConversation(conversation, false);
assert.equal(mvu.initial.stat_data.stats.score, 7);
assert.equal(mvu.initial.stat_data.mood, 'calm');
assert.equal(mvu.initial.stat_data.level, 2);
assert.equal(mvu.current.stat_data.stats.score, 9);
assert.equal(mvu.current.display_data.stats.score, '7->9(quest)');

const extensionInitConv = {
    id: 'mvu-ext-init',
    character: {
        name: '余烬',
        extensions: {
            mvu: {
                initvar: "---\n系统:\n  纪元天数: 1\n  时段: 清晨\n"
            }
        }
    },
    messages: [{ role: 'assistant', content: 'hello' }],
    worldBookIds: []
};
assert.equal(context.conversationHasMvuMarkers(extensionInitConv), true);
const extensionInitial = context.buildMvuInitialData(extensionInitConv);
assert.equal(extensionInitial.stat_data.系统.纪元天数, 1);
assert.equal(extensionInitial.stat_data.系统.时段, '清晨');

assert.equal(context.unwrapMvuInitVarPayload('<[initvar]变量初始化勿开_id16>\n资金余额: 850'), '资金余额: 850');

const zodDefaults = context.extractMvuDefaultsFromZodSchema(`
import { registerMvuSchema } from 'https://example.test/mvu_zod.js';
const Schema = z.object({
  主角: z.object({
    姓名: z.string().default('无名'),
    金币: z.number().default(0),
    在场: z.boolean().default(true)
  }),
  世界: z.object({
    地点: z.string().default('废墟')
  })
});
`);
assert.equal(zodDefaults.主角.姓名, '无名');
assert.equal(zodDefaults.主角.金币, 0);
assert.equal(zodDefaults.主角.在场, true);
assert.equal(zodDefaults.世界.地点, '废墟');

const zodConv = {
    id: 'mvu-zod',
    character: {
        name: '苍玄',
        extensions: {
            tavern_helper: {
                scripts: [{
                    type: 'script',
                    enabled: true,
                    name: '变量结构',
                    content: "import { registerMvuSchema } from 'https://example.test/mvu_zod.js';\nconst Schema = z.object({ 境界: z.string().default('炼气一层') });"
                }]
            }
        }
    },
    messages: [{ role: 'assistant', content: 'start' }],
    worldBookIds: []
};
assert.equal(context.conversationHasMvuMarkers(zodConv), true);
assert.equal(context.buildMvuInitialData(zodConv).stat_data.境界, '炼气一层');
assert.equal(context.getMvuDataForMessage(conversation, 'reply-1').stat_data.stats.score, 9);

const sgwAffinity = context.applyMvuContent({
    stat_data: { 高松灯: { 好感度: 100 } },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
}, '<UpdateVariable><JSONPatch>[{"op":"replace","path":"/高松灯/好感度","value":118}]</JSONPatch></UpdateVariable>');
assert.equal(sgwAffinity.data.stat_data['高松灯']['好感度'], 118);
assert.equal(sgwAffinity.patchErrors.length, 0);

const dialect = context.applyMvuContent({
    stat_data: { 主角: { 体力: 100, 金钱: 500 }, bag: ['券'] },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
}, `<UpdateVariable>
<JSONPatch>
[
  { "op": "delta", "path": "/主角/金钱", "value": -80 },
  { "op": "insert", "path": "/bag/-", "value": "门票" },
  { "op": "move", "from": "/主角/体力", "to": "/hp" }
]
</JSONPatch>
</UpdateVariable>`);
assert.equal(dialect.patchErrors.length, 0, JSON.stringify(dialect.patchErrors));
assert.equal(dialect.data.stat_data.主角.金钱, 420);
assert.deepEqual(dialect.data.stat_data.bag, ['券', '门票']);
assert.equal(dialect.data.stat_data.hp, 100);
assert.equal(dialect.data.stat_data.主角.体力, undefined);

const jsonPatchAlias = context.applyMvuContent({
    stat_data: { time: ['白天', 'desc'] },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
}, `<UpdateVariable>
<json_patch>
_.set('time', '白天', '夜幕已至');//开局
</json_patch>
</UpdateVariable>`);
assert.equal(jsonPatchAlias.commands.some(command => command.type === 'set' && command.path === 'time'), true);
assert.deepEqual(jsonPatchAlias.data.stat_data.time, ['夜幕已至', 'desc']);
assert.equal(Object.hasOwn(conversation.messages[2], 'mvuSnapshot'), false);
assert.equal(Object.hasOwn(conversation.messages[0], 'mvuSwipeSnapshots'), false);

assert.equal(context.parseMvuPath('stats.__proto__.polluted').length, 0);
assert.equal(context.parseMvuPath('stats.constructor.value').length, 0);
const protectedTarget = {};
assert.equal(context.setMvuPathValue(protectedTarget, '__proto__.polluted', true), false);
assert.equal(Object.prototype.polluted, undefined);

assert.equal(
    context.replaceMvuPromptMacros('{{get_message_variable::stat_data.stats.score}}', conversation),
    '9'
);
assert.equal(context.replaceMvuPromptMacros('<%= getvar("stat_data.mood") %>', conversation), 'calm');
assert.match(context.replaceMvuPromptMacros('{{format_message_variable::stat_data}}', conversation), /"score":9/);
conversation.character = {
    name: 'Cos',
    character_book: {
        entries: [
            { comment: '模式_店长', content: 'BOSS_MODE_PROMPT' },
            { comment: '模式_客户', content: 'CUSTOMER_MODE_PROMPT' }
        ]
    }
};
assert.match(context.replaceMvuPromptMacros('<%- await getwi(null, \'模式_店长\') %>', conversation), /BOSS_MODE_PROMPT/);
assert.match(
    context.replaceMvuPromptMacros(
        "<%_ if (typeof playerRole === 'undefined') var playerRole = getvar('stat_data.世界.玩家身份', { defaults: '店长' }); _%>\n<%_ if (playerRole === '消费客户') { _%>\n<%- await getwi(null, '模式_客户') %>\n<%_ } else { _%>\n<%- await getwi(null, '模式_店长') %>\n<%_ } _%>",
        conversation
    ),
    /BOSS_MODE_PROMPT/
);
assert.doesNotMatch(
    context.replaceMvuPromptMacros(
        "<%_ if (typeof playerRole === 'undefined') var playerRole = getvar('stat_data.世界.玩家身份', { defaults: '店长' }); _%>\n<%_ if (playerRole === '消费客户') { _%>\n<%- await getwi(null, '模式_客户') %>\n<%_ } else { _%>\n<%- await getwi(null, '模式_店长') %>\n<%_ } _%>",
        conversation
    ),
    /CUSTOMER_MODE_PROMPT/
);

const replacement = { stat_data: { stats: { score: 12 } }, display_data: {}, schema: {}, initialized_lorebooks: {} };
assert.equal(context.replaceMvuDataForMessage(conversation, 'reply-1', replacement), true);
assert.equal(context.getMvuDataForMessage(conversation, 'reply-1').stat_data.stats.score, 12);
context.rebuildMvuSnapshots(conversation);
assert.equal(context.getMvuDataForMessage(conversation, 'reply-1').stat_data.stats.score, 12);
assert.equal(context.replaceMvuDataForMessage(conversation, 'reply-1', { __proto__: { polluted: true } }), true);
assert.equal(Object.prototype.polluted, undefined);

assert.match(context.stripMvuControlBlocks('<initvar>x</initvar>shown<UpdateVariable>y</UpdateVariable>'), /^shown$/);

assert.equal(context.isMvuInitVarEntry({ comment: '[MVU] InitVar宝可梦初始设定', content: '训练家: 1' }), true);
const greetingConv = {
    id: 'greeting-initvar',
    character: { name: 'card', character_book: { entries: [] } },
    messages: [{
        role: 'assistant',
        id: 'g0',
        swipe_id: 0,
        content: '<开局>',
        swipes: [
            '<开局>',
            '<initvar>\n世界:\n  日: 1\n</initvar>'
        ]
    }],
    worldBookIds: []
};
context.initializeMvuConversation(greetingConv, true);
assert.equal(greetingConv.mvu.current.stat_data.世界, undefined);
greetingConv.messages[0].swipe_id = 1;
greetingConv.messages[0].content = greetingConv.messages[0].swipes[1];
context.initializeMvuConversation(greetingConv, true);
assert.equal(greetingConv.mvu.current.stat_data.世界.日, 1);

const disabledLoreConv = {
    id: 'disabled-initvar',
    character: {
        name: 'disabled-lore',
        character_book: {
            entries: [{ comment: '[initvar]勿开', enabled: false, content: '金币: 1' }]
        }
    },
    messages: [{ role: 'assistant', id: 'g0', content: 'hi' }],
    worldBookIds: []
};
assert.equal(context.buildMvuInitialData(disabledLoreConv).stat_data.金币, 1);

const prefaultDefaults = context.extractMvuDefaultsFromZodSchema(`
import { registerMvuSchema } from 'https://example.test/mvu_zod.js';
const Schema = z.object({ 金币: z.number().prefault(100) });
`);
assert.equal(prefaultDefaults.金币, 100);

const firstGreetingConv = {
    id: 'first-greeting-initvar',
    character: {
        name: '苍玄',
        first_mes: '<首页>',
        alternate_greetings: [
            '<initvar>\n主角状态:\n  剧本: A\n</initvar>',
            '<initvar>\n主角状态:\n  剧本: B\n</initvar>'
        ]
    },
    messages: [{ role: 'assistant', id: 'g0', swipe_id: 0, content: '<首页>' }],
    worldBookIds: []
};
const firstInit = context.buildMvuInitialData(firstGreetingConv);
assert.equal(firstInit.stat_data.主角状态.剧本, 'A');
assert.equal(firstGreetingConv.mvuInitVarGreetingIndex, 1);

const sgwTemplate = `<%
var love = Number(getvar('stat_data.高松灯.好感度')) || 0;
var stage = "";

if (love < 0) stage = "戒备";
else if (love < 350) stage = "陌生";
else if (love < 700) stage = "熟悉";
else if (love < 900) stage = "恋慕";
else stage = "不渝";
%>
<%= stage %> <%= love %>
<% if (stage === "戒备") { %>
戒备文案
<% } else if (stage === "陌生") { %>
陌生文案
<% } else if (stage === "熟悉") { %>
熟悉文案
<% } else if (stage === "恋慕") { %>
恋慕文案
<% } else if (stage === "不渝") { %>
不渝文案
<% } %>`;
const sgwParsed = context.parseDeclarativeTemplateSubset(sgwTemplate);
assert.equal(sgwParsed.supported, true, JSON.stringify(sgwParsed.diagnostics));
const sgwRendered = context.renderDeclarativeTemplateSubset(sgwTemplate, {
    stat_data: { 高松灯: { 好感度: 100 } },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
});
assert.equal(sgwRendered.supported, true, JSON.stringify(sgwRendered.diagnostics));
assert.match(sgwRendered.output, /陌生/);
assert.match(sgwRendered.output, /陌生文案/);
assert.doesNotMatch(sgwRendered.output, /Number\(getvar/);
assert.doesNotMatch(sgwRendered.output, /<%= stage %>/);

const rejectedGetwi = context.parseDeclarativeTemplateSubset('<% var catalog = await getwi("成就目录"); %>');
assert.equal(rejectedGetwi.supported, false);
const rejectedIncludes = context.parseDeclarativeTemplateSubset('<% if (bag.includes("钥匙")) { %>x<% } %>');
assert.equal(rejectedIncludes.supported, false);
const rejectedFn = context.parseDeclarativeTemplateSubset('<% x = Function("return 1")() %>');
assert.equal(rejectedFn.supported, false);

assert.match(source, /function emitMvuUpdateEvents\(/);
assert.match(source, /mag_variable_update_started/);
assert.match(source, /data: cloneJsonData\(getMvuDataForMessage/);
assert.doesNotMatch(source, /msg\.mvuSnapshot\s*=/);
assert.match(source, /window\.Mvu=\{getMvuData/);

console.log('phase4-mvu-adapter: all assertions passed');

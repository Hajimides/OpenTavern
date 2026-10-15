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
    assert.notEqual(next, -1, 'Missing boundary after ' + name);
    return source.slice(start, next).trim();
}

const context = {
    console,
    JSON,
    Number,
    String,
    TextEncoder,
    Math,
    Object,
    Array,
    RegExp,
    Set,
    Map,
    Date,
    structuredClone,
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value),
    cloneJsonData: value => JSON.parse(JSON.stringify(value)),
    hashFrontendText: text => String(text).split('').reduce((sum, char) => (sum + char.charCodeAt(0)) >>> 0, 0).toString(16),
    replacePlaceholders: (text, charName, userName) => String(text || '').replace(/\{\{char\}\}/gi, charName || '').replace(/\{\{user\}\}/gi, userName || ''),
    getConversationCharacters: conv => conv && conv.character ? [conv.character] : [],
    isGroupChat: () => false,
    getCurrentSpeakerCharacter: conv => conv && conv.character,
    persistState() {},
    state: { settings: { userName: 'User' }, worldBooks: {} },
    MVU_STATE_VERSION: 1,
    MVU_CHECKPOINT_INTERVAL: 100,
    MVU_MAX_DATA_BYTES: 1024 * 1024,
    FRONTEND_L2_MAX_CARD_SCRIPTS: 32,
    FRONTEND_L2_MAX_MODULE_BYTES: 3 * 1024 * 1024,
    FRONTEND_L2_MAX_CARD_SCRIPT_BYTES: 8 * 1024 * 1024,
    FRONTEND_L2_MAX_TOTAL_BYTES: 8 * 1024 * 1024,
    window: {
        JSON5: { parse: text => JSON.parse(text) },
        jsyaml: {
            load() { throw new Error('strict yaml rejected'); }
        }
    },
    document: { dispatchEvent() {} },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; }
};
vm.createContext(context);
vm.runInContext('var REGEX_SOURCE_PLACEMENTS = { MD_DISPLAY: 0, USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 };', context);
vm.runInContext('var WI_POS = { BEFORE_CHAR: 0, AFTER_CHAR: 1, BEFORE_EX: 2, AFTER_EX: 3, TOP_AN: 4, BOTTOM_AN: 5, AT_DEPTH: 6, OUTLET: 7 };', context);

[
    'canonicalizeCommunityCardNewlines',
    'canonicalizeStatusPlaceholders',
    'unwrapCommunityCardMarkup',
    'canonicalizeWorldInfoUid',
    'normalizeWIEntry',
    'normalizeImportedWorldInfo',
    'tavernHelperScriptHasRemoteImport',
    'isHostProtocolTavernHelperScript',
    'isHostDocumentMounterTavernHelperScript',
    'isMessageDomInjectorTavernHelperScript',
    'tavernHelperScriptDedupeKey',
    'getCharacterTavernHelperScriptRecords',
    'getCharacterTavernHelperVariables',
    'seedConversationTavernHelperVariables',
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
    'getEnabledRegexScripts',
    'applyRegexScripts',
    'formatMessage',
    'isAssistantHtmlFenceLanguage',
    'isFrontendHtmlDocument',
    'looksLikeHtmlFragment',
    'splitAssistantMessageSegments',
    'createEmptyMvuData',
    'normalizeMvuData',
    'deepMergeMvuObject',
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
    'lookupWorldInfoEntryContent',
    'unwrapDeclarativeTemplateIife',
    'rewriteDeclarativeLodashGet',
    'canonicalizeDeclarativeTemplateSource',
    'parseDeclarativeScriptLocals',
    'resolveDeclarativeTemplateLocals',
    'parseDeclarativeTemplateSubset',
    'lookupMvuTemplateValue',
    'evaluateDeclarativeTemplateCondition',
    'renderDeclarativeTemplateSubset',
    'parseMvuLiteral',
    'parseMvuPath',
    'getMvuPathValue',
    'setMvuPathValue',
    'mergeParsedMvuInit',
    'unwrapMvuInitVarPayload',
    'collectMvuExtensionInitVarTexts',
    'parseMvuZodDefaultLiteral',
    'extractMvuZodObjectDefaults',
    'extractMvuDefaultsFromZodSchema',
    'collectMvuZodDefaultObjects',
    'buildMvuInitialData',
    'conversationHasMvuMarkers',
    'getMvuRuntimeState',
    'invalidateMvuRuntime',
    'getActiveMvuMessageContent',
    'frontendScriptByteLength',
    'formatFrontendMib',
    'selectFrontendPinnedCardScripts',
    'getFrontendPinnedCardScripts',
    'describeFrontendPinnedScriptRequirements',
    'persistSillyTavernMacroEnv'
].forEach(name => {
    vm.runInContext(extractFunction(name), context);
});

const stringBook = context.normalizeImportedWorldInfo({
    name: 'string-ids',
    entries: [
        { id: 'npc_suluo_001', keys: ['苏洛'], comment: '角色：苏洛', content: 'a', enabled: true, position: 'after_char' },
        { id: 'npc_lin_001', keys: ['林清许'], comment: '角色：林清许', content: 'b', enabled: true, position: 'after_char' },
        { uid: 0, keys: ['zero'], comment: 'keep-zero', content: 'c', enabled: true }
    ]
});
assert.equal(Object.keys(stringBook.entries).length, 3);
assert.equal(stringBook.entries.npc_suluo_001.uid, 'npc_suluo_001');
assert.equal(stringBook.entries['0'].uid, 0);
assert.ok(stringBook.entries.npc_suluo_001.key.includes('苏洛'));

const crlfCharacter = {
    name: 'CRLF',
    regexScriptsEnabled: true,
    extensions: {
        regex_scripts: [{
            scriptName: 'header',
            findRegex: '/\\[头部状态栏\\]\\n*归属：(.*?)\\n*\\[\\/头部状态栏\\]/gm',
            replaceString: '<div class="hud">$1</div>',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
            disabled: false
        }]
    }
};
const crlfSource = '[头部状态栏]\r\n归属：明德中学\r\n[/头部状态栏]\r\n正文';
const crlfDisplay = context.formatMessage(crlfSource, {
    character: crlfCharacter,
    processingPhase: 'display',
    sourcePlacement: 'AI_OUTPUT',
    depth: 0
});
assert.match(crlfDisplay, /<div class="hud">明德中学<\/div>/);
assert.doesNotMatch(crlfDisplay, /\[头部状态栏\]/);

const contentCharacter = {
    name: 'Content',
    regexScriptsEnabled: true,
    extensions: {
        regex_scripts: [{
            scriptName: '正文美化',
            findRegex: '/<content>([\\s\\S]*?)<\\/content>/g',
            replaceString: '<div class="prose">$1</div>',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
            disabled: false
        }]
    }
};
const contentDisplay = context.formatMessage('<content>你醒了，契约者。</content>', {
    character: contentCharacter,
    processingPhase: 'display',
    sourcePlacement: 'AI_OUTPUT',
    depth: 0
});
assert.match(contentDisplay, /<div class="prose">你醒了，契约者。<\/div>/);

const leftover = context.formatMessage('<content>plain</content>', {
    character: { name: 'NoRegex', regexScriptsEnabled: true, extensions: { regex_scripts: [] } },
    processingPhase: 'display',
    sourcePlacement: 'AI_OUTPUT'
});
assert.equal(leftover, 'plain');

const dupCharacter = {
    extensions: {
        tavern_helper: {
            scripts: [{ id: 'mvu-1', type: 'script', enabled: true, name: 'MVU', content: "import 'https://example.test/MagVarUpdate/artifact/bundle.js'" }]
        }
    },
    rawCard: {
        data: {
            extensions: {
                tavern_helper: {
                    scripts: [{ id: 'mvu-1', type: 'script', enabled: true, name: 'MVU', content: "import 'https://example.test/MagVarUpdate/artifact/bundle.js'" }]
                }
            }
        }
    }
};
assert.equal(context.getCharacterTavernHelperScriptRecords(dupCharacter).length, 1);
assert.equal(context.getFrontendPinnedCardScripts(dupCharacter).length, 0);

const tildeFence = '旁白。\n\n~~~html\n<!DOCTYPE html><html><body><div>洛托姆</div></body></html>\n~~~';
const tildeSegs = context.splitAssistantMessageSegments(tildeFence);
assert.equal(tildeSegs.some(seg => seg.type === 'widget' && /洛托姆/.test(seg.value)), true);
assert.equal(tildeSegs.some(seg => seg.type === 'text' && /旁白/.test(seg.value)), true);

assert.equal(context.isMvuInitVarEntry({ comment: '[MVU] InitVar宝可梦初始设定', content: '训练家: {}' }), true);
assert.equal(context.isMvuInitVarEntry({ comment: '[initvar]变量初始化勿开', content: 'a: 1' }), true);

const yaml = [
    '世界:',
    '  日期: 圣光历1497年1月1日',
    '  基础状态:',
    '    职业信息: {}',
    '    冒险者等级: "F"',
    '    总等级: 1',
    '    待分配职业等级: 0'
].join('\n');
const parsedYaml = context.parseMvuStructuredText(yaml);
assert.equal(parsedYaml.世界.日期, '圣光历1497年1月1日');
assert.equal(parsedYaml.世界.基础状态.冒险者等级, 'F');
assert.equal(parsedYaml.世界.基础状态.总等级, 1);
assert.equal(Object.keys(parsedYaml.世界.基础状态.职业信息).length, 0);

const conv = {
    id: 'pipeline',
    character: {
        name: '尸变',
        extensions: {
            tavern_helper: {
                variables: { phone_data: { theme: 'dark' } }
            }
        },
        character_book: {
            entries: [{ comment: '[MVU] InitVar宝可梦初始设定', content: '训练家:\n  活力: 3\n' }]
        }
    },
    messages: [{
        role: 'assistant',
        id: 'g0',
        swipe_id: 0,
        content: '<开局>',
        swipes: [
            '<开局>',
            '<自定义>\n<initvar>\n世界:\n  当前日期: 2024年01月01日\n</initvar>\n</自定义>'
        ]
    }],
    worldBookIds: []
};
context.state.worldBooks = {};
const initial = context.buildMvuInitialData(conv);
assert.equal(initial.stat_data.训练家.活力, 3);
assert.equal(initial.stat_data.世界, undefined);

conv.messages[0].swipe_id = 1;
conv.messages[0].content = conv.messages[0].swipes[1];
const afterSwipe = context.buildMvuInitialData(conv);
assert.equal(afterSwipe.stat_data.训练家.活力, 3);
assert.equal(afterSwipe.stat_data.世界.当前日期, '2024年01月01日');

context.seedConversationTavernHelperVariables(conv);
assert.equal(conv.stLocalVars.phone_data.theme, 'dark');
context.seedConversationTavernHelperVariables(conv);
assert.equal(conv.stLocalVars.phone_data.theme, 'dark');

const ejs = "<%_ if (getvar('stat_data.NPC状态.伊吹萃香.在场状态', { defaults: '在场' }) === '在场') { _%>在场<%_ } else { _%>缺席<%_ } _%>\n<%- await getwi('副本任务规范') %>";
const parsedEjs = context.parseDeclarativeTemplateSubset(ejs);
assert.equal(parsedEjs.supported, true, JSON.stringify(parsedEjs.diagnostics));
const rendered = context.renderDeclarativeTemplateSubset(ejs, {
    stat_data: { NPC状态: { 伊吹萃香: { 在场状态: '在场' } } },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
}, {
    conv: {
        character: {
            character_book: {
                entries: [{ comment: '副本任务规范', keys: ['副本任务规范'], content: '任务条文' }]
            }
        }
    }
});
assert.equal(rendered.supported, true);
assert.match(rendered.output, /在场/);
assert.match(rendered.output, /任务条文/);

const relative = context.evaluateDeclarativeTemplateCondition(
    "getvar('NPC状态.伊吹萃香.在场状态') === '在场'",
    { stat_data: { NPC状态: { 伊吹萃香: { 在场状态: '在场' } } } }
);
assert.equal(relative.supported, true);
assert.equal(relative.value, true);

const lodashTemplate = "<%_ if (_.get(stat_data, 'NPC状态.伊吹萃香.在场状态', '缺席') === '在场') { _%>在场<%_ } else { _%>缺席<%_ } _%>";
const lodashRendered = context.renderDeclarativeTemplateSubset(lodashTemplate, {
    stat_data: { NPC状态: { 伊吹萃香: { 在场状态: '在场' } } },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
});
assert.equal(lodashRendered.supported, true, JSON.stringify(lodashRendered.diagnostics));
assert.equal(lodashRendered.output, '在场');

const messageVarTemplate = 'HP=<%= getMessageVar("stat_data.训练家.活力") %>';
const messageVarRendered = context.renderDeclarativeTemplateSubset(messageVarTemplate, afterSwipe);
assert.equal(messageVarRendered.supported, true);
assert.match(messageVarRendered.output, /3/);

const defineTemplate = "<%_ const difficulty = getvar('stat_data.mode', { defaults: 'story' }); _%><%_ if (difficulty === 'story') { _%>ok<%_ } else { _%>no<%_ } _%>";
const defineRendered = context.renderDeclarativeTemplateSubset(defineTemplate, {
    stat_data: { mode: 'story' },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
});
assert.equal(defineRendered.supported, true, JSON.stringify(defineRendered.diagnostics));
assert.equal(defineRendered.output, 'ok');

const req = context.describeFrontendPinnedScriptRequirements([
    { source: "fetch('https://api.openai.com/v1/chat/completions')" }
]);
assert.equal(req.needsNetwork, true);

const env = { persist: true, conv: { stLocalVars: { keep: 1 } }, vars: { added: 2 } };
context.persistSillyTavernMacroEnv(env);
assert.equal(env.conv.stLocalVars.keep, 1);
assert.equal(env.conv.stLocalVars.added, 2);

console.log('community-card-pipeline: all assertions passed');

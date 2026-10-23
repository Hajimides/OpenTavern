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

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
}

function pngWithCharaAndCcv3(chara, ccv3) {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const encode = obj => Buffer.concat([
        Buffer.from(obj.keyword + '\0', 'utf8'),
        Buffer.from(Buffer.from(JSON.stringify(obj.json), 'utf8').toString('base64'), 'utf8')
    ]);
    return Buffer.concat([
        sig,
        pngChunk('IHDR', Buffer.alloc(13)),
        pngChunk('tEXt', encode({ keyword: 'chara', json: chara })),
        pngChunk('tEXt', encode({ keyword: 'ccv3', json: ccv3 })),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

const REGEX_SOURCE_PLACEMENTS = { MD_DISPLAY: 0, USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 };
function normalizeRegexSourcePlacement(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'number' && Number.isFinite(value)) {
        const map = { 0: 'MD_DISPLAY', 1: 'USER_INPUT', 2: 'AI_OUTPUT', 3: 'SLASH_COMMAND', 5: 'WORLD_INFO', 6: 'REASONING' };
        return map[value] || null;
    }
    const s = String(value).toUpperCase();
    return ['MD_DISPLAY', 'USER_INPUT', 'AI_OUTPUT', 'SLASH_COMMAND', 'WORLD_INFO', 'REASONING'].includes(s) ? s : null;
}

const context = {
    console,
    atob,
    btoa,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    URL,
    JSON,
    Number,
    String,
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
    cloneStringArray: value => Array.isArray(value) ? value.map(String) : [],
    hashFrontendText: text => String(text).split('').reduce((sum, char) => (sum + char.charCodeAt(0)) >>> 0, 0).toString(16),
    replacePlaceholders: (text, charName, userName) => String(text || '').replace(/\{\{char\}\}/gi, charName || '').replace(/\{\{user\}\}/gi, userName || ''),
    getConversationCharacters: conv => conv && conv.character ? [conv.character] : [],
    isGroupChat: () => false,
    getCurrentSpeakerCharacter: conv => conv && conv.character,
    state: { settings: { userName: 'User' }, worldBooks: {} },
    REGEX_SOURCE_PLACEMENTS,
    normalizeRegexSourcePlacement,
    FRONTEND_L2_MAX_CARD_SCRIPTS: 32,
    FRONTEND_L2_MAX_MODULE_BYTES: 3 * 1024 * 1024,
    FRONTEND_L2_MAX_CARD_SCRIPT_BYTES: 8 * 1024 * 1024,
    FRONTEND_L2_MAX_TOTAL_BYTES: 8 * 1024 * 1024,
    CHARACTER_CARD_V3_SPEC: 'chara_card_v3',
    MVU_STATE_VERSION: 1,
    window: {
        JSON5: { parse: text => JSON.parse(text) },
        jsyaml: {
            load(text) {
                const result = {};
                String(text).split(/\r?\n/).forEach(line => {
                    const match = line.match(/^(\s*)([^:]+):\s*(.*)$/);
                    if (!match) return;
                    const key = match[2].trim();
                    const value = match[3];
                    if (!match[1]) {
                        if (value) result[key] = /^\d+$/.test(value) ? Number(value) : value.replace(/^"|"$/g, '');
                        else result[key] = {};
                    }
                });
                return result;
            }
        }
    },
    persistState() { context.persisted = true; },
    persisted: false,
    t: key => key
};
context.getFrontendRpcContext = () => ({ conv: context.slashConv });
vm.createContext(context);
vm.runInContext('var frontendRegexRemoteHtmlCache = Object.create(null);', context);

[
    'canonicalizeCommunityCardNewlines',
    'canonicalizeStatusPlaceholders',
    'unwrapCommunityCardMarkup',
    'getMessageRegexDepth',
    'decodeBase64Utf8',
    'tavernHelperScriptHasRemoteImport',
    'isHostProtocolTavernHelperScript',
    'isHostDocumentMounterTavernHelperScript',
    'isMessageDomInjectorTavernHelperScript',
    'extractRegexRemoteHtmlLoadUrl',
    'collectCharacterRegexRemoteHtmlUrls',
    'rewriteRegexRemoteHtmlReplacement',
    'rememberRegexRemoteHtml',
    'collectCharacterMessageTagWidgets',
    'collectMessageTagWidgetsFromScripts',
    'applyMessageTagWidgetHtml',
    'getMessageTagWidgetHtml',
    'getCharacterRegexScripts',
    'characterHasRegexScripts',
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
    'isPlainObject',
    'cloneJsonData',
    'createEmptyMvuData',
    'normalizeMvuData',
    'deepMergeMvuObject',
    'parseMvuIndentYaml',
    'parseMvuStructuredText',
    'getMvuEntryLabel',
    'extractMvuTaggedBlocks',
    'stripMvuControlBlocks',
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
    'tavernHelperScriptDedupeKey',
    'getCharacterTavernHelperScriptRecords',
    'frontendScriptByteLength',
    'formatFrontendMib',
    'selectFrontendPinnedCardScripts',
    'getFrontendPinnedCardScripts',
    'parseFrontendSlashSetvar',
    'writeFrontendSlashVar',
    'coerceSillyTavernVarNumber'
].forEach(name => {
    vm.runInContext(extractFunction(name), context);
});
['inflatePngZlibBytes', 'decodePngTextPayload'].forEach(name => {
    try { vm.runInContext(extractFunction(name), context); } catch (_) {}
});
{
    const start = source.indexOf('async function extractCharaFromPng(');
    assert.notEqual(start, -1, 'Missing extractCharaFromPng');
    const brace = source.indexOf('{', start);
    let depth = 0;
    for (let i = brace; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}') {
            depth--;
            if (depth === 0) {
                vm.runInContext(source.slice(start, i + 1), context);
                break;
            }
        }
    }
}

assert.equal(context.canonicalizeStatusPlaceholders('<StatusPlaceHolderlmpl/>'), '<StatusPlaceHolderImpl/>');
assert.equal(context.canonicalizeStatusPlaceholders('<StatusPlaceHolder/>'), '<StatusPlaceHolderImpl/>');
assert.match(context.unwrapCommunityCardMarkup('<content>\nhello {{user}}\n</content>\n<UpdateVariable></UpdateVariable>'), /^hello \{\{user\}\}/);

const conv = {
    messages: [
        { role: 'assistant', id: 'g', content: 'hi' },
        { role: 'user', id: 'u1', content: 'go' },
        { role: 'assistant', id: 'a1', content: 'ok' }
    ]
};
assert.equal(context.getMessageRegexDepth(conv, conv.messages[2]), 0);
assert.equal(context.getMessageRegexDepth(conv, conv.messages[0]), 2);

const depthConv = {
    messages: [
        { role: 'assistant', id: 'g', content: 'hi' },
        { role: 'system', id: 's1', content: 'hidden' },
        { role: 'user', id: 'u1', content: 'go' },
        { role: 'assistant', id: 'a1', content: '<StatusPlaceHolderImpl/>' }
    ]
};
assert.equal(context.getMessageRegexDepth(depthConv, depthConv.messages[3]), 0, 'latest chat message is depth 0');
assert.equal(context.getMessageRegexDepth(depthConv, depthConv.messages[2]), 1);
assert.equal(context.getMessageRegexDepth(depthConv, depthConv.messages[0]), 2, 'system messages do not consume regex depth');
assert.equal(context.regexScriptMatchesDepth({ maxDepth: 2 }, 0), true);
assert.equal(context.regexScriptMatchesDepth({ maxDepth: 2 }, 2), true);
assert.equal(context.regexScriptMatchesDepth({ maxDepth: 2 }, 3), false);
assert.equal(context.regexScriptMatchesDepth({ minDepth: 2 }, 0), false);
assert.equal(context.regexScriptMatchesDepth({ minDepth: 2 }, 2), true);

const depthCharacter = {
    regexScriptsEnabled: true,
    extensions: {
        regex_scripts: [{
            scriptName: 'status-near',
            findRegex: '/<StatusPlaceHolderImpl\\/>/g',
            replaceString: 'HUD',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
            disabled: false,
            maxDepth: 1
        }]
    }
};
assert.equal(context.applyRegexScripts('<StatusPlaceHolderImpl/>', depthCharacter, {
    processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0
}), 'HUD');
assert.equal(context.applyRegexScripts('<StatusPlaceHolderImpl/>', depthCharacter, {
    processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 2
}), '<StatusPlaceHolderImpl/>');

const htmlB64 = Buffer.from('<!doctype html><html><body><script>var PLAYER_NAMES = null;</script>GAME</body></html>', 'utf8').toString('base64');
const mahjongCharacter = {
    name: 'Mahjong Probe',
    regexScriptsEnabled: true,
    extensions: {
        regex_scripts: [{
            scriptName: '麻将对局',
            findRegex: '/<mahjong>[\\s\\S]*?<\\/mahjong>/g',
            replaceString: '',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
            disabled: false
        }],
        tavern_helper: {
            scripts: [
                {
                    type: 'script',
                    enabled: true,
                    name: 'MVU 变量系统',
                    content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js'"
                },
                {
                    type: 'script',
                    enabled: true,
                    name: '麻将前端系统',
                    content: "const MAHJONG_REGEX = /<mahjong>(.*?)<\\/mahjong>/i;\nconst MAHJONG_HTML_B64 = '" + htmlB64 + "';\neventOn(tavern_events.CHARACTER_MESSAGE_RENDERED, (messageId) => inject(messageId));\n$mesText.append(container);"
                }
            ]
        }
    }
};

assert.equal(context.getFrontendPinnedCardScripts(mahjongCharacter).length, 0);
assert.equal(context.getFrontendPinnedCardScripts({
    extensions: {
        tavern_helper: {
            scripts: [{
                type: 'script',
                enabled: true,
                name: 'status-mount',
                content: 'window.top.document.querySelector("#chat .mes_text");'
            }]
        }
    }
}).length, 1, 'host-dom mounters pin into the message overlay iframe');
assert.equal(context.isHostProtocolTavernHelperScript({
    content: "import'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';"
}), true);
assert.equal(context.collectCharacterMessageTagWidgets(mahjongCharacter).length, 1);

const displayed = context.applyRegexScripts(
    'begin <mahjong>宫永咲,原村和,片冈优希</mahjong> end',
    mahjongCharacter,
    { processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0 }
);
assert.match(displayed, /```html/);
assert.match(displayed, /PLAYER_NAMES = \["宫永咲","原村和","片冈优希"\]/);
assert.match(displayed, /GAME/);
assert.doesNotMatch(displayed, /<mahjong>/);

const prompted = context.applyRegexScripts(
    '【开场白】\n<StatusPlaceHolderlmpl/>',
    {
        regexScriptsEnabled: true,
        regexScriptsPromptEnabled: true,
        extensions: {
            regex_scripts: [{
                scriptName: '状态栏',
                findRegex: '/<StatusPlaceHolderImpl\\s*\\/>/g',
                replaceString: '```html\n<!DOCTYPE html><html><body>HUD</body></html>\n```',
                placement: [2],
                markdownOnly: true,
                promptOnly: false,
                disabled: false
            }, {
                scriptName: '开场白',
                findRegex: '/【开场白】/g',
                replaceString: '',
                placement: [2],
                markdownOnly: false,
                promptOnly: true,
                disabled: false
            }]
        }
    },
    { processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0 }
);
assert.match(prompted, /HUD/);
assert.doesNotMatch(prompted, /StatusPlaceHolder/);

context.slashConv = { stLocalVars: {}, updated: 0 };
const parsed = context.parseFrontendSlashSetvar('/setvar key=p_name value=真冬');
assert.equal(parsed.key, 'p_name');
assert.equal(parsed.value, '真冬');
assert.equal(context.writeFrontendSlashVar({}, 'p_bg', '涩谷', 'set'), true);
assert.equal(context.slashConv.stLocalVars.p_bg, '涩谷');
assert.equal(context.persisted, true);

const png = pngWithCharaAndCcv3(
    { spec: 'chara_card_v2', data: { name: 'V2 Only', character_book: { entries: [] } } },
    { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'V3 Preferred', character_book: { entries: [{ comment: 'keep' }] } } }
);
const extracted = await context.extractCharaFromPng({ arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) });
assert.equal(extracted.spec, 'chara_card_v3');
assert.equal(extracted.data.name, 'V3 Preferred');

const sqkMahjong = path.join(root, 'sqk/set1/-2026-05-17.extracted.json');
const sqkPjsk = path.join(root, 'sqk/set1/pjsk_0827.extracted.json');
if (fs.existsSync(sqkMahjong) && fs.existsSync(sqkPjsk)) {
    const mahjongCard = JSON.parse(fs.readFileSync(sqkMahjong, 'utf8'));
    const pjskCard = JSON.parse(fs.readFileSync(sqkPjsk, 'utf8'));
    const importedMahjong = {
        name: mahjongCard.data.name,
        regexScriptsEnabled: true,
        regexScriptsPromptEnabled: true,
        extensions: mahjongCard.data.extensions,
        character_book: mahjongCard.data.character_book,
        first_mes: mahjongCard.data.first_mes
    };
    const mahjongDisplay = context.applyRegexScripts(importedMahjong.first_mes, importedMahjong, {
        processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0
    });
    assert.match(mahjongDisplay, /<!DOCTYPE html>/i);
    assert.doesNotMatch(mahjongDisplay, /【开场白】/);

    const importedPjsk = {
        name: pjskCard.data.name,
        regexScriptsEnabled: true,
        extensions: pjskCard.data.extensions,
        first_mes: pjskCard.data.first_mes,
        alternate_greetings: pjskCard.data.alternate_greetings
    };
    const pjskDisplay = context.applyRegexScripts(importedPjsk.first_mes, importedPjsk, {
        processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0
    });
    assert.match(pjskDisplay, /<!DOCTYPE html>/i);
    assert.doesNotMatch(pjskDisplay, /【开场白】/);
    const greet = context.unwrapCommunityCardMarkup(pjskCard.data.alternate_greetings[0]);
    const applied = context.applyMvuContent({
        stat_data: { time: ['待定', 'desc'], scene: ['待定', 'desc'] },
        display_data: {},
        schema: {},
        initialized_lorebooks: {}
    }, greet);
    assert.equal(applied.commands.filter(command => command.type === 'set').length >= 2, true);
}

assert.match(source, /ccv3Json/);
assert.match(source, /op === 'delta'/);
assert.match(source, /json_patch/);
assert.match(source, /parseFrontendSlashSetvar/);
assert.match(source, /indexedDB/);
assert.match(source, /createChatMessages/);
assert.match(source, /isHostProtocolTavernHelperScript/);

assert.equal(context.isHostProtocolTavernHelperScript({
    content: "import 'https://cdn.jsdelivr.net/gh/NLKASHEI/MVU-offline@v1.0.1/mvu_bundle_full.js'"
}), true);
assert.equal(context.isHostProtocolTavernHelperScript({
    content: "import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/variable_zod.js';\nexport const Schema = z.object({});"
}), true);
assert.equal(context.isHostDocumentMounterTavernHelperScript({
    content: 'window.top.document.getElementById("chat");'
}), true);
assert.equal(context.isMessageDomInjectorTavernHelperScript({
    content: 'parent.document.querySelector("#chat .mes_text");'
}), true);

const oversizeCharacter = {
    extensions: {
        tavern_helper: {
            scripts: [{
                type: 'script',
                enabled: true,
                name: 'huge-local',
                content: 'console.log("local");\n' + 'x'.repeat(3.2 * 1024 * 1024)
            }, {
                type: 'script',
                enabled: true,
                name: 'keep',
                content: 'console.log("small pinnable script");'
            }]
        }
    }
};
assert.doesNotThrow(() => context.getFrontendPinnedCardScripts(oversizeCharacter));
const pinSelection = context.selectFrontendPinnedCardScripts(oversizeCharacter);
const pinnedNames = pinSelection.selected.map(script => script.name);
assert.equal(pinnedNames.length, 1);
assert.equal(pinnedNames[0], 'keep');
assert.equal(pinSelection.skipped.length, 1);
assert.equal(pinSelection.skipped[0].name, 'huge-local');
assert.equal(pinSelection.skipped[0].reason, 'script-size');

const sevenHundred = 'y'.repeat(700 * 1024);
const twinCharacter = {
    name: 'Twin',
    extensions: {
        tavern_helper: {
            scripts: [
                { type: 'script', enabled: true, name: 'a', content: sevenHundred + 'A' },
                { type: 'script', enabled: true, name: 'b', content: sevenHundred + 'B' }
            ]
        }
    }
};
const twins = context.selectFrontendPinnedCardScripts(twinCharacter);
assert.equal(twins.selected.map(script => script.name).join(','), 'a,b');
assert.equal(twins.skipped.length, 0);

const loadUrl = "https://testingcf.jsdelivr.net/gh/example/status.html";
const loadStub = "```\n<body>\n<script>\n$('body').load('" + loadUrl + "')\n</script>\n</body>\n```";
assert.equal(context.extractRegexRemoteHtmlLoadUrl(loadStub), loadUrl);
assert.equal(context.rewriteRegexRemoteHtmlReplacement(loadStub), loadStub);
context.rememberRegexRemoteHtml(loadUrl, '<!DOCTYPE html><html><body>HUD</body></html>');
assert.match(context.rewriteRegexRemoteHtmlReplacement(loadStub), /<!DOCTYPE html>/);
assert.equal(context.collectCharacterRegexRemoteHtmlUrls({
    extensions: { regex_scripts: [{ findRegex: '<StatusPlaceHolderImpl/>', replaceString: loadStub, disabled: false }] }
}).join('\n'), loadUrl);

console.log('community-engine-card-compat: all assertions passed');

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const sqk = path.join(root, 'sqk');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after ' + name);
    return source.slice(start, next).trim();
}

function loadVendor(name) {
    const code = fs.readFileSync(path.join(root, 'mobile/vendor', name), 'utf8');
    const sandbox = { module: { exports: {} }, exports: {}, console };
    vm.runInNewContext(code, sandbox, { filename: name });
    return sandbox.module.exports;
}

function walkPngs(dir) {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...walkPngs(full));
        else if (ent.name.toLowerCase().endsWith('.png')) out.push(full);
    }
    return out;
}

function extractPngCard(file) {
    const bytes = fs.readFileSync(file);
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (!bytes.subarray(0, 8).equals(sig)) return null;
    let offset = 8;
    let charaJson = null;
    let ccv3Json = null;
    while (offset + 12 <= bytes.length) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.subarray(offset + 4, offset + 8).toString('ascii');
        if (offset + 12 + length > bytes.length) break;
        const chunk = bytes.subarray(offset + 8, offset + 8 + length);
        if (type === 'tEXt' || type === 'iTXt') {
            let keywordEnd = 0;
            while (keywordEnd < chunk.length && chunk[keywordEnd] !== 0) keywordEnd++;
            const keyword = chunk.subarray(0, keywordEnd).toString('utf8');
            if (keyword === 'chara' || keyword === 'ccv3') {
                let payload;
                if (type === 'tEXt') payload = chunk.subarray(keywordEnd + 1);
                else {
                    let i = keywordEnd + 1;
                    const flag = chunk[i];
                    const method = chunk[i + 1];
                    i += 2;
                    while (i < chunk.length && chunk[i] !== 0) i++;
                    i++;
                    while (i < chunk.length && chunk[i] !== 0) i++;
                    i++;
                    payload = chunk.subarray(i);
                    if (flag === 1 && method === 0) payload = zlib.inflateSync(payload);
                }
                const parsed = JSON.parse(Buffer.from(payload.toString('utf8'), 'base64').toString('utf8'));
                if (keyword === 'ccv3') ccv3Json = parsed;
                else charaJson = parsed;
            }
        }
        offset += 12 + length;
        if (type === 'IEND') break;
    }
    return ccv3Json || charaJson;
}

const JSON5 = loadVendor('json5.min.js');
const jsyaml = loadVendor('js-yaml.min.js');
const context = {
    console: { log() {}, warn() {}, error() {} },
    atob, btoa, TextDecoder, TextEncoder, Uint8Array, URL, JSON, Number, String, Math, Object, Array, RegExp, Set, Map, Date, structuredClone,
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value),
    cloneJsonData: value => JSON.parse(JSON.stringify(value)),
    cloneStringArray: value => Array.isArray(value) ? value.map(String) : [],
    hashFrontendText: text => String(text).split('').reduce((sum, char) => (sum + char.charCodeAt(0)) >>> 0, 0).toString(16),
    replacePlaceholders: (text, charName, userName) => String(text || '').replace(/\{\{char\}\}/gi, charName || '').replace(/\{\{user\}\}/gi, userName || ''),
    getConversationCharacters: conv => conv && conv.character ? [conv.character] : [],
    isGroupChat: () => false,
    persistState() {},
    t: key => key,
    state: { settings: { userName: 'User' }, worldBooks: {} },
    MVU_STATE_VERSION: 1,
    FRONTEND_L2_MAX_CARD_SCRIPTS: 32,
    FRONTEND_L2_MAX_MODULE_BYTES: 3 * 1024 * 1024,
    FRONTEND_L2_MAX_CARD_SCRIPT_BYTES: 8 * 1024 * 1024,
    FRONTEND_L2_MAX_TOTAL_BYTES: 8 * 1024 * 1024,
    CHARACTER_CARD_V3_SPEC: 'chara_card_v3',
    window: { JSON5, jsyaml }
};
vm.createContext(context);
vm.runInContext('var REGEX_SOURCE_PLACEMENTS = { MD_DISPLAY: 0, USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 };', context);
vm.runInContext('var frontendRegexRemoteHtmlCache = Object.create(null);', context);

[
    'tavernHelperScriptHasRemoteImport',
    'isHostProtocolTavernHelperScript',
    'isHostDocumentMounterTavernHelperScript',
    'isMessageDomInjectorTavernHelperScript',
    'tavernHelperScriptDedupeKey',
    'getCharacterTavernHelperScriptRecords',
    'extractRegexRemoteHtmlLoadUrl',
    'collectCharacterRegexRemoteHtmlUrls',
    'rewriteRegexRemoteHtmlReplacement',
    'rememberRegexRemoteHtml',
    'getCharacterRegexScripts',
    'characterHasRegexScripts',
    'getRegexScriptFindSource',
    'getRegexScriptReplacement',
    'buildRegexScriptPattern',
    'frontendScriptByteLength',
    'formatFrontendMib',
    'selectFrontendPinnedCardScripts',
    'getFrontendPinnedCardScripts',
    'resolveCharacterCardPayload',
    'importCharacterCard',
    'normalizeCharacterDepthPrompt',
    'mapSillyTavernNoteRole',
    'canonicalizeCommunityCardNewlines',
    'canonicalizeStatusPlaceholders',
    'unwrapCommunityCardMarkup',
    'normalizeRegexSourcePlacement',
    'getRegexScriptPlacements',
    'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase',
    'regexScriptNumericBound',
    'regexScriptMatchesDepth',
    'expandRegexReplacement',
    'getEnabledRegexScripts',
    'applyRegexScripts',
    'isFrontendHtmlDocument',
    'looksLikeHtmlFragment',
    'isAssistantHtmlFenceLanguage',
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
    'unwrapMvuInitVarPayload',
    'collectMvuExtensionInitVarTexts',
    'parseMvuZodDefaultLiteral',
    'extractMvuZodObjectDefaults',
    'extractMvuDefaultsFromZodSchema',
    'collectMvuZodDefaultObjects',
    'mergeParsedMvuInit',
    'buildMvuInitialData',
    'conversationHasMvuMarkers',
    'parseMvuPath',
    'getMvuPathValue',
    'setMvuPathValue',
    'collectCharacterCardDiagnosticStrings',
    'findUnknownCardMacros',
    'unwrapDeclarativeTemplateIife',
    'rewriteDeclarativeLodashGet',
    'canonicalizeDeclarativeTemplateSource',
    'parseDeclarativeScriptLocals',
    'resolveDeclarativeTemplateLocals',
    'parseDeclarativeTemplateSubset',
    'parseMvuLiteral',
    'lookupMvuTemplateValue',
    'evaluateDeclarativeTemplateCondition',
    'renderDeclarativeTemplateSubset',
    'extractFirstJsonArrayText',
    'parseMvuJsonPatchOperationsWithDiagnostics',
    'parseMvuJsonPatchOperations',
    'collectMvuUpdateBlocks',
    'analyzeCharacterCardCompatibility',
    'collectCharacterMessageTagWidgets',
    'collectMessageTagWidgetsFromScripts',
    'decodeBase64Utf8'
].forEach(name => vm.runInContext(extractFunction(name), context));

assert.match(source, /opentavern-l2-pinned-thirdparty@2/);
assert.match(source, /FRONTEND_L2_MAX_MODULE_BYTES = 3 \* 1024 \* 1024/);
assert.match(source, /FRONTEND_L2_MAX_CARD_SCRIPT_BYTES = 8 \* 1024 \* 1024/);

const pngs = walkPngs(sqk);
if (!pngs.length) {
    console.log('community-sqk-compat: skipped (sqk has no PNG cards)');
    process.exit(0);
}
assert.ok(pngs.length >= 31, 'sqk should include the community PNG cards');

const byName = Object.create(null);
let imported = 0;
let skippedImages = 0;
for (const file of pngs) {
    const json = extractPngCard(file);
    if (!json) {
        skippedImages++;
        continue;
    }
    const character = context.importCharacterCard(json);
    character.regexScriptsEnabled = true;
    character.regexScriptsPromptEnabled = true;
    imported += 1;
    byName[character.name] = { character, json, file };

    const scripts = context.getCharacterRegexScripts(character);
    scripts.forEach(script => {
        const find = context.getRegexScriptFindSource(script);
        if (!find || String(find).length > 10000) return;
        assert.ok(context.buildRegexScriptPattern(find, script.flags), character.name + ' regex must compile');
    });

    const pin = context.selectFrontendPinnedCardScripts(character);
    pin.selected.forEach(script => {
        assert.equal(context.isHostProtocolTavernHelperScript({ content: script.source }), false);
        assert.equal(/HTML_B64/.test(script.source) && /CHARACTER_MESSAGE_RENDERED/.test(script.source), false);
    });
    const diagnostics = context.analyzeCharacterCardCompatibility(json);
    assert.ok(Array.isArray(diagnostics.details), character.name + ' diagnostics');
}

assert.equal(imported, 30, '30 valid character PNGs');
assert.equal(skippedImages, 1, 'ComfyUI image is not a card');

const counterfeit = byName.Counterfeit;
assert.ok(counterfeit);
assert.equal(context.selectFrontendPinnedCardScripts(counterfeit.character).skipped.length, 0, 'Counterfeit must pin all non-host scripts under 8 MiB total');

const yinqi = byName['银麒赎世'];
assert.ok(yinqi);
const yinqiPin = context.selectFrontendPinnedCardScripts(yinqi.character);
assert.ok(yinqiPin.selected.some(script => /手机UI/.test(script.name)), '银麒 phone UI must pin under 3 MiB');
assert.ok(yinqiPin.selected.some(script => /银麒系统面板/.test(script.name)), '银麒 panel must pin under 3 MiB');
assert.equal(yinqiPin.skipped.length, 0);

const tg = byName['【TG】天书江湖录'];
assert.ok(tg);
assert.ok(context.selectFrontendPinnedCardScripts(tg.character).selected.some(script => script.name === '资源'));

const shibian = byName['尸变纪元 v0.5'];
assert.ok(shibian);
const shibianConv = {
    id: 'shibian',
    character: shibian.character,
    messages: [{ role: 'assistant', id: 'g0', content: shibian.character.first_mes || '', swipe_id: 0 }],
    worldBookIds: []
};
const shibianInit = context.buildMvuInitialData(shibianConv);
assert.ok(Object.keys(shibianInit.stat_data).length > 0, '尸变 should seed InitVar from first alternate greeting');

const cangxuan = byName['苍玄界'];
assert.ok(cangxuan);
const cangxuanConv = {
    id: 'cangxuan',
    character: cangxuan.character,
    messages: [{ role: 'assistant', id: 'g0', content: cangxuan.character.first_mes || '', swipe_id: 0 }],
    worldBookIds: []
};
const cangxuanInit = context.buildMvuInitialData(cangxuanConv);
assert.ok(Object.keys(cangxuanInit.stat_data).length > 0, '苍玄界 should seed InitVar from first alternate greeting');
assert.ok(cangxuanConv.mvuInitVarGreetingIndex >= 1);

const magica = byName['魔法少女是不会败北恶堕的吧！'];
assert.ok(magica);
const magicaInit = context.buildMvuInitialData({
    id: 'magica',
    character: magica.character,
    messages: [{ role: 'assistant', id: 'g0', content: magica.character.first_mes || '' }],
    worldBookIds: []
});
assert.ok(Object.keys(magicaInit.stat_data).length > 0, '魔法少女 Zod .prefault must seed variables');

const mahjong = byName['天才麻将少女'];
assert.ok(mahjong);
assert.ok(context.collectCharacterMessageTagWidgets(mahjong.character).some(widget => widget.tag === 'mahjong'));

const xiancheng = byName['县城'];
assert.ok(xiancheng);
const xianchengDiag = context.analyzeCharacterCardCompatibility(xiancheng.json);
assert.ok(xianchengDiag.details.some(row => row.code === 'xiaobaix-tasks'));

const mingding = byName['命定之诗与黄昏之歌v4.3'];
assert.ok(mingding);
assert.equal(context.collectCharacterRegexRemoteHtmlUrls(mingding.character).length, 3);

const chuangshi = byName['创世回廊5.2'];
assert.ok(chuangshi);
assert.equal(context.collectCharacterRegexRemoteHtmlUrls(chuangshi.character).length, 1);

const sgw = byName['【Sgw】又看一集'];
assert.ok(sgw);
const book = sgw.character.character_book || (sgw.character.rawCard && sgw.character.rawCard.data && sgw.character.rawCard.data.character_book);
const entries = book && book.entries
    ? (Array.isArray(book.entries) ? book.entries : Object.keys(book.entries).map(key => book.entries[key]))
    : [];
const tomori = entries[4];
assert.ok(tomori && /高松灯/.test(JSON.stringify(tomori.comment || tomori.keys || '')), 'Sgw entries[4] is 高松灯');
const parsedSgw = context.parseDeclarativeTemplateSubset(tomori.content);
assert.equal(parsedSgw.supported, true, JSON.stringify(parsedSgw.diagnostics));
const renderedSgw = context.renderDeclarativeTemplateSubset(tomori.content, {
    stat_data: { 高松灯: { 好感度: 100 } },
    display_data: {},
    schema: {},
    initialized_lorebooks: {}
});
assert.equal(renderedSgw.supported, true, JSON.stringify(renderedSgw.diagnostics));
assert.match(renderedSgw.output, /陌生/);
assert.doesNotMatch(renderedSgw.output, /Number\(getvar/);

console.log('community-sqk-compat: imported', imported, 'cards; skipped images', skippedImages);
console.log('community-sqk-compat: all assertions passed');

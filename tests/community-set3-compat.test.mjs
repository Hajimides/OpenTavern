import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const set3 = path.join(root, 'sqk/set3');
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
    assert.deepEqual(bytes.subarray(0, 8), sig);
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

const pngs = walkPngs(set3);
if (!pngs.length) {
    console.log('community-set3-compat: skipped (sqk/set3 has no PNG cards)');
    process.exit(0);
}

const JSON5 = loadVendor('json5.min.js');
const jsyaml = loadVendor('js-yaml.min.js');

const context = {
    console: { log() {}, warn() {}, error() {} },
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
    'extractFirstJsonArrayText',
    'parseMvuJsonPatchOperationsWithDiagnostics',
    'parseMvuJsonPatchOperations',
    'collectMvuUpdateBlocks',
    'analyzeCharacterCardCompatibility'
].forEach(name => vm.runInContext(extractFunction(name), context));

let imported = 0;
const names = [];
for (const file of pngs) {
    const json = extractPngCard(file);
    assert.ok(json, 'PNG must contain chara/ccv3: ' + path.relative(set3, file));
    const character = context.importCharacterCard(json);
    character.regexScriptsEnabled = true;
    character.regexScriptsPromptEnabled = true;
    names.push(character.name);
    imported += 1;

    const scripts = context.getCharacterRegexScripts(character);
    scripts.forEach(script => {
        const find = context.getRegexScriptFindSource(script);
        if (!find) return;
        if (String(find).length > 10000) return;
        assert.ok(context.buildRegexScriptPattern(find, script.flags), character.name + ' regex must compile: ' + (script.scriptName || ''));
    });

    assert.doesNotThrow(() => context.getFrontendPinnedCardScripts(character), character.name + ' L2 pin must not throw');
    const pinned = context.getFrontendPinnedCardScripts(character);
    pinned.forEach(script => {
        assert.equal(context.isHostProtocolTavernHelperScript({ content: script.source }), false, character.name + ' must not pin host-protocol script ' + script.name);
        assert.equal(/HTML_B64/.test(script.source) && /CHARACTER_MESSAGE_RENDERED/.test(script.source), false, character.name + ' must not pin message-tag widget script ' + script.name);
    });

    const diagnostics = context.analyzeCharacterCardCompatibility(json);
    assert.ok(Array.isArray(diagnostics.details), character.name + ' diagnostics');

    const conv = {
        id: 'set3-' + imported,
        character,
        messages: [{ role: 'assistant', id: 'g0', content: character.first_mes || '', swipe_id: 0 }],
        worldBookIds: []
    };
    const initEntries = context.collectMvuInitVarEntries(conv).filter(row => String(row.entry.content || '').trim());
    if (initEntries.length) {
        const initial = context.buildMvuInitialData(conv);
        assert.ok(Object.keys(initial.stat_data).length > 0, character.name + ' InitVar must parse to an object');
    }
}

assert.equal(imported, pngs.length);
assert.ok(imported >= 17, 'set3 should include the 17 community PNG cards');

assert.equal(context.isHostProtocolTavernHelperScript({
    content: "import 'https://cdn.jsdelivr.net/gh/NLKASHEI/MVU-offline@v1.0.1/mvu_bundle_full.js'"
}), true);
assert.ok(context.extractRegexRemoteHtmlLoadUrl("$('body').load('https://cdn.jsdelivr.net/gh/example/ui.html')"));

const sampleByName = Object.create(null);
for (const file of pngs) {
    const json = extractPngCard(file);
    const character = context.importCharacterCard(json);
    character.regexScriptsEnabled = true;
    sampleByName[character.name] = character;
}

function display(character, text) {
    return context.applyRegexScripts(text, character, {
        processingPhase: 'display',
        sourcePlacement: 'AI_OUTPUT',
        depth: 0
    });
}

if (sampleByName['余烬重明']) {
    const shown = display(sampleByName['余烬重明'], '<StatusPlaceHolderImpl/>');
    const segs = context.splitAssistantMessageSegments(shown);
    assert.ok(segs.some(seg => seg.type === 'widget' && /<!doctype html/i.test(seg.value)), '余烬重明 status bar should become an HTML widget');
}
if (sampleByName['我当网红？真的假的！']) {
    const shown = display(sampleByName['我当网红？真的假的！'], '<StatusPlaceHolderImpl/>');
    assert.match(shown, /<!doctype html/i);
}
if (sampleByName['【 叮 】：您的系统已上线!V1.9.2']) {
    const shown = display(sampleByName['【 叮 】：您的系统已上线!V1.9.2'], 'LOADING...');
    const segs = context.splitAssistantMessageSegments(shown);
    assert.ok(segs.some(seg => seg.type === 'widget'), '叮 opening should become a frontend widget');
}

console.log('community-set3-compat: imported', imported, 'cards; names=', names.join(' | '));
console.log('community-set3-compat: all assertions passed');

import fs from 'node:fs';
import assert from 'node:assert/strict';
const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const tail = html.slice(start + 10), end = /\n(?:async )?function /.exec(tail); assert.ok(end, name);
    return html.slice(start, start + 10 + end.index);
}
export function displayMacroFunctions({ legacy = false, regex = false } = {}) {
    const names = ['isPlainObject', 'cloneJsonData', 'sillyTavernMacroOpenToken', 'sillyTavernMacroCloseToken',
        'hashSillyTavernPickSeed', 'createExplicitDisplayMacroEnv', 'createExplicitDisplayPlaceholderReplacer',
        'replaceTextWithDisplayBudget', 'replaceExplicitDisplaySimpleMacros', 'findSillyTavernMacroClose', 'parseSillyTavernMacroBody',
        'splitSillyTavernMacroArgs', 'splitSillyTavernRandomOptions', 'coerceSillyTavernVarNumber', 'serializeSillyTavernVar',
        'lookupSillyTavernGetvar', 'resolveSillyTavernMacro', 'evaluateSillyTavernMacros', 'replacePlaceholders',
        'createEmptyMvuData', 'normalizeMvuData', 'parseMvuPath', 'getMvuPathValue', 'parseMvuLiteral',
        'unwrapDeclarativeTemplateIife', 'rewriteDeclarativeLodashGet', 'canonicalizeDeclarativeTemplateSource',
        'parseDeclarativeScriptLocals', 'resolveDeclarativeTemplateLocals', 'parseDeclarativeTemplateSubset',
        'lookupMvuTemplateValue', 'evaluateDeclarativeTemplateCondition', 'renderDeclarativeTemplateSubset', 'replaceMvuPromptMacrosInData'];
    if (legacy) names.push('createSillyTavernMacroEnv', 'getMessagePlainText', 'resolveSillyTavernCharacterPromptText',
        'resolveSillyTavernCharacterFieldOwner', 'getEffectiveSystemPrompt', 'getEffectivePostHistoryInstructions', 'getCharacterCardText',
        'getEffectiveAuthorsNote', 'getChatAuthorsNote', 'ensureAuthorsNoteSettings', 'normalizeAuthorsNote', 'defaultAuthorsNote',
        'mapSillyTavernNotePosition', 'mapSillyTavernNoteRole', 'getCharacterDepthPrompt', 'normalizeCharacterDepthPrompt',
        'getCurrentSpeakerCharacter', 'getActiveGroupSpeaker', 'findAvailableGroupSpeaker', 'getGroupMembers', 'isGroupChat',
        'ensureMvuConversation', 'getMvuDataForMessage', 'replaceMvuPromptMacros');
    if (regex) names.push('normalizeRegexSourcePlacement', 'getRegexScriptPlacements', 'regexScriptHasPlacement',
        'regexScriptMatchesProcessingPhase', 'getRegexScriptFindSource', 'getRegexScriptReplacement', 'buildRegexScriptPattern',
        'regexScriptNumericBound', 'regexScriptMatchesDepth', 'expandRegexReplacement', 'removeDisplayTextOccurrences', 'canonicalizeCommunityCardNewlines',
        'canonicalizeStatusPlaceholders', 'unwrapCommunityCardMarkup', 'stripMvuControlBlocks', 'applyRegexScripts', 'formatMessage', 'prepareRecordMessageRegexContext');
    return 'var ST_MACRO_MAX_TEXT = 500000, ST_MACRO_MAX_DEPTH = 8, ST_MACRO_MAX_STEPS = 20000, MVU_STATE_VERSION = 1;\n' +
        (regex ? 'var REGEX_SOURCE_PLACEMENTS = { MD_DISPLAY: 0, USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 };\n' : '') + names.map(extract).join('\n');
}

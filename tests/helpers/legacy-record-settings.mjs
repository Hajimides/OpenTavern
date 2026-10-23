import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
const functions = ['isPlainObject', 'regexScriptHasId', 'regexScriptContentKey', 'mergeGlobalRegexScripts',
    'isSafeStorageId', 'isUnsafePersistenceKey', 'assignOwnSafe', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds',
    'restoreGlobalRegexSettings', 'applyFullBackupRestore', 'newImportChanges'];
function runtime(extra) {
    const context = { ...extra, _settingsReplacedStamp: 0, API_KEY_SETTING_FIELDS: ['apiKey', 'summarizeApiKey', 'ttsApiKey', 'saveApiKey', 'saveTtsApiKey'] };
    vm.createContext(context); vm.runInContext(functions.map(extract).join('\n'), context); return context;
}
export function legacyMergeRecordSettings(local, incoming, { apiKeys = false, globalRegex = false, worldBookIds = [] } = {}) {
    const context = runtime({ state: { settings: structuredClone(local), worldBooks: Object.fromEntries(worldBookIds.map(id => [id, {}])),
        conversations: {}, conversationOrder: [], characters: {}, worldBookOrder: [], activeConvId: null },
        plan: { settings: structuredClone(incoming), conversations: [], characters: [], worldBooks: [], worldBookOrder: [], existingConversations: 0, existingCharacters: 0, existingWorldBooks: 0 },
        choices: { settings: true, apiKeys, globalRegex } });
    vm.runInContext('applyFullBackupRestore(plan, choices, newImportChanges());', context);
    return JSON.parse(JSON.stringify(context.state.settings));
}
export function legacyMergeRecordRegex(local, incoming) {
    const context = runtime({ local: structuredClone(local), incoming: structuredClone(incoming) });
    vm.runInContext('var result = mergeGlobalRegexScripts(local, incoming);', context);
    return JSON.parse(JSON.stringify(context.result));
}

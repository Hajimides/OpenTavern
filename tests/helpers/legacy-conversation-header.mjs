import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
const start = html.indexOf('function* normalizeConversationSteps(');
const end = html.indexOf('    if (!Array.isArray(conv.favoriteMessageIds))', start);
assert.ok(start >= 0 && end > start);
// Actual page header body and helper functions; stop at the history boundary.
const header = html.slice(start, end).replace('function* normalizeConversationSteps', 'function normalizeHeader') + '\nreturn conv;\n}';
const functions = ['cloneJsonData', 'restorePendingResponseRegeneration', 'getCharacterRegistryKey', 'isGroupChat',
    'getGroupMembers', 'findAvailableGroupSpeaker', 'getActiveGroupSpeaker', 'normalizeWorldInfoActivationOverride'];
export function normalizeLegacyConversationHeader(value, { sanitize = false } = {}) {
    let sequence = 0;
    const runtime = { makeId: () => 'new-' + ++sequence, CONVERSATION_SCHEMA_VERSION: 2,
        Date: class extends Date { static now() { return 123456; } }, structuredClone, input: structuredClone(value) };
    vm.createContext(runtime);
    const cleanup = sanitize ? ['isUnsafePersistenceKey', 'isDerivedPersistenceKey', 'backupJsonReplacer'].map(extract).join('\n') + '\ninput = JSON.parse(JSON.stringify(input), backupJsonReplacer);' : '';
    vm.runInContext(functions.map(extract).join('\n') + '\n' + cleanup + '\n' + header + '\nnormalizeHeader(input, { recoverPendingRegeneration: true });', runtime);
    return { result: JSON.parse(JSON.stringify(runtime.input)), sequence };
}

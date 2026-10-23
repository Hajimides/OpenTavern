import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = html.indexOf('\nfunction ', start + 1);
    return html.slice(start, end);
}
const functions = ['cloneJsonData', 'normalizeUserVersionRecord', 'ensureUserVersions', 'createResponseMessageSnapshot',
    'createLinkedResponseMessageSnapshot', 'getLinkedSecondStageMessages', 'getTurnUserMessage', 'getResponseUserVersionLink',
    'createResponseVersionRecord', 'normalizeResponseVersionRecord', 'ensureResponseVersions', 'restorePendingResponseRegeneration',
    'ensureMessageIdentity', 'ensureConversationFavorites', 'pruneConversationFavorites'];
export function legacyMessageHistorySource(extra = []) {
    return [...new Set([...functions, ...extra])].map(extract).join('\n');
}
export function normalizeLegacyMessageHistory(value, initialSequence = 0) {
    let sequence = initialSequence;
    const runtime = { makeId: () => 'new-' + ++sequence, Date: class extends Date { static now() { return 123456; } }, structuredClone };
    vm.createContext(runtime); vm.runInContext(legacyMessageHistorySource(), runtime);
    runtime.input = structuredClone(value);
    vm.runInContext(`
        var conv = input;
        if (!Array.isArray(conv.messages)) conv.messages = [];
        restorePendingResponseRegeneration(conv);
        if (!Array.isArray(conv.favoriteMessageIds)) conv.favoriteMessageIds = [];
        conv.messages.forEach(function(msg) {
            if (msg) ensureMessageIdentity(msg);
            if (msg && msg.role === 'assistant' && Array.isArray(msg.swipes)) {
                msg.swipes = msg.swipes.filter(function(item) { return typeof item === 'string'; });
                if (msg.swipes.length) {
                    var swipeId = Number(msg.swipe_id);
                    if (!Number.isInteger(swipeId) || swipeId < 0 || swipeId >= msg.swipes.length) swipeId = 0;
                    msg.swipe_id = swipeId; msg.content = msg.swipes[swipeId];
                } else { delete msg.swipes; delete msg.swipe_id; }
            }
            if (msg && msg.role === 'assistant') ensureResponseVersions(conv, msg);
            if (msg && msg.role === 'user') ensureUserVersions(conv, msg);
        });
        pruneConversationFavorites(conv);
    `, runtime);
    return { result: JSON.parse(JSON.stringify(runtime.input)), sequence };
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
function extract(name) {
    const start = source.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name + ' exists');
    const end = source.indexOf('\nfunction ', start + 1);
    assert.ok(end > start, name + ' boundary exists');
    return source.slice(start, end);
}
const context = {
    JSON, Math, Date, WI_POS: { AFTER_CHAR: 1, OUTLET: 7 },
    state: { worldBooks: {}, settings: {} },
    normalizeWIEntry: raw => JSON.parse(JSON.stringify(raw)),
    buildScanText: (conv, depth) => (conv.messages || []).slice(-depth).map(m => m.content || '').join('\n'),
    entryMatchesKeys: (e, text) => (e.key || []).some(k => text.includes(k)),
    entryMatchesSecondary: (e, text) => !(e.keysecondary || []).length || e.keysecondary.some(k => text.includes(k)),
    passesProbability: e => !e.useProbability || e.probability !== 0,
    estimateTokens: text => String(text || '').length,
    getActiveConv: () => context.activeConv
};
vm.createContext(context);
for (const name of [
    'applyWorldInfoBudget', 'normalizeWorldInfoActivationOverride',
    'getWorldInfoActivationOverride', 'applyWorldInfoActivationOverride',
    'getConversationMessageCount', 'processTimedEffects', 'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'passesCharacterFilter', 'passesConversationCharacterFilter', 'isGroupChat', 'getGroupMembers', 'getConversationCharacters', 'getActivatedWorldInfo', 'appendWorldInfoActivationEntries', 'computeWorldInfoActivation'
]) vm.runInContext(extract(name), context);
const plain = value => JSON.parse(JSON.stringify(value));
const entry = (uid, key, content, extra = {}) => ({ uid, key: [key], content, order: 100, ...extra });
const book = (id, e) => ({ id, entries: { '0': e } });
const conv = {
    id: 'chat', worldBookIds: ['a', 'b'], character: { name: 'A', tags: [] },
    messages: [{ role: 'user', content: 'red blue' }]
};
context.activeConv = conv;
context.state.worldBooks = {
    a: book('a', entry(0, 'red', 'Red lore', { sticky: 1, cooldown: 1, scanDepth: 1 })),
    b: book('b', entry(0, 'blue', 'Blue lore', { scanDepth: 1 }))
};
let result = context.getActivatedWorldInfo(conv);
assert.deepEqual(plain(result.entries.map(e => e.content)), ['Red lore', 'Blue lore']);
assert.equal(new Set(result.entries.map(e => e._wiIdentity)).size, 2);
assert.deepEqual(plain(Object.keys(conv._wiTimedEffects)).length, 1);
assert.equal(context.state.worldBooks.a.entries['0']._wiIdentity, undefined, 'source and export fields stay unchanged');

conv.messages.push({ role: 'user', content: 'nothing' });
result = context.getActivatedWorldInfo(conv, { preview: true });
assert.deepEqual(plain(result.entries.map(e => e.content)), ['Red lore'], 'sticky survives a missing keyword');
assert.equal(plain(Object.values(conv._wiTimedEffects))[0].lastActivatedTurn, 1, 'preview does not advance timers');
context.getActivatedWorldInfo(conv);
assert.equal(plain(Object.values(conv._wiTimedEffects))[0].lastActivatedTurn, 1, 'sticky does not rearm itself');
conv.messages.push({ role: 'assistant', content: 'continuation' });
context.getActivatedWorldInfo(conv);
assert.equal(plain(Object.values(conv._wiTimedEffects))[0].lastActivatedTurn, 1, 'continuation and regeneration stay in the same user turn');
conv.messages.push({ role: 'user', content: 'red' });
result = context.getActivatedWorldInfo(conv);
assert.equal(result.entries.some(e => e.content === 'Red lore'), false, 'cooldown suppresses the following turn');
conv.messages.push({ role: 'user', content: 'red' });
result = context.getActivatedWorldInfo(conv);
assert.equal(result.entries.some(e => e.content === 'Red lore'), true, 'entry returns after cooldown');

context.state.worldBooks.a.entries['0'].content = 'Updated red lore';
result = context.getActivatedWorldInfo(conv);
assert.equal(result.entries.some(e => e.content === 'Updated red lore'), true, 'editing an entry invalidates the cache immediately');
conv.messages[conv.messages.length - 1].content = 'nothing';
result = context.getActivatedWorldInfo(conv);
assert.equal(result.entries.some(e => e.content === 'Updated red lore'), false, 'full message edits invalidate the cache');

const legacy = { ...conv, id: 'legacy-chat', worldInfo: { entries: { '0': entry(0, 'nothing', 'Legacy lore') } } };
legacy.messages = [{ role: 'user', content: 'nothing' }];
result = context.getActivatedWorldInfo(legacy);
assert.equal(result.entries.some(e => e.content === 'Legacy lore'), true);
assert.equal(new Set(result.entries.map(e => e._wiIdentity)).size, result.entries.length, 'legacy identity has its own namespace');
assert.ok(result.diagnostics.some(d => d.reason === 'keys_missing'));

const selectiveConv = { ...conv, id: 'selective', worldBookIds: ['selective'], messages: [{ role: 'user', content: 'red' }] };
context.state.worldBooks.selective = book('selective', entry(0, 'red', 'Selective lore', { selective: false, keysecondary: ['absent'] }));
assert.equal(context.getActivatedWorldInfo(selectiveConv).entries.length, 1, 'secondary keys are ignored when selective is false');
context.state.worldBooks.selective.entries['0'].selective = true;
assert.equal(context.getActivatedWorldInfo(selectiveConv).entries.length, 0, 'secondary keys apply when selective is true');

context.state.settings.worldInfoBudgetEnabled = true;
context.state.settings.worldInfoBudget = 5;
result = context.getActivatedWorldInfo(legacy);
assert.ok(result.diagnostics.some(d => d.reason === 'budget_trimmed'), 'budget reason is recorded');

const groupConv = { id: 'group', worldBookIds: ['group'], character: { name: 'A', tags: [] }, messages: [{ role: 'user', content: 'red blue' }] };
context.state.settings.worldInfoBudgetEnabled = false;
context.state.worldBooks.group = { id: 'group', entries: {
    '1': { ...entry(1, 'red', 'Wrong group member', { group: 'same', useGroupScoring: true, order: 100 }), key: ['red', 'absent'] },
    '2': { ...entry(2, 'red', 'Right group member', { group: 'same', useGroupScoring: true, order: 90 }), key: ['red', 'blue'] },
    '3': entry(3, 'red', 'Never selected', { useProbability: true, probability: 0 })
} };
result = context.getActivatedWorldInfo(groupConv);
assert.deepEqual(plain(result.entries.map(e => e.content)), ['Right group member']);
assert.ok(result.diagnostics.some(d => d.uid === 1 && d.reason === 'group_excluded'));
assert.ok(result.diagnostics.some(d => d.uid === 3 && d.reason === 'probability'));

const budgetConv = { id: 'budget', worldBookIds: ['budget'], character: { name: 'A', tags: [] }, messages: [{ role: 'user', content: 'red' }] };
context.state.worldBooks.budget = book('budget', entry(0, 'red', 'Long content', { sticky: 2 }));
context.state.settings.worldInfoBudgetEnabled = true;
context.state.settings.worldInfoBudget = 1;
result = context.getActivatedWorldInfo(budgetConv);
assert.equal(result.entries.length, 0);
assert.deepEqual(plain(budgetConv._wiTimedEffects), {}, 'a budget-trimmed entry must not start a timer');

context.state.settings.worldInfoBudgetEnabled = false;
const delayConv = { id: 'delay', worldBookIds: ['delay'], character: { name: 'A', tags: [] }, messages: [{ role: 'user', content: 'red' }] };
context.state.worldBooks.delay = book('delay', entry(0, 'red', 'Delayed lore', { delay: 2, scanDepth: 1 }));
delayConv.worldBookIds = [];
context.state.settings.globalWorldBookIds = ['delay'];
result = context.getActivatedWorldInfo(delayConv);
assert.equal(result.entries.length, 0);
assert.equal(result.diagnostics[0].reason, 'delay');
const beforeDelayPreview = JSON.stringify(delayConv._wiTimedEffects);
delayConv.messages.push({ role: 'user', content: 'red' });
result = context.getActivatedWorldInfo(delayConv, { preview: true });
assert.equal(result.entries.length, 1);
assert.equal(JSON.stringify(delayConv._wiTimedEffects), beforeDelayPreview);
result = context.getActivatedWorldInfo(delayConv);
assert.equal(result.entries.length, 1);
// Global books are shared by reference but retain per-conversation timer/cache state.
context.state.worldBooks.global = book('global', entry(0, 'red', 'Global lore', { scanDepth: 1 }));
context.state.settings.globalWorldBookIds = ['global'];
for (const extra of [{}, { character: { name: 'Other' } }, { character: null, group: { members: [{ character: { name: 'A' } }, { character: { name: 'B' } }] } }]) {
    const chat = { id: 'global-chat', worldBookIds: [], messages: [{ role: 'user', content: 'red' }], ...extra };
    assert.deepEqual(plain(context.getActivatedWorldInfo(chat).entries.map(e => e.content)), ['Global lore']);
    assert.deepEqual(chat.worldBookIds, [], 'global selection is not copied into chats');
}
const sharedChat = { id: 'shared-chat', worldBookIds: ['global', 'a'], messages: [{ role: 'user', content: 'red' }] };
result = context.getActivatedWorldInfo(sharedChat);
assert.equal(result.entries.filter(e => e.content === 'Global lore').length, 1, 'dual binding scans a book once');
assert.equal(new Set(result.entries.map(e => e._wiIdentity)).size, 2, 'the same UID in another book stays independent');
context.state.settings.globalWorldBookIds = [];
assert.ok(context.getActivatedWorldInfo(sharedChat).entries.some(e => e.content === 'Global lore'), 'local binding survives global removal');
sharedChat.worldBookIds = [];
assert.equal(context.getActivatedWorldInfo(sharedChat).entries.length, 0);
context.state.settings.globalWorldBookIds = ['global'];
assert.equal(context.getActivatedWorldInfo(sharedChat).entries.length, 1, 'enabling global binding misses the old cache');
context.state.worldBooks.global.entries['0'].content = 'Edited global lore';
assert.equal(context.getActivatedWorldInfo(sharedChat).entries[0].content, 'Edited global lore');
sharedChat.messages = [{ role: 'user', content: 'unmatched' }];
assert.equal(context.getActivatedWorldInfo(sharedChat).entries.length, 0, 'global binding does not force keyword matches');
sharedChat.messages = [{ role: 'user', content: 'red' }];
sharedChat.worldInfoActivationOverride = 'off';
assert.equal(context.getActivatedWorldInfo(sharedChat).entries.length, 0);
delete sharedChat.worldInfoActivationOverride;
context.state.worldBooks.global.entries['0'].disable = true;
assert.equal(context.getActivatedWorldInfo(sharedChat).entries.length, 0);
context.state.worldBooks.global.entries['0'].disable = false;
context.state.settings.worldInfoBudgetEnabled = true;
context.state.settings.worldInfoBudget = 1;
assert.equal(context.getActivatedWorldInfo(sharedChat).entries.length, 0, 'global entries share the normal budget');
console.log('world-info-w1: passed');

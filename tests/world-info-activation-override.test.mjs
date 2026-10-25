/**
 * Conversation-level world-info activation override:
 * default / force constant / force off, without mutating stored entries.
 */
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

const context = {
    console,
    Date,
    JSON,
    String,
    Array,
    Object,
    Math,
    WI_POS: { AFTER_CHAR: 1, OUTLET: 7 },
    state: { worldBooks: {}, settings: {} },
    _activeConv: null,
    normalizeWIEntry: function(raw) {
        return raw ? JSON.parse(JSON.stringify(raw)) : null;
    },
    buildScanText: function(conv) {
        return ((conv && conv.messages) || []).map(function(m) { return m.content || ''; }).join('\n');
    },
    entryMatchesKeys: function(entry, text) {
        return (entry.key || []).some(function(k) { return k && String(text).indexOf(k) !== -1; });
    },
    entryMatchesSecondary: function() { return true; },
    passesProbability: function() { return true; },
    getConversationMessageCount: function(conv) { return (conv.messages || []).filter(function(m) { return m.role === 'user'; }).length; },
    processTimedEffects: function(conv, activated) { return activated; },
    applyWorldInfoBudget: function(entries) { return { entries: entries, trimmed: false }; },
    getActiveConv: function() { return context._activeConv; }
};
vm.createContext(context);

[
    'normalizeWorldInfoActivationOverride',
    'getWorldInfoActivationOverride',
    'setWorldInfoActivationOverride',
    'applyWorldInfoActivationOverride',
    'isManosabaCollectionCharacter',
    'getPreferredWorldInfoActivationOverride',
    'applyPreferredWorldInfoActivationOverride',
    'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds', 'passesCharacterFilter', 'passesConversationCharacterFilter', 'isGroupChat', 'getGroupMembers', 'getConversationCharacters', 'getActivatedWorldInfo', 'appendWorldInfoActivationEntries', 'computeWorldInfoActivation'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

function makeBook() {
    return {
        id: 'wb1',
        entries: {
            '1': { uid: 1, key: ['dragon'], constant: false, selective: true, disable: false, content: 'Dragon lore', order: 100 },
            '2': { uid: 2, key: [], constant: true, selective: false, disable: false, content: 'Always on', order: 90 },
            '3': { uid: 3, key: ['unused'], constant: false, selective: true, disable: true, content: 'Disabled', order: 80 }
        }
    };
}

function makeConv() {
    return {
        id: 'c1',
        worldBookIds: ['wb1'],
        messages: [{ role: 'user', content: 'hello there' }],
        character: { name: 'Alice', tags: [] }
    };
}

function fromVm(value) {
    return JSON.parse(JSON.stringify(value));
}

function activatedUids(result) {
    return fromVm(result.entries || []).map(function(e) { return e.uid; }).sort();
}

assert.equal(context.normalizeWorldInfoActivationOverride(), 'default');
assert.equal(context.normalizeWorldInfoActivationOverride(''), 'default');
assert.equal(context.normalizeWorldInfoActivationOverride('bogus'), 'default');
assert.equal(context.normalizeWorldInfoActivationOverride('constant'), 'constant');
assert.equal(context.normalizeWorldInfoActivationOverride('off'), 'off');

const convFields = {};
assert.equal(context.getWorldInfoActivationOverride(convFields), 'default');
assert.equal(context.setWorldInfoActivationOverride(convFields, 'constant'), 'constant');
assert.equal(convFields.worldInfoActivationOverride, 'constant');
assert.equal(convFields._wiCache, null);
assert.equal(context.setWorldInfoActivationOverride(convFields, 'default'), 'default');
assert.equal(Object.prototype.hasOwnProperty.call(convFields, 'worldInfoActivationOverride'), false);

const working = [
    { uid: 1, disable: false, constant: false, selective: true },
    { uid: 2, disable: true, constant: false, selective: true }
];
context.applyWorldInfoActivationOverride(working, 'constant');
assert.equal(working[0].constant, true);
assert.equal(working[0].selective, false);
assert.equal(working[1].constant, false, 'disabled entries stay disabled under constant override');
const offResult = context.applyWorldInfoActivationOverride(working, 'off');
assert.equal(fromVm(offResult).length, 0);
assert.equal(working[0].constant, true, 'off returns empty without needing to mutate callers further');

context.state.worldBooks = { wb1: makeBook() };
const conv = makeConv();
context._activeConv = conv;

const def = context.getActivatedWorldInfo(conv);
assert.deepEqual(activatedUids(def), [2], 'default activates only the constant entry when keywords miss');

const delayBook = {
    id: 'wb-delay',
    entries: {
        '10': { uid: 10, key: [], constant: true, selective: false, disable: false, content: 'Always on', order: 90 },
        '11': { uid: 11, key: ['dragon'], constant: false, selective: true, disable: false, delayUntilRecursion: true, content: 'Recursed dragon', order: 80 }
    }
};
context.state.worldBooks['wb-delay'] = delayBook;
const delayConv = makeConv();
delayConv.worldBookIds = ['wb-delay'];
delayConv.messages = [{ role: 'user', content: 'hello dragon' }];
delayConv._wiCache = null;
context._activeConv = delayConv;
const delayMiss = context.getActivatedWorldInfo(delayConv);
assert.deepEqual(activatedUids(delayMiss), [10], 'delayUntilRecursion skips the first scan even when keys match chat text');

delayConv._wiCache = null;
delayBook.entries['10'].content = 'Always on dragon';
const delayHit = context.getActivatedWorldInfo(delayConv);
assert.deepEqual(activatedUids(delayHit), [10, 11], 'delayUntilRecursion activates when a prior entry content matches its keys');

context._activeConv = conv;
context.state.worldBooks = { wb1: makeBook() };

conv.worldInfoActivationOverride = 'constant';
const forced = context.getActivatedWorldInfo(conv);
assert.deepEqual(activatedUids(forced), [1, 2], 'constant override activates enabled keyword entries without a key hit');
assert.equal(context.state.worldBooks.wb1.entries['1'].constant, false, 'stored world book entries are not mutated');
assert.equal(context.state.worldBooks.wb1.entries['3'].disable, true);

context.setWorldInfoActivationOverride(conv, 'off');
const silent = context.getActivatedWorldInfo(conv);
assert.equal(activatedUids(silent).length, 0);
assert.deepEqual(fromVm(silent.byPosition), {});

const cachedConv = makeConv();
cachedConv.worldInfoActivationOverride = 'off';
const firstOff = context.getActivatedWorldInfo(cachedConv);
assert.equal(firstOff.entries.length, 0);
cachedConv.worldInfoActivationOverride = 'constant';
const afterSwitch = context.getActivatedWorldInfo(cachedConv);
assert.deepEqual(activatedUids(afterSwitch), [1, 2], 'cache key includes override so switching strategy does not reuse the empty result');

const manosabaDir = path.join(root, 'cards/Hajimides/Manosaba');
const sourceCards = JSON.parse(fs.readFileSync(path.join(manosabaDir, 'lorebook/source.json'), 'utf8')).cards;
Object.keys(sourceCards).forEach(function(cardKey) {
    const card = JSON.parse(fs.readFileSync(path.join(manosabaDir, sourceCards[cardKey].file), 'utf8'));
    assert.equal(
        card.data.extensions.opentavern.defaultWorldInfoActivationOverride,
        'off',
        cardKey + ' solo card should recommend force-off world-info override'
    );
});
const ema = JSON.parse(fs.readFileSync(path.join(manosabaDir, 'Sakuraba_Ema.json'), 'utf8'));
const setCard = JSON.parse(fs.readFileSync(path.join(manosabaDir, 'Manosaba_Set.json'), 'utf8'));
assert.equal(
    !!(setCard.data.extensions && setCard.data.extensions.opentavern && setCard.data.extensions.opentavern.defaultWorldInfoActivationOverride),
    false,
    'collection card must not force activation override'
);
const emaChar = {
    name: ema.data.name,
    extensions: ema.data.extensions,
    character_book: ema.data.character_book
};
const setChar = {
    name: setCard.data.name,
    extensions: setCard.data.extensions,
    character_book: setCard.data.character_book
};
assert.equal(context.isManosabaCollectionCharacter(emaChar), false);
assert.equal(context.isManosabaCollectionCharacter(setChar), true);
assert.equal(context.getPreferredWorldInfoActivationOverride(emaChar), 'off');
assert.equal(context.getPreferredWorldInfoActivationOverride(setChar), 'default');
const legacyEmaChar = JSON.parse(JSON.stringify(emaChar));
legacyEmaChar.extensions.opentavern.defaultWorldInfoActivationOverride = 'constant';
assert.equal(context.getPreferredWorldInfoActivationOverride(legacyEmaChar), 'off', 'legacy constant recommendation is treated as force-off for Manosaba solo cards');

const firstEmaConv = { id: 'ema-first', character: emaChar };
context.state.conversations = { 'ema-first': firstEmaConv };
context.applyPreferredWorldInfoActivationOverride(firstEmaConv);
assert.equal(firstEmaConv.worldInfoActivationOverride, 'off', 'first solo Manosaba chat uses force-off override');

const secondEmaConv = { id: 'ema-second', character: emaChar };
context.state.conversations['ema-second'] = secondEmaConv;
context.applyPreferredWorldInfoActivationOverride(secondEmaConv);
assert.equal(secondEmaConv.worldInfoActivationOverride, 'off', 'later solo chats also use force-off override');

const setConv = { id: 'set-first', character: setChar };
context.state.conversations = { 'set-first': setConv };
context.applyPreferredWorldInfoActivationOverride(setConv);
assert.equal(Object.prototype.hasOwnProperty.call(setConv, 'worldInfoActivationOverride'), false, 'collection card stays on keyword activation');

const offConv = { id: 'ema-off', character: emaChar, worldInfoActivationOverride: 'off' };
context.state.conversations = { 'ema-off': offConv };
context.applyPreferredWorldInfoActivationOverride(offConv);
assert.equal(offConv.worldInfoActivationOverride, 'off', 'does not overwrite an explicit override');

const groupConv = { id: 'group-1', group: { members: [{ character: emaChar }] }, character: null };
context.state.conversations = { 'group-1': groupConv };
context.applyPreferredWorldInfoActivationOverride(groupConv);
assert.equal(Object.prototype.hasOwnProperty.call(groupConv, 'worldInfoActivationOverride'), false, 'group chats are not auto-overridden');

console.log('world-info-activation-override: passed');

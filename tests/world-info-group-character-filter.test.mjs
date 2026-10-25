import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = source.indexOf('function ' + name + '(');
    const end = source.indexOf('\nfunction ', start + 1);
    assert.ok(start >= 0 && end > start, name);
    return source.slice(start, end);
}
const runtime = {
    state: { settings: { globalWorldBookIds: ['global'] }, worldBooks: {} },
    WI_POS: { BEFORE_CHAR: 0, AFTER_CHAR: 1, OUTLET: 7 },
    hashFrontendText: text => text,
    buildScanText: (conv, depth) => conv.messages.slice(-depth).map(message => message.content).join('\n'),
    entryMatchesKeys: (entry, text) => entry.key.some(key => text.includes(key)),
    entryMatchesSecondary: () => true,
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value),
    getActiveConv: () => runtime.conv,
};
vm.createContext(runtime);
for (const name of [
    'isGroupChat', 'getGroupMembers', 'getConversationCharacters',
    'isSafeStorageId', 'normalizeWorldBookBindingIds', 'getGlobalWorldBookIds', 'getEffectiveWorldBookIds',
    'passesCharacterFilter', 'normalizeWIEntry', 'passesProbability', 'estimateTokens',
    'getMvuEntryLabel', 'passesConversationCharacterFilter', 'collectMvuWorldBookEntries', 'collectMvuInitVarEntries', 'isMvuInitVarEntry',
    'lookupWorldInfoEntryContent', 'conversationHasMvuMarkers',
    'normalizeWorldInfoActivationOverride', 'getWorldInfoActivationOverride', 'applyWorldInfoActivationOverride',
    'applyWorldInfoBudget', 'getConversationMessageCount', 'processTimedEffects', 'getActivatedWorldInfo', 'appendWorldInfoActivationEntries', 'computeWorldInfoActivation'
]) vm.runInContext(extract(name), runtime);

const filter = (isExclude, names = [], tags = []) => ({ isExclude, names, tags });
const group = () => ({
    id: 'group-chat', character: null, worldBookIds: [],
    group: { members: [
        { order: 0, character: { name: 'Alice', tags: ['Mage'] } },
        { order: 1, character: { name: 'Bob', tags: ['Visitor'] } },
    ] },
    messages: [{ role: 'user', content: 'red' }],
});
function install(characterFilter, extra = {}) {
    const entry = { uid: 0, key: ['red'], comment: '[InitVar] Filtered',
        content: '{"stat_data":{"filtered":1}}', order: 100, scanDepth: 1, characterFilter, ...extra };
    runtime.state.worldBooks.global = { id: 'global', name: 'Global', entries: { 0: entry } };
    return entry;
}
const cases = [
    ['exclude one member', filter(true, ['Alice']), false],
    ['include one member', filter(false, ['alice']), true],
    ['exclude all members', filter(true, ['Alice', 'Bob']), false],
    ['exclude absent name', filter(true, ['Carol']), true],
    ['include absent name', filter(false, ['Carol']), false],
    ['include member tag', filter(false, [], ['MAGE']), true],
    ['exclude member tag', filter(true, [], ['mage']), false],
    ['name or tag matches', filter(false, ['Carol'], ['visitor']), true],
    ['empty exclusion list', filter(true), true],
];
for (const [label, characterFilter, expected] of cases) {
    runtime.conv = group();
    install(characterFilter);
    assert.equal(runtime.collectMvuInitVarEntries(runtime.conv).length, Number(expected), label + ': MVU InitVar');
    assert.equal(runtime.conversationHasMvuMarkers(runtime.conv), expected, label + ': MVU marker');
    assert.equal(!!runtime.lookupWorldInfoEntryContent(runtime.conv, '[InitVar] Filtered'), expected, label + ': getwi');
    const timers = JSON.stringify(runtime.conv._wiTimedEffects);
    assert.equal(runtime.getActivatedWorldInfo(runtime.conv, { preview: true }).entries.length, Number(expected), label + ': prompt preview');
    assert.equal(JSON.stringify(runtime.conv._wiTimedEffects), timers, 'preview does not write timers');
}

for (const character of [null, { name: 'Alice', tags: ['Mage'] }, { name: 'Bob', tags: [] }]) {
    runtime.conv = { id: 'single-or-blank', character, worldBookIds: [], messages: [{ role: 'user', content: 'red' }] };
    for (const isExclude of [false, true]) {
        install(filter(isExclude, ['Alice']));
        const expected = isExclude ? character?.name !== 'Alice' : character?.name === 'Alice';
        assert.equal(runtime.collectMvuInitVarEntries(runtime.conv).length, Number(expected));
        assert.equal(runtime.getActivatedWorldInfo(runtime.conv, { preview: true }).entries.length, Number(expected));
    }
}

// Local MVU sources keep their existing initialization semantics. Prompt filters
// still apply whether a source is global, local, or bound through both paths.
runtime.conv = group();
runtime.conv.worldBookIds = ['global'];
install(filter(true, ['Alice']));
assert.equal(runtime.collectMvuInitVarEntries(runtime.conv).length, 1);
assert.equal(runtime.getActivatedWorldInfo(runtime.conv, { preview: true }).entries.length, 0);

// Changing only membership/name/tags must invalidate an otherwise identical cache.
runtime.conv = group();
const entry = install(filter(false, ['Alice']));
let result = runtime.getActivatedWorldInfo(runtime.conv);
result = runtime.getActivatedWorldInfo(runtime.conv);
assert.equal(runtime.getActivatedWorldInfo(runtime.conv), result, 'unchanged calls reuse the cache');
let key = runtime.conv._wiCache.key;
runtime.conv.group.members[0].character.name = 'Carol';
assert.equal(runtime.getActivatedWorldInfo(runtime.conv).entries.length, 0, 'renaming the matching member invalidates the cache');
assert.notEqual(runtime.conv._wiCache.key, key);
entry.characterFilter = filter(false, [], ['Mage']);
assert.equal(runtime.getActivatedWorldInfo(runtime.conv).entries.length, 1);
key = runtime.conv._wiCache.key;
runtime.conv.group.members[0].character.tags.splice(0);
assert.equal(runtime.getActivatedWorldInfo(runtime.conv).entries.length, 0, 'editing member tags invalidates the cache');
assert.notEqual(runtime.conv._wiCache.key, key);
runtime.conv.group.members[1].character.tags.push('Mage');
assert.equal(runtime.getActivatedWorldInfo(runtime.conv).entries.length, 1);
runtime.conv.group.members.splice(1, 1, { character: { name: 'Dave', tags: [] } });
assert.equal(runtime.getActivatedWorldInfo(runtime.conv).entries.length, 0, 'replacing a member invalidates the cache');

// Recursion and sticky restoration cannot bypass the shared character filter.
runtime.conv = group();
install(filter(true, ['Alice']), { key: ['recursive-key'] });
runtime.state.worldBooks.global.entries[1] = { uid: 1, key: ['red'], content: 'recursive-key', order: 100 };
assert.equal(runtime.getActivatedWorldInfo(runtime.conv, { preview: true }).entries.length, 1, 'recursive candidate is excluded');
runtime.conv.group.members[0].character.name = 'Carol';
assert.equal(runtime.getActivatedWorldInfo(runtime.conv, { preview: true }).entries.length, 2, 'recursive candidate is included after member change');

runtime.conv = group();
install(filter(false, ['Alice']), { sticky: 2 });
runtime.getActivatedWorldInfo(runtime.conv);
runtime.conv.messages.push({ role: 'user', content: 'nothing' });
assert.equal(runtime.getActivatedWorldInfo(runtime.conv, { preview: true }).entries.length, 1, 'sticky still works for allowed members');
runtime.conv.group.members[0].character.name = 'Carol';
result = runtime.getActivatedWorldInfo(runtime.conv, { preview: true });
assert.equal(result.entries.length, 0, 'sticky cannot reinsert an entry excluded by the new members');
assert.equal(result.diagnostics[0].reason, 'character_filter');

console.log('world-info-group-character-filter: all assertions passed');

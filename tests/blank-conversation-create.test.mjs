import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const marker = 'function ' + name + '(';
    const index = source.indexOf(marker);
    assert.notEqual(index, -1, 'Missing ' + name);
    const start = source.slice(index - 6, index) === 'async ' ? index - 6 : index;
    const rest = source.slice(index + marker.length);
    const next = rest.search(/\r?\n(?:async )?function /);
    assert.notEqual(next, -1, 'Missing boundary after ' + name);
    return source.slice(start, index + marker.length + next);
}

const clone = value => JSON.parse(JSON.stringify(value));
const a = { name: 'A', first_mes: 'GREETING_A', description: 'DESCRIPTION_A',
    linkedWorldBookId: 'book-a', extensions: { regex_scripts: [{ findRegex: 'SECRET_A' }] } };
const b = { name: 'B', first_mes: 'GREETING_B' };
function setup(character = a) {
    let nextId = 0;
    let activeId = 'original';
    const original = { id: activeId, title: 'Original', character: clone(character), group: null,
        messages: [{ role: 'user', content: 'KEEP_ORIGINAL' }], worldInfo: { entries: { a: { content: 'WORLD_A' } } },
        worldBookIds: ['book-a'], authorsNote: { text: 'NOTE_A' }, mvu: { current: { secret: 'MVU_A' } } };
    const context = {
        state: { conversations: { original }, conversationOrder: ['original'], characters: { a: clone(a) },
            settings: { activeUserPersonaId: 'persona', summaryEnabled: false }, isGenerating: false },
        currentCharacterName: 'A', currentView: 'chat', CONVERSATION_SCHEMA_VERSION: 2,
        dom: { messagesContainer: { innerHTML: 'OLD_DOM' } },
        assignments: [], events: [], saveCalls: 0, persistCalls: 0, mentionsCleared: 0,
        makeId: () => 'new-' + (++nextId),
        t: key => ({ new_chat_title: 'New Chat', chat_with: 'With ' }[key] || key),
        saveCurrentConversation() { context.saveCalls++; },
        persistState() { context.persistCalls++; return Promise.resolve(true); },
        normalizeConversation(conv) { if (!conv.group) conv.group = null; },
        linkConversationCharacterWorldBooks(conv) {
            if (conv.character?.linkedWorldBookId) conv.worldBookIds.push(conv.character.linkedWorldBookId);
        },
        initializeMvuConversation(conv) { if (conv.character) conv.mvu = { marker: conv.character.name }; },
        createGreetingMessage: character => character.first_mes ? { role: 'assistant', content: character.first_mes } : null,
        applyPreferredWorldInfoActivationOverride() {}, pruneMissingWorldBookIds() {},
        isPlaceholderConversationTitle: title => title === 'New Chat',
        isAutoManagedConversationTitle: conv => !conv.titleCustom,
        emitTavernEvent(name, data) { context.events.push({ name, data, character: context.currentCharacterName }); },
        frontendEventNames: { CHAT_CHANGED: 'chat_changed' },
        requestRender() {}, requestFullRender() {}, renderTokenBar() {},
        isMobile: () => false, switchView: view => { context.currentView = view; },
        clearPendingGroupMention() { context.mentionsCleared++; },
        showGlassConfirm: async () => true, stopGeneration() {},
        conversationCharacterFromRegistry: clone,
        console, JSON, Date, Object, Array, Set
    };
    Object.defineProperty(context.state, 'activeConvId', {
        enumerable: true,
        get: () => activeId,
        set: id => { context.assignments.push({ id, character: context.currentCharacterName }); activeId = id; }
    });
    vm.createContext(context);
    for (const name of ['isPlainObject', 'cloneJsonData', 'getCharacterRegistryKey', 'defaultConversation',
        'getActiveConv', 'isGroupChat', 'isPlaceholderConversation', 'isDisposablePlaceholderConversation',
        'pruneDisposablePlaceholderConversations', 'getConversationContextCharacter', 'getCurrentChatCharacter',
        'newConversation', 'loadConversation', 'removeCharacter', 'setConversationCharacters',
        'copyMissingCharacterArt', 'upsertCharacterInLibrary', 'writeConversationCharacter']) {
        vm.runInContext(extract(name), context);
    }
    return context;
}

function assertBlank(context, originalBefore) {
    const conv = context.getActiveConv();
    assert.notEqual(conv.id, 'original');
    assert.equal(conv.character, null);
    assert.equal(conv.group, null);
    assert.equal(conv.worldInfo, null);
    assert.deepEqual(clone(conv.worldBookIds), []);
    assert.deepEqual(clone(conv.messages), []);
    assert.deepEqual(clone(conv.summaries), []);
    assert.equal(conv.authorsNote, null);
    assert.equal(conv.mvu, undefined);
    assert.notEqual(conv.autoPlaceholder, true);
    assert.equal(conv.userPersonaId, 'persona');
    assert.equal(context.currentCharacterName, null);
    assert.equal(context.getCurrentChatCharacter(), null);
    assert.deepEqual(clone(context.state.conversations.original), originalBefore);
    assert.equal(context.dom.messagesContainer.innerHTML, '');
    assert.equal(context.assignments.at(-1).character, null, 'context is cleared before active ID subscribers run');
    assert.equal(context.events.at(-1).data.chatId, conv.id);
    assert.equal(context.events.at(-1).character, null);
    assert.ok(context.mentionsCleared > 0);
    return conv;
}

for (const input of [null, []]) {
    const context = setup();
    const original = clone(context.state.conversations.original);
    context.newConversation(input);
    const first = assertBlank(context, original);
    context.newConversation(null);
    const second = assertBlank(context, original);
    assert.notEqual(first.id, second.id);
    context.newConversation(b);
    assert.ok(context.state.conversations[first.id], 'manual blank survives placeholder pruning');
    assert.ok(context.state.conversations[second.id]);
}

{
    const context = setup(null);
    context.state.conversations.original.group = { members: [{ character: clone(a) }, { character: clone(b) }] };
    const original = clone(context.state.conversations.original);
    context.newConversation(null);
    assertBlank(context, original);
}

for (const input of [b, [b], [a, b], undefined]) {
    const context = setup();
    context.newConversation(input);
    const conv = context.getActiveConv();
    const expected = input === undefined || (Array.isArray(input) && input.length > 1) ? a : b;
    assert.equal(context.getCurrentChatCharacter().name, expected.name);
    assert.equal(conv.messages[0].content, expected.first_mes);
    assert.deepEqual(clone(conv.worldInfo), clone(context.state.conversations.original.worldInfo));
    if (Array.isArray(input) && input.length > 1) {
        assert.equal(conv.character, null);
        assert.deepEqual(clone(conv.group.members.map(member => member.character.name)), ['A', 'B']);
    } else {
        assert.equal(conv.character.name, expected.name);
        assert.notEqual(conv.character, expected, 'card data is copied');
    }
}

for (const input of [false, 0, 'A', {}, { name: '' }, { name: 7 }, [a, null], new Array(2)]) {
    const context = setup();
    const before = clone(context.state);
    assert.throws(() => context.newConversation(input), /named character card/);
    assert.deepEqual(clone(context.state), before);
    assert.equal(context.saveCalls, 0, 'invalid input is rejected before saving or mutating the old conversation');
    assert.equal(context.currentCharacterName, 'A');
}

{
    const context = setup();
    context.newConversation(null);
    const blankId = context.state.activeConvId;
    context.newConversation(a);
    await context.loadConversation(blankId);
    assert.equal(context.currentCharacterName, null);
    assert.equal(context.getCurrentChatCharacter(), null);
    context.currentCharacterName = 'A'; // even external stale UI context cannot resolve a card for a blank
    assert.equal(context.getCurrentChatCharacter(), null);
    context.state.activeConvId = 'missing';
    assert.equal(context.getCurrentChatCharacter(), null);
    context.newConversation();
    assert.equal(context.getActiveConv().character, null);
    assert.equal(context.getActiveConv().worldInfo, null);
}

{
    const context = setup();
    await context.removeCharacter();
    assert.equal(context.currentCharacterName, null);
    assert.equal(context.getCurrentChatCharacter(), null);
    assert.equal(context.getActiveConv().messages[0].content, 'KEEP_ORIGINAL');
    context.writeConversationCharacter(context.getActiveConv(), a, b);
    assert.equal(context.currentCharacterName, 'B');
    context.setConversationCharacters(context.getActiveConv(), [a, b]);
    assert.equal(context.currentCharacterName, 'A');
    const inactive = { id: 'inactive', character: clone(a), group: null };
    context.writeConversationCharacter(inactive, a, b);
    assert.equal(context.currentCharacterName, 'A', 'editing inactive cards cannot change the active context');
    context.setConversationCharacters(inactive, [b]);
    assert.equal(context.currentCharacterName, 'A');
}

console.log('blank-conversation-create: all assertions passed');

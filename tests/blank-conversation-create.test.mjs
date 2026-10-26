import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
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
    backupAccessCoordinator: createBackupReadCoordinator(),
        state: { conversations: { original }, conversationOrder: ['original'], characters: { a: clone(a) },
            settings: { activeUserPersonaId: 'persona', summaryEnabled: false }, isGenerating: false },
        currentView: 'chat', CONVERSATION_SCHEMA_VERSION: 2,
        dom: { messagesContainer: { innerHTML: 'OLD_DOM' } },
        assignments: [], events: [], alerts: [], toasts: [], loggedErrors: [], loggedWarnings: [], saveCalls: 0, persistCalls: 0, mentionsCleared: 0,
        newChatPickerCameFromQuick: true,
        alert: message => context.alerts.push(message),
        showToast(message, options) { context.toasts.push({ message, options, activeId: context.state.activeConvId }); },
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
        emitTavernEvent(name, data) { context.events.push({ name, data, character: context.getCurrentChatCharacter()?.name || null }); },
        frontendEventNames: { CHAT_CHANGED: 'chat_changed' },
        requestRender() {}, requestFullRender() {}, renderTokenBar() {},
        isMobile: () => false, switchView: view => { context.currentView = view; },
        clearPendingGroupMention() { context.mentionsCleared++; },
        showGlassConfirm: async () => true, stopGeneration() {},
        conversationCharacterFromRegistry: clone,
        console: { ...console, error: (...args) => context.loggedErrors.push(args),
            warn: (...args) => context.loggedWarnings.push(args) }, JSON, Date, Object, Array, Set
    };
    Object.defineProperty(context.state, 'activeConvId', {
        enumerable: true,
        get: () => activeId,
        set: id => { activeId = id; context.assignments.push({ id, character: context.getCurrentChatCharacter()?.name || null }); }
    });
    vm.createContext(context);
    vm.runInContext(extract('backupMutationBlocked'), context);
    for (const name of ['isPlainObject', 'cloneJsonData', 'getCharacterRegistryKey', 'defaultConversation',
        'getActiveConv', 'isGroupChat', 'isPlaceholderConversation', 'isDisposablePlaceholderConversation',
        'pruneDisposablePlaceholderConversations', 'getConversationContextCharacter', 'getCurrentChatCharacter',
        'isValidNewConversationCharacter', 'prepareNewConversationCharacters', 'createConversationFromUi',
        'newConversation', 'createConversationWithCharacters', 'clearLegacyMessageDom', 'loadConversation', 'removeCharacter', 'setConversationCharacters',
        'copyMissingCharacterArt', 'upsertCharacterInLibrary', 'writeConversationCharacter']) {
        vm.runInContext(extract(name), context);
    }
    return context;
}

function makeModal() {
    const modal = { hidden: false, classList: { add: name => { if (name === 'hidden') modal.hidden = true; } } };
    return modal;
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
    assert.equal(context.getCurrentChatCharacter(), null);
    assert.deepEqual(clone(context.state.conversations.original), originalBefore);
    assert.equal(context.dom.messagesContainer.innerHTML, '');
    assert.equal(context.assignments.at(-1).character, null, 'active ID subscribers derive the blank context from the new conversation');
    assert.equal(context.events.at(-1).data.chatId, conv.id);
    assert.equal(context.events.at(-1).character, null);
    assert.ok(context.mentionsCleared > 0);
    return conv;
}

for (const input of [null, [], undefined]) {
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

for (const input of [b, [b], [a, b]]) {
    const context = setup();
    context.newConversation(input);
    const conv = context.getActiveConv();
    const expected = Array.isArray(input) && input.length > 1 ? a : b;
    assert.equal(context.getCurrentChatCharacter().name, expected.name);
    assert.equal(conv.messages[0].content, expected.first_mes);
    assert.equal(conv.worldInfo, null, 'different characters and groups do not inherit the previous legacy world book');
    if (Array.isArray(input) && input.length > 1) {
        assert.equal(conv.character, null);
        assert.deepEqual(clone(conv.group.members.map(member => member.character.name)), ['A', 'B']);
    } else {
        assert.equal(conv.character.name, expected.name);
        assert.notEqual(conv.character, expected, 'card data is copied');
    }
}

for (const input of [a, [a], { ...a, name: ' a ' }]) {
    const context = setup();
    const original = context.getActiveConv();
    const originalBefore = clone(original);
    context.newConversation(input);
    const conv = context.getActiveConv();
    assert.equal(context.getCharacterRegistryKey(conv.character), context.getCharacterRegistryKey(original.character));
    assert.deepEqual(clone(conv.worldInfo), originalBefore.worldInfo, 'same registry identity keeps the legacy world book');
    assert.notEqual(conv.worldInfo, original.worldInfo, 'world book is copied');
    assert.notEqual(conv.worldInfo.entries.a, original.worldInfo.entries.a, 'nested entries are copied');
    conv.worldInfo.entries.a.content = 'NEW_CHAT_ONLY';
    assert.deepEqual(clone(original), originalBefore, 'editing the new world book cannot change the old conversation');
}

for (const character of [null, a]) {
    const context = setup(character);
    context.getActiveConv().group = { members: [{ character: clone(a) }, { character: clone(b) }] };
    context.newConversation(a);
    assert.equal(context.getActiveConv().worldInfo, null, 'group-to-single transitions do not inherit the group legacy world book');
}

for (const input of [false, 0, 'A', {}, { name: '' }, { name: 7 }, [a, null], new Array(2)]) {
    const context = setup();
    const before = clone(context.state);
    assert.throws(() => context.newConversation(input), /named character card/);
    assert.deepEqual(clone(context.state), before);
    assert.equal(context.saveCalls, 0, 'invalid input is rejected before saving or mutating the old conversation');
    assert.equal(context.getCurrentChatCharacter().name, 'A');
    const modal = makeModal();
    assert.equal(context.createConversationFromUi(input, modal), false);
    assert.deepEqual(clone(context.state), before);
    assert.equal(context.saveCalls, 0);
    assert.deepEqual(context.alerts, ['new_chat_create_failed']);
    assert.equal(modal.hidden, false, 'invalid input leaves the selector open');
    assert.equal(context.newChatPickerCameFromQuick, true);
}

{
    const context = setup();
    const modal = makeModal();
    assert.equal(context.createConversationFromUi(a, modal), true);
    assert.equal(modal.hidden, true);
    assert.equal(context.newChatPickerCameFromQuick, false);
    assert.equal(context.getActiveConv().character.name, 'A');
    assert.deepEqual(context.alerts, []);
    assert.deepEqual(context.toasts, [], 'successful world-book linking does not show a warning');
}

// Optional world-book failures keep the new chat, its greeting, original card data, and completed links.
for (const input of [b, [a, b]]) {
    for (const kind of ['Error', 'TypeError']) {
        const context = setup();
        const original = clone(context.getActiveConv());
        const inputBefore = clone(input);
        const modal = makeModal();
        context.currentView = 'library';
        const link = context.linkConversationCharacterWorldBooks;
        const error = vm.runInContext(`new ${kind}("Malformed embedded world book")`, context);
        context.linkConversationCharacterWorldBooks = (conv, options) => {
            assert.equal(Object.hasOwn(context.state.conversations, conv.id), false, 'the failure precedes conversation insertion');
            conv.worldBookIds.push('completed-book');
            options.onError(error);
        };
        assert.equal(context.createConversationFromUi(input, modal), true);
        const conv = context.getActiveConv();
        assert.notEqual(conv.id, 'original');
        assert.equal(Object.keys(context.state.conversations).length, 2);
        assert.equal(context.currentView, 'chat');
        assert.equal(modal.hidden, true);
        assert.equal(conv.messages[0].content, Array.isArray(input) ? a.first_mes : b.first_mes);
        assert.deepEqual(clone(conv.worldBookIds), ['completed-book']);
        assert.deepEqual(clone(context.state.conversations.original), original);
        assert.deepEqual(clone(input), inputBefore);
        assert.equal(context.persistCalls, 1);
        assert.deepEqual(context.alerts, [], 'a created chat must not receive a creation-failure alert');
        assert.equal(context.loggedWarnings.at(-1)[1], error);
        assert.deepEqual(clone(context.toasts), [{ message: 'new_chat_world_book_warning',
            options: { type: 'warning', duration: 7000 }, activeId: conv.id }]);
        context.linkConversationCharacterWorldBooks = link;
        context.newConversation(null);
        assert.equal(context.toasts.length, 1, 'the failure flag does not leak into the next blank chat');
    }
}

// With onError, one malformed book cannot stop other characters' or extra books from linking.
{
    const errors = [];
    const linker = {
        state: { worldBooks: {} },
        resolveCharacterForWorldBook: () => null,
        linkConversationToCharacterWorldBook(conv, character) {
            if (character.broken) throw new TypeError('Malformed ' + character.name);
            conv.worldBookIds.push('book-' + character.name);
            return { id: 'book-' + character.name };
        },
        linkCharacterExtraWorldBooksToConversation(conv, character) { conv.worldBookIds.push('extra-' + character.name); }
    };
    vm.createContext(linker);
    vm.runInContext(extract('linkConversationCharacterWorldBooks'), linker);
    const broken = { name: 'Broken', broken: true };
    const valid = { name: 'Valid' };

    const group = { worldBookIds: [], character: null,
        group: { members: [{ character: broken }, { character: valid }] } };
    const primary = linker.linkConversationCharacterWorldBooks(group, { onError: error => errors.push(error.message) });
    assert.deepEqual(group.worldBookIds, ['extra-Broken', 'book-Valid', 'extra-Valid'],
        'members after a malformed book still link');
    assert.equal(primary.id, 'book-Valid');
    assert.deepEqual(errors, ['Malformed Broken']);

    const single = { worldBookIds: [], character: broken, group: null };
    assert.equal(linker.linkConversationCharacterWorldBooks(single, { onError: error => errors.push(error.message) }), null);
    assert.deepEqual(single.worldBookIds, ['extra-Broken'], 'a malformed embedded book does not skip extra books');

    assert.throws(() => linker.linkConversationCharacterWorldBooks({ worldBookIds: [], character: broken, group: null }),
        /Malformed Broken/, 'callers without onError keep the throwing contract');
}

// An unrelated TypeError during input copying must not become a card-validation alert.
{
    const context = setup();
    const before = clone(context.state);
    const modal = makeModal();
    const error = vm.runInContext('new TypeError("Unexpected preparation failure")', context);
    context.cloneJsonData = () => { throw error; };
    assert.throws(() => context.createConversationFromUi(a, modal), actual => actual === error);
    assert.deepEqual(clone(context.state), before);
    assert.equal(context.saveCalls, 0);
    assert.equal(modal.hidden, false);
    assert.deepEqual(context.alerts, []);
}

// Outside the optional world-book step, preserve runtime errors, including TypeErrors with the validation code.
for (const name of ['pruneDisposablePlaceholderConversations', 'applyPreferredWorldInfoActivationOverride',
    'requestRender', 'renderTokenBar']) {
    for (const kind of ['Error', 'TypeError']) {
        const context = setup();
        context.currentView = 'library';
        const modal = makeModal();
        const error = vm.runInContext(`new ${kind}("Injected ${name} failure")`, context);
        error.code = 'OT_INVALID_CHAT_CHARACTER';
        context[name] = () => { throw error; };
        assert.throws(() => context.createConversationFromUi(a, modal), actual => actual === error);
        assert.notEqual(context.state.activeConvId, 'original');
        assert.equal(Object.keys(context.state.conversations).length, 2, 'the created conversation remains observable');
        assert.equal(context.getActiveConv().character.name, 'A');
        assert.deepEqual(context.alerts, [], 'post-creation errors never request card repair');
        assert.equal(modal.hidden, true, 'the creation action is closed before a post-creation failure');
        assert.equal(context.newChatPickerCameFromQuick, false);
    }
}

{
    const context = setup();
    context.newConversation(null);
    const blankId = context.state.activeConvId;
    context.newConversation(a);
    await context.loadConversation(blankId);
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
    assert.equal(context.getCurrentChatCharacter(), null);
    assert.equal(context.getActiveConv().messages[0].content, 'KEEP_ORIGINAL');
    context.writeConversationCharacter(context.getActiveConv(), a, b);
    assert.equal(context.getCurrentChatCharacter().name, 'B');
    context.setConversationCharacters(context.getActiveConv(), [a, b]);
    assert.equal(context.getCurrentChatCharacter().name, 'A');
    const inactive = { id: 'inactive', character: clone(a), group: null };
    context.writeConversationCharacter(inactive, a, b);
    assert.equal(context.getCurrentChatCharacter().name, 'A', 'editing inactive cards cannot change the active context');
    context.setConversationCharacters(inactive, [b]);
    assert.equal(context.getCurrentChatCharacter().name, 'A');
}

{
    const context = setup();
    context.showGlassAlert = value => context.alerts.push(value);
    const lease = await context.backupAccessCoordinator.acquireRead();
    assert.equal(context.createConversationFromUi(a), false);
    context.newConversation(null);
    assert.equal(Object.keys(context.state.conversations).length, 1);
    const removing = context.removeCharacter();
    assert.equal(context.getCurrentChatCharacter().name, 'A');
    lease.release();
    await removing;
    assert.equal(context.getCurrentChatCharacter(), null);
}
console.log('blank-conversation-create: all assertions passed');

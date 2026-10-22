import assert from 'node:assert/strict';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

// A0 regressions from docs/MVU网页支持与适配改进计划.md: F3, F10, F12, F14 and greeting swipe ownership.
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

const events = [];
let persistCalls = 0;
const context = {
    AbortController, setTimeout, clearTimeout,
    backupAccessCoordinator: createBackupReadCoordinator(),
    console,
    Date,
    JSON,
    Number,
    String,
    Math,
    Object,
    Array,
    RegExp,
    Set,
    Error,
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value),
    cloneJsonData: value => value === undefined ? undefined : JSON.parse(JSON.stringify(value)),
    hashFrontendText: text => String(text).split('').reduce((sum, char) => (sum + char.charCodeAt(0)) >>> 0, 0).toString(16),
    getConversationCharacters: conv => conv && conv.character ? [conv.character] : [],
    isGroupChat: () => false,
    state: { worldBooks: {} },
    MVU_STATE_VERSION: 1,
    MVU_CHECKPOINT_INTERVAL: 100,
    MVU_MAX_DATA_BYTES: 1024 * 1024,
    window: {},
    persistState: () => { persistCalls++; },
    emitTavernEvent: (name, detail) => { events.push({ name, detail }); return true; },
    escapeHtml: text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]),
    t: key => ({
        greeting_mvu_manual_other_swipe: 'belongs to greeting {n}',
        greeting_mvu_manual_other_swipe_short: 'manual:{n}'
    })[key] || key,
    frontendEventNames: { MESSAGE_SWIPED: 'message_swiped' },
    invalidateSummariesForMessage: () => {},
    renderMessagesOnly: () => {},
    appStore: { notify: () => {} }
};
vm.createContext(context);

[
    'backupMutationBlocked',
    'createEmptyMvuData',
    'normalizeMvuData',
    'deepMergeMvuObject',
    'canonicalizeCommunityCardNewlines',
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
    'splitMvuArguments',
    'parseMvuLiteral',
    'parseMvuSetCommands',
    'extractFirstJsonArrayText',
    'parseMvuJsonPatchOperationsWithDiagnostics',
    'parseMvuJsonPatchOperations',
    'parseJsonPointer',
    'getJsonPointerValue',
    'getJsonPointerParent',
    'removeJsonPointerValue',
    'addJsonPointerValue',
    'isMvuValueWithDescription',
    'isMvuValueWithDescription',
    'applyMvuJsonPatchOperations',
    'mvuJsonPatchUsesEnvelopePaths',
    'applyMvuJsonPatchToMvuData',
    'collectMvuUpdateBlocks',
    'parseMvuPath',
    'getMvuPathValue',
    'setMvuPathValue',
    'isMvuTypeCompatible',
    'applyMvuContent',
    'emitMvuUpdateEvents',
    'toMvuEventCommand',
    'emitMvuEventsForContent',
    'mergeParsedMvuInit',
    'unwrapMvuInitVarPayload',
    'collectMvuExtensionInitVarTexts',
    'parseMvuZodDefaultLiteral',
    'extractMvuZodObjectDefaults',
    'extractMvuDefaultsFromZodSchema',
    'collectMvuZodDefaultObjects',
    'tavernHelperScriptDedupeKey',
    'getCharacterTavernHelperScriptRecords',
    'tavernHelperScriptHasRemoteImport',
    'isHostProtocolTavernHelperScript',
    'getCharacterTavernHelperVariables',
    'seedConversationTavernHelperVariables',
    'buildMvuInitialData',
    'conversationHasMvuMarkers',
    'getMvuRuntimeState',
    'invalidateMvuRuntime',
    'getActiveMvuMessageContent',
    'getActiveMvuManualData',
    'getActiveMvuSwipeIndex',
    'calculateMvuSnapshotAt',
    'updateMvuForAppendedMessage',
    'initializeMvuConversation',
    'rebuildMvuSnapshots',
    'ensureMvuConversation',
    'getMvuDataForMessage',
    'replaceMvuDataForMessage',
    'switchGreetingSwipe',
    'renderGreetingSwipeControls', 'otIcon',
    'handleFrontendRpc'
].forEach(name => vm.runInContext(extractFunction(name), context));

// Values created inside the vm realm fail deepStrictEqual prototype checks.
const plain = value => JSON.parse(JSON.stringify(value));

function mvu(stat) {
    return { stat_data: stat, display_data: {}, schema: {}, initialized_lorebooks: {} };
}

function resetSideEffects() {
    events.length = 0;
    persistCalls = 0;
}

// ---- F3: missing target never reports success ----
{
    const conv = {
        id: 'f3',
        mvu: { version: 1, initial: mvu({ hp: 1 }), current: mvu({ hp: 1 }) },
        messages: [
            { role: 'assistant', id: 'a1', content: 'hi' },
            { role: 'user', id: 'u1', content: 'go' }
        ]
    };
    resetSideEffects();
    assert.equal(context.replaceMvuDataForMessage(conv, undefined, mvu({ hp: 4 })), false, 'default target must be rejected');
    assert.equal(context.replaceMvuDataForMessage(conv, 'missing', mvu({ hp: 4 })), false, 'unknown id must be rejected');
    assert.equal(conv.messages.some(msg => msg.mvuManualData), false);
    assert.equal(persistCalls, 0, 'rejected writes must not persist');
    assert.equal(events.length, 0, 'rejected writes must not emit events');

    const withoutId = {
        id: 'f3-no-id',
        mvu: { version: 1, initial: mvu({ hp: 1 }), current: mvu({ hp: 1 }) },
        messages: [
            { role: 'assistant', content: 'legacy message without id' },
            { role: 'assistant', id: 'a2', content: 'reply' }
        ]
    };
    resetSideEffects();
    assert.equal(context.replaceMvuDataForMessage(withoutId, undefined, mvu({ hp: 4 })), false);
    assert.equal(withoutId.messages[0].mvuManualData, undefined, 'undefined ref must not match a message without id');
    assert.equal(persistCalls, 0);

    resetSideEffects();
    assert.equal(context.replaceMvuDataForMessage(withoutId, 'a2', mvu({ hp: 4 })), true);
    assert.equal(withoutId.messages[1].mvuManualData.stat_data.hp, 4);
    assert.equal(withoutId.mvu.current.stat_data.hp, 4);
    assert.equal(persistCalls, 1);
    assert.equal(context.replaceMvuDataForMessage(withoutId, 0, mvu({ hp: 6 })), true, 'numeric index refs still resolve');
    assert.equal(withoutId.messages[0].mvuManualData.stat_data.hp, 6);
}

// ---- F14: unknown ops are reported at their original position ----
{
    const result = context.applyMvuContent(mvu({ gold: 100 }),
        '<JSONPatch>[{"op":"bogus","path":"/gold"},{"op":"add","path":"/nope/x","value":1},{"op":"delta","path":"/gold","value":-10}]</JSONPatch>');
    assert.equal(result.data.stat_data.gold, 90);
    assert.deepEqual(plain(result.patchErrors.map(error => [error.index, error.reason])), [
        [0, 'unsupported op'],
        [1, 'operation rejected']
    ]);

    const setOnly = context.applyMvuContent(mvu({ tags: ['a'], pos: { x: 1 } }),
        "<UpdateVariable>_.set('tags', ['a'], ['b', 'c']);\n_.set('pos.x', 1, 2);</UpdateVariable>");
    assert.equal(setOnly.patchErrors.length, 0, 'arrays inside _.set text must not be reported as patch errors');
}

// ---- F9: only [value, 'description'] is unwrapped (upstream b13b43b isValueWithDescription) ----
{
    const base = mvu({ coords: [1, 2], triple: [1, 2, 3], tags: ['a', 'b'], hp: [7, 'hp'], nested: [[1], 'd'] });
    const set = context.applyMvuContent(base,
        "<UpdateVariable>_.set('coords', [1,2], [3,4]);\n_.set('tags', 'a', 'c');\n_.set('nested', [1], [2]);</UpdateVariable>");
    assert.deepEqual(plain(set.data.stat_data.coords), [3, 4], 'plain arrays are replaced whole');
    assert.deepEqual(plain(set.data.stat_data.tags), ['c', 'b'], "['a','b'] is a value-with-description wrapper");
    assert.deepEqual(plain(set.data.stat_data.nested), [2], 'an array first element is not a wrapper');

    const delta = context.applyMvuContent(base, `<JSONPatch>[
        {"op":"delta","path":"/coords","value":5},
        {"op":"delta","path":"/triple","value":5},
        {"op":"delta","path":"/hp","value":5}
    ]</JSONPatch>`);
    assert.deepEqual(plain(delta.data.stat_data.coords), [1, 2], 'delta on a plain array is rejected');
    assert.deepEqual(plain(delta.data.stat_data.triple), [1, 2, 3], 'delta must not truncate arrays');
    assert.deepEqual(plain(delta.data.stat_data.hp), [12, 'hp'], 'wrapped numbers still add');
    assert.deepEqual(plain(delta.patchErrors.map(error => [error.index, error.reason])), [
        [0, 'operation rejected'],
        [1, 'operation rejected']
    ]);
}

// ---- F12: events only for applied commands; continue emits only new commands ----
{
    const conv = {
        id: 'f12',
        mvu: { version: 1, initial: mvu({ gold: 100 }), current: mvu({ gold: 100 }) },
        messages: [{ role: 'assistant', id: 'a1', content: '' }]
    };
    const first = "<UpdateVariable>_.set('gold', 100, 90);</UpdateVariable>";
    const second = '<JSONPatch>[{"op":"replace","path":"/missing","value":1},{"op":"delta","path":"/gold","value":5}]</JSONPatch>';

    conv.messages[0].content = first + second;
    context.rebuildMvuSnapshots(conv);
    resetSideEffects();
    context.emitMvuEventsForContent(conv, conv.messages[0], first + second);
    let updated = events.filter(event => event.name === 'mag_variable_updated');
    assert.deepEqual(plain(updated.map(event => event.detail.command.path)), ['gold', '/gold'], 'rejected replace must not emit');
    assert.equal(updated[1].detail.command.value, 5, 'delta events keep the requested amount');
    assert.equal(Object.hasOwn(updated[1].detail.command, 'delta'), false, 'event command shape is unchanged');

    resetSideEffects();
    context.emitMvuEventsForContent(conv, conv.messages[0], first + second, { previousContent: first });
    updated = events.filter(event => event.name === 'mag_variable_updated');
    assert.deepEqual(plain(updated.map(event => event.detail.command.path)), ['/gold'], 'continue must not re-emit prefix commands');

    resetSideEffects();
    context.emitMvuEventsForContent(conv, conv.messages[0], first + ' plain tail', { previousContent: first });
    assert.equal(events.length, 0, 'continue without new commands or markers emits nothing');

    const appendConv = {
        id: 'f12-append',
        mvu: { version: 1, initial: mvu({ gold: 100 }), current: mvu({ gold: 100 }) },
        messages: []
    };
    const pushed = { role: 'assistant', id: 'a2', content: "<UpdateVariable>_.set('gold', 100, 'lots');_.set('gold', 100, 70);</UpdateVariable>" };
    const base = context.normalizeMvuData(appendConv.mvu.current);
    appendConv.messages.push(pushed);
    context.updateMvuForAppendedMessage(appendConv, pushed);
    resetSideEffects();
    context.emitMvuEventsForContent(appendConv, pushed, pushed.content, { baseData: base });
    updated = events.filter(event => event.name === 'mag_variable_updated');
    assert.deepEqual(plain(updated.map(event => event.detail.command.newValue)), [70], 'type-rejected _.set must not emit');
    assert.equal(appendConv.mvu.current.stat_data.gold, 70);

    // A suffix initvar is applied before earlier updates, so command counts are not a prefix.
    const initBase = mvu({ hp: 10, mp: 3 });
    const initPrefix = '<JSONPatch>[{"op":"delta","path":"/hp","value":1}]</JSONPatch>';
    const initFull = initPrefix + '<initvar>{"hp":"满"}</initvar><JSONPatch>[{"op":"delta","path":"/mp","value":1}]</JSONPatch>';
    const initConv = {
        id: 'f12-initvar',
        mvu: { version: 1, initial: initBase, current: structuredClone(initBase) },
        messages: [{ role: 'assistant', id: 'a3', content: initFull }]
    };
    context.rebuildMvuSnapshots(initConv);
    resetSideEffects();
    context.emitMvuEventsForContent(initConv, initConv.messages[0], initFull, { previousContent: initPrefix });
    updated = events.filter(event => event.name === 'mag_variable_updated');
    assert.deepEqual(plain(updated.map(event => event.detail.command.path)), ['/mp'], 'new command after a suffix initvar must still emit');
    assert.equal(Object.hasOwn(updated[0].detail.command, 'blockIndex'), false, 'block position stays off the event');
    assert.equal(initConv.mvu.current.stat_data.hp, '满');
    assert.equal(initConv.mvu.current.stat_data.mp, 4);

    const nameBase = mvu({ name: 1 });
    const namePrefix = "<UpdateVariable>_.set('name', 1, 'Alice');</UpdateVariable>";
    const nameFull = namePrefix + '<initvar>{"name":"x"}</initvar>';
    const nameConv = {
        id: 'f12-prefix-set',
        mvu: { version: 1, initial: nameBase, current: structuredClone(nameBase) },
        messages: [{ role: 'assistant', id: 'a4', content: nameFull }]
    };
    context.rebuildMvuSnapshots(nameConv);
    resetSideEffects();
    context.emitMvuEventsForContent(nameConv, nameConv.messages[0], nameFull, { previousContent: namePrefix });
    assert.equal(events.filter(event => event.name === 'mag_variable_updated').length, 0, 'a prefix command must not be re-emitted when suffix initvar makes it succeed');
    assert.equal(events.some(event => event.name === 'mag_variable_update_ended'), true);
    assert.equal(nameConv.mvu.current.stat_data.name, 'Alice');

    const splitPrefix = '<JSONPatch>[{"op":"delta","path":"/hp","value":1}';
    const splitFull = splitPrefix + ']</JSONPatch>';
    const splitBase = mvu({ hp: 10 });
    const splitConv = {
        id: 'f12-split-block',
        mvu: { version: 1, initial: splitBase, current: structuredClone(splitBase) },
        messages: [{ role: 'assistant', id: 'a5', content: splitFull }]
    };
    context.rebuildMvuSnapshots(splitConv);
    resetSideEffects();
    context.emitMvuEventsForContent(splitConv, splitConv.messages[0], splitFull, { previousContent: splitPrefix });
    updated = events.filter(event => event.name === 'mag_variable_updated');
    assert.deepEqual(plain(updated.map(event => [event.detail.command.path, event.detail.command.value])), [['/hp', 1]], 'a block closed by the new segment must emit');
    assert.equal(splitConv.mvu.current.stat_data.hp, 11);
}

// ---- F10: Mvu.patch does not pin a snapshot when nothing applied ----
{
    const writes = [];
    let current = mvu({ gold: 100 });
    Object.assign(context, {
        getFrontendRpcContext: () => ({ conv: { id: 'f10', messages: [] }, character: null }),
        getFrontendRpcMessage: () => null,
        assertFrontendRpcCapability: () => {},
        getFrontendRpcVariableData: () => JSON.parse(JSON.stringify(current)),
        replaceFrontendCurrentMessageVariables: (entry, value) => { writes.push(value); return true; }
    });
    const entry = { token: 'frame' };
    const patch = async ops => context.handleFrontendRpc(null, entry, { method: 'patchMvuData', args: [ops] });

    await assert.rejects(patch([{ op: 'replace', path: '/missing', value: 1 }]), /rejected all operations/);
    assert.equal(writes.length, 0, 'all-failed patch must not write');

    assert.equal(await patch([]), true);
    assert.equal(await patch([{ op: 'test', path: '/gold', value: 100 }]), true);
    assert.equal(writes.length, 0, 'empty or test-only patches must not write');

    assert.equal(await patch([{ op: 'replace', path: '/gold', value: 80 }]), true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].stat_data.gold, 80);

    const partial = await patch([{ op: 'replace', path: '/gold', value: 70 }, { op: 'add', path: '/nope/x', value: 1 }]);
    assert.equal(partial.applied, 1);
    assert.deepEqual(plain(partial.errors), [{ index: 1, reason: 'operation rejected' }]);
    assert.equal(writes.length, 2);
}

// ---- Greeting swipe: manual data stays with the swipe it belongs to ----
{
    const makeConv = () => ({
        id: 'swipe',
        worldBookIds: [],
        messages: [{
            role: 'assistant',
            id: 'g0',
            swipe_id: 0,
            content: '<initvar>{"hp": 5}</initvar>A',
            swipes: ['<initvar>{"hp": 5}</initvar>A', '<initvar>{"hp": 9}</initvar>B']
        }]
    });
    const hp = conv => conv.mvu.current.stat_data.hp;

    const tagged = makeConv();
    context.getActiveConv = () => tagged;
    context.initializeMvuConversation(tagged, true);
    assert.equal(hp(tagged), 5);
    assert.equal(context.replaceMvuDataForMessage(tagged, 'g0', mvu({ hp: 50 })), true);
    assert.equal(tagged.messages[0].mvuManualSwipeId, 0);
    assert.equal(hp(tagged), 50);
    context.switchGreetingSwipe(0, 1);
    assert.equal(hp(tagged), 9, 'greeting B must use its own initvar, not A\'s manual data');
    assert.match(context.renderGreetingSwipeControls(tagged.messages[0], 0), /manual:1/);
    context.switchGreetingSwipe(0, -1);
    assert.equal(hp(tagged), 50, 'switching back restores A\'s manual data');
    assert.doesNotMatch(context.renderGreetingSwipeControls(tagged.messages[0], 0), /manual:/);

    const legacy = makeConv();
    context.getActiveConv = () => legacy;
    context.initializeMvuConversation(legacy, true);
    legacy.messages[0].mvuManualData = mvu({ hp: 50 });
    context.rebuildMvuSnapshots(legacy);
    assert.equal(hp(legacy), 50, 'untagged legacy data still applies before any switch');
    context.switchGreetingSwipe(0, 1);
    assert.equal(legacy.messages[0].mvuManualSwipeId, 0, 'first switch assigns legacy data to the previous swipe');
    assert.equal(hp(legacy), 9);
    context.switchGreetingSwipe(0, -1);
    assert.equal(hp(legacy), 50);

    const plain = { id: 'plain', mvu: { version: 1, initial: mvu({ hp: 1 }), current: mvu({ hp: 1 }) }, messages: [{ role: 'assistant', id: 'p0', content: 'x' }] };
    assert.equal(context.replaceMvuDataForMessage(plain, 'p0', mvu({ hp: 2 })), true);
    assert.equal(Object.hasOwn(plain.messages[0], 'mvuManualSwipeId'), false, 'messages without swipes get no ownership tag');

    const noteMsg = {
        role: 'assistant',
        swipe_id: 1,
        swipes: ['A', 'B'],
        mvuManualData: mvu({ hp: 1 }),
        mvuManualSwipeId: 0
    };
    const longCopy = {
        'zh-CN': '手动变量修改属于第 {n} 条开场白，当前开场白使用自身初值；切回第 {n} 条后恢复。',
        'zh-TW': '手動變數修改屬於第 {n} 條開場白，目前開場白使用自身初值；切回第 {n} 條後恢復。',
        en: 'Manual variable edits belong to greeting {n}; this greeting uses its own initial values. Switch back to greeting {n} to restore them.'
    };
    const expectedTitle = {
        'zh-CN': '手动变量修改属于第 1 条开场白，当前开场白使用自身初值；切回第 1 条后恢复。',
        'zh-TW': '手動變數修改屬於第 1 條開場白，目前開場白使用自身初值；切回第 1 條後恢復。',
        en: 'Manual variable edits belong to greeting 1; this greeting uses its own initial values. Switch back to greeting 1 to restore them.'
    };
    const previousT = context.t;
    Object.keys(longCopy).forEach(lang => {
        // Stub only the two manual-note strings; other labels (e.g. the swipe buttons) keep their key.
        context.t = key => key === 'greeting_mvu_manual_other_swipe' ? longCopy[lang]
            : key === 'greeting_mvu_manual_other_swipe_short' ? 'manual:{n}' : key;
        const html = context.renderGreetingSwipeControls(noteMsg, 0);
        assert.equal(html.includes('{n}'), false, lang + ' tooltip must replace every {n}');
        assert.equal(html.includes('title="' + expectedTitle[lang] + '"'), true, lang);
        assert.equal(html.includes('>manual:1<'), true, lang);
    });
    context.t = previousT;
}

console.log('mvu-a0-fixes: all assertions passed');

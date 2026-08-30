/**
 * Regression: pre-fix bloated user snapshots must keep all real user data
 * after load compaction + re-persist. Only derived MVU keys may disappear.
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

const context = { Object, Array, WeakSet, JSON, console };
vm.createContext(context);
[
    'isDerivedPersistenceKey',
    'isUnsafePersistenceKey',
    'cloneForPersistence',
    'preparePersistableSnapshot',
    'stripDerivedMvuData'
].forEach(name => vm.runInContext(extractFunction(name), context));

const DERIVED_KEYS = new Set(['mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime']);

/** Deep-clone via JSON so fixtures mirror real storage round-trips. */
function jclone(value) {
    return JSON.parse(JSON.stringify(value));
}

/**
 * Values produced inside vm.createContext live in another realm; Node's
 * assert.deepEqual treats same-shaped cross-realm objects as unequal.
 * Rehydrate through JSON like a real storage backend would.
 */
function fromVm(value) {
    return jclone(value);
}

/** Remove only derived MVU fields for expected-value comparison. */
function stripDerivedForCompare(value) {
    if (value == null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(stripDerivedForCompare);
    const out = {};
    for (const key of Object.keys(value)) {
        if (DERIVED_KEYS.has(key)) continue;
        out[key] = stripDerivedForCompare(value[key]);
    }
    return out;
}

/** Collect every non-derived string leaf for content-integrity checks. */
function collectStringLeaves(value, pathPrefix, out) {
    if (value == null) return;
    if (typeof value === 'string') {
        out.push({ path: pathPrefix, value });
        return;
    }
    if (typeof value !== 'object') return;
    if (Array.isArray(value)) {
        value.forEach((item, i) => collectStringLeaves(item, pathPrefix + '[' + i + ']', out));
        return;
    }
    for (const key of Object.keys(value)) {
        if (DERIVED_KEYS.has(key)) continue;
        collectStringLeaves(value[key], pathPrefix ? pathPrefix + '.' + key : key, out);
    }
}

function countKeysDeep(value, predicate) {
    let n = 0;
    if (value == null || typeof value !== 'object') return 0;
    if (Array.isArray(value)) {
        for (const item of value) n += countKeysDeep(item, predicate);
        return n;
    }
    for (const key of Object.keys(value)) {
        if (predicate(key)) n += 1;
        n += countKeysDeep(value[key], predicate);
    }
    return n;
}

/** Pre-fix bloated snapshot: real user payload + derived MVU bloat. */
function buildLegacyBloatedSnapshot() {
    const fatPayload = 'FAT_DERIVED_' + 'x'.repeat(8000);
    return {
        schemaVersion: 4,
        lastSaved: 1720000000000,
        settings: {
            lang: 'zh-CN',
            apiUrl: 'https://api.example.com/v1',
            apiKey: 'sk-user-secret-key-do-not-drop',
            model: 'deepseek-chat',
            saveApiKey: true,
            temperature: 0.85,
            maxTokens: 4096,
            uiTheme: 'new-dark',
            lowPowerMode: false,
            customBackgroundImage: 'data:image/jpeg;base64,/9j/legacybg',
            summarizeApiKey: 'sk-summary-key',
            summaryPrompt: '请总结对话',
            postHistoryInstructions: 'stay in character',
            requestCotEnabled: true,
            showCotEnabled: true,
            twoStageSystemPrompt: 'two-stage prompt body'
        },
        characters: {
            'char-alice': {
                id: 'char-alice',
                name: 'Alice',
                description: 'A librarian who remembers every book.',
                first_mes: 'Hello, traveler.',
                personality: 'curious',
                scenario: 'ancient library',
                mes_example: '{{user}}: hi\n{{char}}: greetings',
                creator_notes: 'keep tone warm',
                tags: ['fantasy', 'bookish'],
                previewImage: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
                data: {
                    name: 'Alice',
                    description: 'A librarian who remembers every book.',
                    extensions: { depth_prompt: { prompt: 'depth', depth: 2 } }
                }
            },
            'char-bob': {
                id: 'char-bob',
                name: 'Bob',
                description: 'Quiet cartographer.',
                first_mes: 'Maps never lie.',
                previewImage: ''
            }
        },
        worldBooks: {
            'wb-main': {
                id: 'wb-main',
                name: 'Main Lore',
                entries: [
                    {
                        uid: 1,
                        key: ['library', 'Alice'],
                        content: 'The library holds 10,000 forbidden tomes.',
                        enabled: true,
                        constant: false,
                        position: 'before_char',
                        order: 10
                    },
                    {
                        uid: 2,
                        key: ['map'],
                        content: 'Bob maps only what he has walked.',
                        enabled: true,
                        constant: true,
                        position: 'after_char',
                        order: 20
                    }
                ]
            }
        },
        conversationOrder: ['conv-solo', 'conv-group'],
        activeConvId: 'conv-solo',
        conversations: {
            'conv-solo': {
                id: 'conv-solo',
                title: 'Library night',
                created: 1719000000000,
                updated: 1720000000000,
                schemaVersion: 2,
                character: {
                    id: 'char-alice',
                    name: 'Alice',
                    description: 'A librarian who remembers every book.',
                    first_mes: 'Hello, traveler.'
                },
                group: null,
                mvu: {
                    initial: { stat_data: { affection: 0, books_read: 0 } },
                    current: { stat_data: { affection: 12, books_read: 7, last_event: 'found map' } }
                },
                _mvuRuntime: { dirty: true, lastTick: 999 },
                summary: {
                    text: 'User met Alice and discussed rare maps.',
                    coveredUntil: 3,
                    updatedAt: 1719900000000
                },
                messages: [
                    {
                        id: 'm0',
                        role: 'assistant',
                        content: 'Hello, traveler.',
                        time: 1719000001000,
                        swipes: ['Hello, traveler.', 'Welcome to the stacks.'],
                        swipe_id: 0,
                        mvuSnapshot: { stat_data: { affection: 0, fat: fatPayload } },
                        mvuSwipeSnapshots: [
                            { stat_data: { affection: 0, fat: fatPayload } },
                            { stat_data: { affection: 1, fat: fatPayload } }
                        ]
                    },
                    {
                        id: 'm1',
                        role: 'user',
                        content: 'Do you have maps of the northern ruins?',
                        time: 1719000002000
                    },
                    {
                        id: 'm2',
                        role: 'assistant',
                        content: 'Yes. Bob charted them last winter.',
                        time: 1719000003000,
                        is_regenerated: true,
                        responseVersions: [
                            {
                                id: 'rv1',
                                createdAt: 1719000003100,
                                message: {
                                    content: 'Yes. Bob charted them last winter.',
                                    mvuSnapshot: { stat_data: { affection: 5, fat: fatPayload } },
                                    mvuSwipeSnapshots: [{ stat_data: { fat: fatPayload } }]
                                },
                                linkedMessages: [
                                    {
                                        role: 'assistant',
                                        content: 'Would you like the annotated copy?',
                                        mvuSnapshot: { stat_data: { fat: fatPayload } }
                                    }
                                ]
                            },
                            {
                                id: 'rv2',
                                createdAt: 1719000003200,
                                message: {
                                    content: 'I keep three northern charts under seal.',
                                    mvuSnapshot: { stat_data: { affection: 6, fat: fatPayload } }
                                },
                                linkedMessages: []
                            }
                        ]
                    },
                    {
                        id: 'm3',
                        role: 'user',
                        content: 'Please show the annotated copy.',
                        time: 1719000004000,
                        extra: { clientToken: 'tok-abc', attachments: [] }
                    }
                ]
            },
            'conv-group': {
                id: 'conv-group',
                title: 'Alice + Bob',
                created: 1719100000000,
                updated: 1719200000000,
                schemaVersion: 2,
                character: null,
                group: {
                    id: 'grp1',
                    name: 'Alice + Bob',
                    replyStrategy: 'list_order',
                    generationMode: 'switch',
                    members: [
                        {
                            character: { id: 'char-alice', name: 'Alice' },
                            muted: false,
                            order: 0,
                            addedAt: 1719100000000
                        },
                        {
                            character: { id: 'char-bob', name: 'Bob' },
                            muted: false,
                            order: 1,
                            addedAt: 1719100001000
                        }
                    ]
                },
                mvu: {
                    initial: { stat_data: { party: true } },
                    current: { stat_data: { party: true, tension: 2 } }
                },
                messages: [
                    {
                        id: 'g0',
                        role: 'assistant',
                        content: 'Alice: We should compare notes.',
                        name: 'Alice',
                        time: 1719100002000,
                        mvuSnapshot: { stat_data: { fat: fatPayload } }
                    },
                    {
                        id: 'g1',
                        role: 'user',
                        content: 'Please both introduce yourselves.',
                        time: 1719100003000
                    },
                    {
                        id: 'g2',
                        role: 'assistant',
                        content: 'Bob: I map what I walk.',
                        name: 'Bob',
                        time: 1719100004000,
                        mvuSnapshot: { stat_data: { fat: fatPayload } },
                        mvuSwipeSnapshots: [{ stat_data: { fat: fatPayload } }]
                    }
                ]
            }
        }
    };
}

// --- 1) Live strip on load must not drop user payload ---
const legacy = buildLegacyBloatedSnapshot();
const derivedBefore = countKeysDeep(legacy, k => DERIVED_KEYS.has(k));
assert.ok(derivedBefore >= 8, 'fixture must contain derived MVU bloat, got ' + derivedBefore);

const expectedUserData = stripDerivedForCompare(jclone(legacy));
const live = jclone(legacy);
const strippedOnce = context.stripDerivedMvuData(live);
assert.equal(strippedOnce, true, 'first compaction should report changes');
assert.equal(context.stripDerivedMvuData(live), false, 'compaction must be idempotent');

assert.equal(countKeysDeep(live, k => DERIVED_KEYS.has(k)), 0, 'no derived keys after strip');
assert.deepEqual(stripDerivedForCompare(live), expectedUserData, 'load strip must preserve all non-derived fields');

// Explicit high-value fields users care about
assert.equal(live.settings.apiKey, 'sk-user-secret-key-do-not-drop');
assert.equal(live.settings.model, 'deepseek-chat');
assert.equal(live.settings.customBackgroundImage, 'data:image/jpeg;base64,/9j/legacybg');
assert.equal(live.characters['char-alice'].name, 'Alice');
assert.equal(live.characters['char-alice'].description, 'A librarian who remembers every book.');
assert.equal(live.worldBooks['wb-main'].entries[0].content, 'The library holds 10,000 forbidden tomes.');
assert.equal(live.activeConvId, 'conv-solo');
assert.deepEqual(live.conversationOrder, ['conv-solo', 'conv-group']);
assert.equal(live.conversations['conv-solo'].messages.length, 4);
assert.equal(live.conversations['conv-solo'].messages[1].content, 'Do you have maps of the northern ruins?');
assert.equal(live.conversations['conv-solo'].messages[2].content, 'Yes. Bob charted them last winter.');
assert.deepEqual(live.conversations['conv-solo'].messages[0].swipes, ['Hello, traveler.', 'Welcome to the stacks.']);
assert.equal(live.conversations['conv-solo'].messages[2].responseVersions[1].message.content, 'I keep three northern charts under seal.');
assert.equal(live.conversations['conv-solo'].messages[2].responseVersions[0].linkedMessages[0].content, 'Would you like the annotated copy?');
assert.deepEqual(live.conversations['conv-solo'].mvu.current.stat_data, {
    affection: 12,
    books_read: 7,
    last_event: 'found map'
});
assert.equal(live.conversations['conv-solo'].summary.text, 'User met Alice and discussed rare maps.');
assert.equal(live.conversations['conv-group'].group.members.length, 2);
assert.equal(live.conversations['conv-group'].messages[2].content, 'Bob: I map what I walk.');
assert.equal(Object.prototype.hasOwnProperty.call(live.conversations['conv-solo'], '_mvuRuntime'), false);

// String leaf integrity: every non-derived string from the legacy dump must still exist
const beforeLeaves = [];
const afterLeaves = [];
collectStringLeaves(legacy, '', beforeLeaves);
collectStringLeaves(live, '', afterLeaves);
assert.deepEqual(
    afterLeaves.map(x => x.path + '=' + x.value).sort(),
    beforeLeaves.map(x => x.path + '=' + x.value).sort(),
    'every non-derived string leaf must survive compaction'
);

// --- 2) Re-persist pipeline must keep the same user data (and stay small) ---
const prepared = context.preparePersistableSnapshot(live);
const preparedData = fromVm(prepared.data);
assert.ok(prepared.bytes < 200_000, 'persisted estimate should exclude derived bloat, got ' + prepared.bytes);
assert.deepEqual(preparedData, expectedUserData, 'preparePersistableSnapshot must match stripped user data');

// Round-trip as real backends do: JSON.stringify → parse
const reloaded = jclone(preparedData);
assert.deepEqual(reloaded, expectedUserData, 'JSON storage round-trip must not lose user data');
assert.equal(context.stripDerivedMvuData(reloaded), false, 'reloaded compact snapshot needs no further strip');

// --- 3) preparePersistableSnapshot must not mutate the live object ---
const liveBeforePrepare = jclone(live);
const bloatedLive = jclone(legacy);
const preparedFromBloated = fromVm(context.preparePersistableSnapshot(bloatedLive).data);
assert.deepEqual(bloatedLive, legacy, 'preparePersistableSnapshot must not mutate source');
assert.equal(preparedFromBloated.conversations['conv-solo'].messages[0].mvuSnapshot, undefined);
assert.equal(preparedFromBloated.conversations['conv-solo'].messages[0].content, 'Hello, traveler.');
assert.deepEqual(live, liveBeforePrepare, 'live state unchanged by later prepares');

// Message / character / worldbook counts must match legacy
assert.equal(
    Object.keys(preparedFromBloated.conversations).length,
    Object.keys(legacy.conversations).length
);
assert.equal(
    preparedFromBloated.conversations['conv-solo'].messages.length,
    legacy.conversations['conv-solo'].messages.length
);
assert.equal(
    preparedFromBloated.conversations['conv-group'].messages.length,
    legacy.conversations['conv-group'].messages.length
);
assert.equal(Object.keys(preparedFromBloated.characters).length, 2);
assert.equal(preparedFromBloated.worldBooks['wb-main'].entries.length, 2);

// --- 4) Full pipeline: load strip → save prepare → reload (simulates post-fix migration writeback) ---
const pipeline = jclone(legacy);
assert.equal(context.stripDerivedMvuData(pipeline), true);
const migrated = fromVm(context.preparePersistableSnapshot(pipeline).data);
const afterMigrationLoad = jclone(migrated);
assert.deepEqual(afterMigrationLoad, expectedUserData);

// Size: bloated JSON vs compacted JSON (string length as storage proxy)
const bloatedJsonBytes = JSON.stringify(legacy).length;
const compactJsonBytes = JSON.stringify(migrated).length;
assert.ok(
    compactJsonBytes < bloatedJsonBytes * 0.5,
    `compact snapshot should be much smaller (${compactJsonBytes} vs ${bloatedJsonBytes})`
);
assert.ok(compactJsonBytes > 500, 'compact snapshot must still contain real user payload');

console.log('legacy-storage-preserve: all assertions passed');
console.log(
    '  derived keys removed:',
    derivedBefore,
    '| bloated JSON bytes:',
    bloatedJsonBytes,
    '| compact JSON bytes:',
    compactJsonBytes
);

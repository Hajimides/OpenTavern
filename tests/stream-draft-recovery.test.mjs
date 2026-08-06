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

const storageStart = source.indexOf('var StreamDraftStorage =');
const storageEnd = source.indexOf('\nfunction queueStreamDraftWrite', storageStart);
assert.ok(storageStart >= 0 && storageEnd > storageStart, 'Missing dedicated stream draft storage');
const storageSource = source.slice(storageStart, storageEnd);
assert.match(storageSource, /OpenTavernStreamDraftDB/);
assert.match(storageSource, /createObjectStore\(self\.storeName/);
assert.doesNotMatch(storageSource, /StorageService|persistState|state\.conversations/, 'Dedicated draft writes must stay isolated from the main state store');

const persistenceKeySource = extractFunction('isDerivedPersistenceKey');
assert.match(persistenceKeySource, /streamingDraft/, 'Main snapshots must exclude transient streaming drafts');

const initStart = source.indexOf('async function initState()');
const initEnd = source.indexOf('\nfunction persistState', initStart);
const initSource = source.slice(initStart, initEnd);
assert.match(initSource, /await loadPersistedStreamDraftsIntoState\(\)/);
assert.match(initSource, /await removePersistedStreamDraftRecords\(persistedStreamDrafts\)/);
assert.match(initSource, /recoveredDraftsPersisted\s*=\s*typeof persistState[^;]+await persistState\(true\) === true/);
assert.match(initSource, /if \(recoveredDraftsPersisted && persistedStreamDrafts\.length/,
    'Recovered drafts must only be deleted after the main snapshot is saved');

const clearAllStart = source.indexOf('async clearAllData()');
const clearAllEnd = source.indexOf('\n    }\n};', clearAllStart);
assert.match(source.slice(clearAllStart, clearAllEnd), /StreamDraftStorage\.clear\(\)/, 'Reset must also clear dedicated stream drafts');

let idCounter = 0;
const context = {
    Array,
    Date,
    String,
    makeId: () => 'generated-' + (++idCounter),
    ensureMessageIdentity: () => {},
    ensureResponseVersions: () => {}
};
vm.createContext(context);
[
    'messageHasStreamGeneration',
    'attachStreamGeneration',
    'conversationHasStreamGeneration',
    'recoverStreamingDraft'
].forEach(name => vm.runInContext(extractFunction(name), context));

const duplicateConv = {
    messages: [{ role: 'assistant', content: 'already saved', _streamGenerationId: 'gen-1' }],
    streamingDraft: { generationId: 'gen-1', content: 'already saved', updatedAt: 1 }
};
assert.equal(context.recoverStreamingDraft(duplicateConv), false);
assert.equal(duplicateConv.messages.length, 1, 'Recovered final messages must not be duplicated');
assert.equal(duplicateConv.streamingDraft, undefined);

const recoveredConv = {
    messages: [],
    streamingDraft: { generationId: 'gen-2', content: 'partial reply', cot: 'reasoning', updatedAt: 2 }
};
assert.equal(context.recoverStreamingDraft(recoveredConv), true);
assert.equal(recoveredConv.messages.length, 1);
assert.equal(recoveredConv.messages[0].content, 'partial reply');
assert.equal(recoveredConv.messages[0].incomplete, true);
assert.equal(recoveredConv.messages[0]._streamGenerationId, 'gen-2');

const continuedMessage = { id: 'msg-1', role: 'assistant', content: 'prefix' };
const continueConv = {
    messages: [continuedMessage],
    streamingDraft: {
        generationId: 'gen-3',
        content: 'prefix plus recovered tail',
        continueMsgId: 'msg-1',
        updatedAt: 3
    }
};
assert.equal(context.recoverStreamingDraft(continueConv), true);
assert.equal(continuedMessage.content, 'prefix plus recovered tail');
assert.equal(continuedMessage.incomplete, true);
assert.equal(continuedMessage._streamGenerationId, 'gen-3');

async function runClearStreamingDraft(persistResult) {
    const removals = [];
    let flushCount = 0;
    const clearContext = {
        Object,
        Promise,
        activeStreamUiState: { convId: 'conv-1', generationId: 'gen-4' },
        flushPendingStreamDraftWrites: () => {
            flushCount += 1;
            return Promise.resolve();
        },
        discardPendingStreamDraftWrite: () => {},
        clearActiveStreamUiState: () => { clearContext.activeStreamUiState = null; },
        persistState: () => Promise.resolve(persistResult),
        StreamDraftStorage: {
            remove: (conversationId, generationId) => {
                removals.push([conversationId, generationId]);
                return Promise.resolve();
            },
            warn: () => {}
        }
    };
    vm.createContext(clearContext);
    vm.runInContext(extractFunction('clearStreamingDraft'), clearContext);
    const conv = {
        id: 'conv-1',
        streamingDraft: { generationId: 'gen-4', content: 'final text' }
    };
    const result = await clearContext.clearStreamingDraft(conv, true, 'gen-4');
    return { result, removals, flushCount, conv };
}

const failedClear = await runClearStreamingDraft(false);
assert.equal(failedClear.flushCount, 2, 'A failed main-state save should retry any re-queued draft once');
assert.equal(failedClear.result, false);
assert.deepEqual(failedClear.removals, [], 'A failed main-state save must retain the recovery draft');
assert.equal(failedClear.conv.streamingDraft, undefined);

const successfulClear = await runClearStreamingDraft(true);
assert.equal(successfulClear.flushCount, 1);
assert.equal(successfulClear.result, true);
assert.deepEqual(successfulClear.removals, [['conv-1', 'gen-4']],
    'A successful main-state save should remove the recovery draft');

console.log('stream-draft-recovery: all assertions passed');

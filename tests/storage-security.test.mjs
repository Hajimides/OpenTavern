/**
 * Storage security: prototype-pollution keys, unsafe conversation IDs,
 * and quota exports must not keep secrets or break snapshot hydrate.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { renderConversationDirectoryRows } from '../src/conversation-directory.mjs';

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

let idSeq = 0;
const context = {
    Object,
    Array,
    WeakSet,
    JSON,
    Reflect,
    Number,
    console,
    makeId: () => 'safeid-' + (++idSeq),
    t: (key) => key
};
vm.createContext(context);
[
    'isDerivedPersistenceKey',
    'isUnsafePersistenceKey',
    'isSafeStorageId',
    'ensureSafeStorageId',
    'assignOwnSafe',
    'stripUnsafePersistenceKeys',
    'rekeyUnsafeConversationMap',
    'rekeyUnsafeSummaryIds',
    'summaryRangeLabel',
    'sanitizeLoadedSnapshot',
    'cloneForPersistence',
    'preparePersistableSnapshot'
].forEach(name => vm.runInContext(extractFunction(name), context));

assert.equal(context.isUnsafePersistenceKey('__proto__'), true);
assert.equal(context.isUnsafePersistenceKey('constructor'), true);
assert.equal(context.isSafeStorageId('abc-123'), true);
assert.equal(context.isSafeStorageId('"><img src=x onerror=alert(1)>'), false);
assert.equal(context.ensureSafeStorageId('ok-id'), 'ok-id');
assert.match(context.ensureSafeStorageId('<script>'), /^safeid-/);

const polluted = JSON.parse('{"__proto__":{"polluted":true},"apiKey":"sk-live","saveApiKey":false}');
const settings = { saveApiKey: false, apiKey: '' };
context.assignOwnSafe(settings, polluted);
assert.equal(settings.saveApiKey, false);
assert.equal(settings.apiKey, 'sk-live');
assert.equal(Object.prototype.polluted, undefined);
assert.equal(Object.getPrototypeOf(settings).polluted, undefined);

const snapshot = {
    lastSaved: 10,
    settings: JSON.parse('{"__proto__":{"saveApiKey":true},"model":"gpt"}'),
    conversations: {
        '"><img src=x onerror=alert(1)>': {
            id: '"><img src=x onerror=alert(1)>',
            title: 'pwn',
            character: { name: '<img src=x onerror=alert(1)>' },
            messages: [{ role: 'user', content: 'hi' }]
        }
    },
    conversationOrder: ['"><img src=x onerror=alert(1)>', '__proto__'],
    activeConvId: '"><img src=x onerror=alert(1)>',
    characters: {},
    worldBooks: {}
};
assert.equal(context.sanitizeLoadedSnapshot(snapshot), true);
const convIds = Object.keys(snapshot.conversations);
assert.equal(convIds.length, 1);
assert.equal(context.isSafeStorageId(convIds[0]), true);
assert.equal(snapshot.conversations[convIds[0]].id, convIds[0]);
assert.deepEqual(snapshot.conversationOrder, [convIds[0]]);
assert.equal(snapshot.activeConvId, convIds[0]);
assert.equal(context.isUnsafePersistenceKey(convIds[0]), false);

const summaryMap = {
    ok: {
        id: 'ok',
        summaries: [
            { id: '"><img src=x onerror=alert(1)>', text: 'keep-me', coveredStart: 0, coveredEnd: 1, created: 1 },
            { id: 'safe-id', text: 'first', coveredStart: 0, coveredEnd: 1 },
            { id: 'safe-id', text: 'second', coveredStart: 2, coveredEnd: 3 }
        ]
    }
};
assert.equal(context.rekeyUnsafeSummaryIds(summaryMap), true);
assert.equal(summaryMap.ok.summaries[0].text, 'keep-me');
assert.equal(summaryMap.ok.summaries[0].coveredEnd, 1);
assert.equal(context.isSafeStorageId(summaryMap.ok.summaries[0].id), true);
assert.equal(summaryMap.ok.summaries[1].id, 'safe-id');
assert.equal(summaryMap.ok.summaries[1].text, 'first');
assert.notEqual(summaryMap.ok.summaries[2].id, 'safe-id');
assert.equal(context.isSafeStorageId(summaryMap.ok.summaries[2].id), true);
assert.equal(summaryMap.ok.summaries[2].text, 'second');

const summaryArray = [{ id: 'c1', summaries: [{ id: '<script>', text: 'body', coveredStart: 1, coveredEnd: 2 }] }];
assert.equal(context.rekeyUnsafeSummaryIds(summaryArray), true);
assert.equal(summaryArray[0].summaries[0].text, 'body');
assert.equal(context.isSafeStorageId(summaryArray[0].summaries[0].id), true);
assert.equal(context.rekeyUnsafeSummaryIds(summaryArray), false);

const loadedArray = {
    conversations: [{ id: 'c1', summaries: [{ id: '<b>', text: 'kept' }] }],
    conversationOrder: [],
    worldBookOrder: []
};
assert.equal(context.sanitizeLoadedSnapshot(loadedArray), true);
assert.equal(loadedArray.conversations[0].summaries[0].text, 'kept');
assert.equal(context.isSafeStorageId(loadedArray.conversations[0].summaries[0].id), true);

assert.equal(context.summaryRangeLabel({ coveredStart: '<img>', coveredEnd: '<img>' }, 4), '历史摘要（已压缩）');
assert.equal(context.summaryRangeLabel({ coveredStart: 0, coveredEnd: 3 }, 4), 'summary_covered1summary_to4summary_turns_suffix');
assert.equal(context.summaryRangeLabel({ coveredStart: -2, coveredEnd: 1 }, 4, { legacy: true }), 'summary_covered-1summary_to2summary_turns_suffix summary_covered_legacy');

const summaryRenderStart = source.indexOf('function renderSummaryHistory()');
const summaryRenderEnd = source.indexOf('function editSummary(', summaryRenderStart);
const summaryRender = source.slice(summaryRenderStart, summaryRenderEnd);
assert.doesNotMatch(summaryRender, /data-summary-id="' \+ s\.id/);
assert.doesNotMatch(summaryRender, /innerHTML/);
assert.match(summaryRender, /fillSummaryList\(dom\.summaryHistoryList/);
assert.match(summaryRender, /fillSummaryList\(dom\.summaryManagerList/);
const previewStart = source.indexOf('function previewCustomRange()');
const previewEnd = source.indexOf('function doGenerateSummary()', previewStart);
const previewSource = source.slice(previewStart, previewEnd);
assert.doesNotMatch(previewSource, /innerHTML/);
assert.doesNotMatch(previewSource, /m\.content/);

const prepared = context.preparePersistableSnapshot({
    settings: JSON.parse('{"__proto__":{"saveApiKey":true},"model":"x"}'),
    conversations: { ok: { id: 'ok', title: 't', messages: [] } }
});
assert.equal(prepared.data.settings.model, 'x');
assert.equal(Object.prototype.hasOwnProperty.call(prepared.data.settings, '__proto__'), false);

const opfsWriteStart = source.indexOf('async _doSaveAll(data)');
const opfsWriteEnd = source.indexOf('async getStorageInfo()', opfsWriteStart);
const opfsWrite = source.slice(opfsWriteStart, opfsWriteEnd);
assert.match(opfsWrite, /_tmpFileName/);
assert.match(opfsWrite, /temp verification failed/);

const quotaStart = source.indexOf('_handleQuotaExceeded(err, dataSnapshot)');
const quotaEnd = source.indexOf('getBackend()', quotaStart);
const quotaSource = source.slice(quotaStart, quotaEnd);
assert.match(quotaSource, /apiKey: ''/);
assert.match(quotaSource, /ttsApiKey: ''/);

const convListStart = source.indexOf('function renderConversationList()');
const convListEnd = source.indexOf('function ensureHistoryLoadUI', convListStart);
const convList = source.slice(convListStart, convListEnd);
assert.match(convList, /OpenTavernRecords\.renderConversationDirectoryRows\(rows/);
assert.match(convList, /escapeHtml: escapeHtml/);
vm.runInContext(extractFunction('escapeHtml'), context);
const directoryHtml = renderConversationDirectoryRows([{ id: 'bad" onclick="attack', title: '<b>title</b>', charName: '<img src=x onerror=attack>', date: 'today' }], {
    escapeHtml: context.escapeHtml, icon: () => '', labels: { chatWith: '', newChat: '', noCharacter: '', rename: 'rename', export: 'export', delete: 'delete' }
});
assert.ok(!directoryHtml.includes('<img') && !directoryHtml.includes('<b>'));
assert.ok(!directoryHtml.includes('data-conv-id="bad" onclick='));
for (const name of ['data-conv-id', 'data-rename-id', 'data-exp-id', 'data-del-id']) {
    assert.ok(directoryHtml.includes(name + '="bad&quot; onclick=&quot;attack"'));
}

const importStart = source.indexOf('async function importConversations(file)');
const importEnd = source.indexOf('function renderConversationList()', importStart);
const importSource = source.slice(importStart, importEnd);
assert.match(importSource, /ensureSafeStorageId\(conv\.id\)/);
assert.match(importSource, /shouldRejectOversizedConversationImport/);
assert.match(importSource, /rejectOversizedImportFile/);

vm.runInContext('var IMPORT_JSON_MAX_BYTES = 50 * 1024 * 1024; var IMPORT_JSON_TYPE_PEEK_BYTES = 8 * 1024;', context);
vm.runInContext(extractFunction('looksLikeOpenTavernFullExport'), context);
assert.equal(context.looksLikeOpenTavernFullExport('{\n  "version": 4,\n  "type": "opentavern-full-export"\n}'), true);
assert.equal(context.looksLikeOpenTavernFullExport('{"version":4,"type":"opentavern-full-export","conversations":[]}'), true);
assert.equal(context.looksLikeOpenTavernFullExport('{"type":"opentavern-export"}'), false);
assert.equal(context.looksLikeOpenTavernFullExport(''), false);

const peekStart = source.indexOf('function peekImportFileText(file, maxBytes)');
const rejectGateEnd = source.indexOf('async function importConversations(file)');
assert.ok(peekStart >= 0 && rejectGateEnd > peekStart, 'Missing full-export import size gate');
vm.runInContext(source.slice(peekStart, rejectGateEnd), context);

function fakeImportFile(header, size) {
    return {
        size,
        slice() {
            return { text: async () => header };
        }
    };
}

const oversize = (50 * 1024 * 1024) + 1;
assert.equal(await context.shouldRejectOversizedConversationImport(fakeImportFile('{"type":"opentavern-full-export"}', oversize)), false);
assert.equal(await context.shouldRejectOversizedConversationImport(fakeImportFile('{"type":"opentavern-export"}', oversize)), true);
assert.equal(await context.shouldRejectOversizedConversationImport(fakeImportFile('{"type":"opentavern-full-export"}', 1024)), false);

console.log('storage-security: all assertions passed');

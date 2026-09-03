/**
 * Message bubble search: strip markup, match across chats, respect current-chat scope.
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

const chatTopStart = source.indexOf('id="chatTopBar"');
const chatTopEnd = source.indexOf('id="wiBudgetWarning"', chatTopStart);
assert.ok(chatTopStart >= 0 && chatTopEnd > chatTopStart, 'Missing chat header');
const chatTop = source.slice(chatTopStart, chatTopEnd);
assert.match(chatTop, /id="chatMessageSearchBtn"/);
assert.doesNotMatch(chatTop, /id="backgroundImportBtn"/);
assert.doesNotMatch(chatTop, /id="backgroundImportFile"/);

assert.match(source, /id="libraryMessageSearchBtn"/);
assert.match(source, /id="messageSearchDialog"/);
assert.match(source, /id="backgroundImportBtn"[\s\S]*?data-i18n="background_import_title"/);
assert.match(source, /data-settings-panel="interface"[\s\S]*?id="backgroundImportBtn"/);

['zh-CN', 'zh-TW', 'en'].forEach(function(lang) {
    assert.match(source, new RegExp(lang === 'en'
        ? "message_search_title_all:\\s*'Search all chats'"
        : 'message_search_title_all:'));
});

const context = {
    t: function(key) { return key; },
    getMessageSenderName: function(msg, conv) {
        if (msg.role === 'user') return 'You';
        return msg.speaker || (conv && conv.character && conv.character.name) || 'Assistant';
    }
};
vm.createContext(context);
[
    'getMessageSearchText',
    'normalizeMessageSearchQuery',
    'buildMessageSearchPreview',
    'searchConversationBubbles',
    'collectMessageSearchResults'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.getMessageSearchText({ content: '<p>Hello  <b>there</b></p>' }), 'Hello there');
assert.equal(context.normalizeMessageSearchQuery('  foo   bar  '), 'foo bar');
assert.equal(context.normalizeMessageSearchQuery(''), '');

const long = 'prefix-' + 'x'.repeat(80) + '-NEEDLE-middle-' + 'y'.repeat(80);
const preview = context.buildMessageSearchPreview(long, 'NEEDLE');
assert.match(preview, /NEEDLE/);
assert.ok(preview.length <= 112);

const convA = {
    id: 'conv-a',
    title: 'Alpha Chat',
    character: { name: 'Alpha' },
    messages: [
        { role: 'system', content: 'secret system needle' },
        { id: 'a-user', role: 'user', content: 'Hello from alpha' },
        { id: 'a-bot', role: 'assistant', content: '<p>The <b>hidden clover</b> is here</p>' }
    ]
};
const convB = {
    id: 'conv-b',
    title: 'Beta Chat',
    character: { name: 'Beta' },
    messages: [
        { id: 'b-user', role: 'user', content: 'unrelated' },
        { id: 'b-bot', role: 'assistant', content: 'A clover also grows in beta' }
    ]
};

const currentHits = context.searchConversationBubbles(convA, 'CLOVER');
assert.equal(currentHits.length, 1);
assert.equal(currentHits[0].actualIdx, 2);
assert.equal(currentHits[0].bubbleNo, 2);
assert.equal(currentHits[0].convId, 'conv-a');
assert.match(currentHits[0].preview, /clover/i);
assert.equal(context.searchConversationBubbles(convA, 'secret system').length, 0);
assert.equal(context.searchConversationBubbles(convA, '   ').length, 0);

const allHits = context.collectMessageSearchResults('clover', {
    scope: 'all',
    conversations: { 'conv-a': convA, 'conv-b': convB },
    conversationOrder: ['conv-b', 'conv-a']
});
assert.equal(allHits.length, 2);
assert.equal(allHits[0].convId, 'conv-b');
assert.equal(allHits[1].convId, 'conv-a');

const scoped = context.collectMessageSearchResults('clover', {
    scope: 'current',
    conversation: convA
});
assert.equal(scoped.length, 1);
assert.equal(scoped[0].convId, 'conv-a');

const capped = context.collectMessageSearchResults('clover', {
    scope: 'all',
    conversations: { 'conv-a': convA, 'conv-b': convB },
    conversationOrder: ['conv-a', 'conv-b'],
    maxResults: 1
});
assert.equal(capped.length, 1);
assert.equal(capped[0].convId, 'conv-a');

assert.equal(context.collectMessageSearchResults('', { conversation: convA, scope: 'current' }).length, 0);

console.log('message-search: all assertions passed');

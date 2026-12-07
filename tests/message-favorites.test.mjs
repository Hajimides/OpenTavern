/**
 * Conversation bubble favorites: id tracking, prune, preview, list order.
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

let seq = 0;
const context = {
    makeId: function() {
        seq += 1;
        return 'fav-id-' + seq;
    },
    t: function(key) {
        if (key === 'favorite_empty_preview') return '(empty)';
        return key;
    },
    getMessageSenderName: function(msg) {
        return msg.role === 'user' ? 'You' : (msg.speaker || 'Assistant');
    }
};
vm.createContext(context);
[
    'ensureMessageIdentity',
    'ensureConversationFavorites',
    'getMessageFavoriteId',
    'isMessageFavorited',
    'setMessageFavorited',
    'pruneConversationFavorites',
    'getFavoritePreviewText',
    'listConversationFavoriteEntries'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

seq = 0;
const conv = {
    messages: [
        { role: 'system', content: 'hidden' },
        { role: 'user', content: 'Hello there' },
        { role: 'assistant', content: '<p>Long reply with  <b>markup</b>  and extra spaces</p>' }
    ],
    favoriteMessageIds: ['gone', 'gone', '']
};

assert.equal(context.getMessageFavoriteId(conv.messages[1], 1), 'fav-id-1');
assert.equal(context.getMessageFavoriteId(conv.messages[2], 2), 'fav-id-2');
assert.deepEqual(context.pruneConversationFavorites(conv), []);
assert.equal(context.isMessageFavorited(conv, conv.messages[1], 1), false);

context.setMessageFavorited(conv, conv.messages[2], 2, true);
context.setMessageFavorited(conv, conv.messages[1], 1, true);
assert.deepEqual(conv.favoriteMessageIds, ['fav-id-2', 'fav-id-1']);
assert.equal(context.isMessageFavorited(conv, conv.messages[1], 1), true);

context.setMessageFavorited(conv, conv.messages[1], 1, true);
assert.deepEqual(conv.favoriteMessageIds, ['fav-id-2', 'fav-id-1']);

const preview = context.getFavoritePreviewText(conv.messages[2]);
assert.equal(preview, 'Long reply with markup and extra spaces');
assert.equal(context.getFavoritePreviewText({ content: '   ' }), '(empty)');

const listed = context.listConversationFavoriteEntries(conv);
assert.equal(listed.length, 2);
assert.equal(listed[0].id, 'fav-id-1');
assert.equal(listed[0].bubbleNo, 1);
assert.equal(listed[0].sender, 'You');
assert.equal(listed[1].id, 'fav-id-2');
assert.equal(listed[1].bubbleNo, 2);

conv.messages.splice(1, 1);
const pruned = context.pruneConversationFavorites(conv);
assert.deepEqual(pruned, ['fav-id-2']);
assert.equal(context.listConversationFavoriteEntries(conv).length, 1);

context.setMessageFavorited(conv, conv.messages[1], 1, false);
assert.deepEqual(conv.favoriteMessageIds, []);

assert.match(source, /id="favoritesManagerBtn"/);
assert.match(source, /id="favoritesManagerDialog"/);
assert.match(source, /class="msg-action-btn fav-btn msg-fav-btn/);
assert.match(extractFunction('buildMessageElement'), /renderFavoriteStarHtml/);
assert.match(extractFunction('renderMessages'), /buildMessageElement|renderMessageWindowSlice/);

console.log('message-favorites: all assertions passed');

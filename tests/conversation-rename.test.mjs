import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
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
    const brace = source.indexOf('{', start);
    let depth = 0;
    for (let i = brace; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error('Unclosed function ' + name);
}

const renders = [];
const context = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    state: { conversations: {} },
    console,
    Date,
    persistState: function() { renders.push('persist'); },
    renderConversationList: function() { renders.push('list'); },
    renderTopBar: function() { renders.push('top'); },
    t: function(key) {
        const table = {
            chat_with: '与 ',
            title_new_chat_match: '新对话',
            new_chat_title: '新对话'
        };
        return table[key] || key;
    }
};
vm.createContext(context);
vm.runInContext('var CONVERSATION_TITLE_MAX_LEN = 80;', context);
[
    'isPlaceholderConversationTitle',
    'getChatWithPrefixes',
    'isDefaultCharacterChatTitle',
    'isAutoManagedConversationTitle',
    'normalizeConversationTitle',
    'applyConversationTitle',
    'renameConversation'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.isPlaceholderConversationTitle('New Chat'), true);
assert.equal(context.isPlaceholderConversationTitle('新对话'), true);
assert.equal(context.isDefaultCharacterChatTitle('与 Ema 聊天', 'Ema'), false);
assert.equal(context.isDefaultCharacterChatTitle('与 Ema', 'Ema'), true);
assert.equal(context.isDefaultCharacterChatTitle('Chat with Ema', 'Ema'), true);

const managed = { title: '与 Ema', character: { name: 'Ema' } };
assert.equal(context.isAutoManagedConversationTitle(managed), true);
managed.titleCustom = true;
assert.equal(context.isAutoManagedConversationTitle(managed), false);

assert.equal(context.normalizeConversationTitle('  路线 A  \n'), '路线 A');
assert.equal(context.normalizeConversationTitle('   '), '');
assert.equal(context.normalizeConversationTitle('x'.repeat(90)).length, 80);

const conv = { id: 'c1', title: '与 Ema', character: { name: 'Ema' } };
context.state.conversations.c1 = conv;
assert.equal(context.renameConversation('c1', '   '), false);
assert.equal(conv.title, '与 Ema');
assert.equal(context.renameConversation('c1', '  路线A  '), true);
assert.equal(conv.title, '路线A');
assert.equal(conv.titleCustom, true);
assert.ok(renders.indexOf('persist') !== -1);
assert.ok(renders.indexOf('list') !== -1);
assert.ok(renders.indexOf('top') !== -1);
assert.equal(context.isAutoManagedConversationTitle(conv), false);

const placeholder = { title: '新对话', titleCustom: false };
assert.equal(context.isAutoManagedConversationTitle(placeholder), true);
const firstMessageTitle = { title: 'hello there', titleCustom: false };
assert.equal(context.isAutoManagedConversationTitle(firstMessageTitle), false);

assert.match(source, /isAutoManagedConversationTitle\(conv\) && isPlaceholderConversationTitle\(conv\.title\)/);
assert.match(source, /var canAutoTitle = isAutoManagedConversationTitle\(conv\) \|\| \(wasNew && !conv\.titleCustom\)/);
assert.match(source, /if \(isAutoManagedConversationTitle\(conv\)\) \{\s*conv\.title = t\('chat_with'\) \+ character\.name;/);
assert.match(source, /class="conv-rename-btn[^"]*opacity-0 group-hover:opacity-100/);
assert.doesNotMatch(source, /conv-rename-btn[^"]*opacity-80/);
assert.doesNotMatch(source, /conv-rename-btn[^"]*md:opacity-0/);
assert.match(source, /id="chatTitle"/);
assert.match(source, /function showGlassPrompt\(/);
assert.match(source, /id="appDialogInput"/);

console.log('conversation-rename: ok / all assertions passed');

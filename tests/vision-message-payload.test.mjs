/**
 * Vision payload helpers: user image_url materialization, Comfy exclusion,
 * empty-text image turns, strip/squash, and text-backend flattening.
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

assert.doesNotMatch(source, /id="showImpersonateBtn"/);
assert.doesNotMatch(extractFunction('defaultSettings'), /showImpersonateBtn/);
assert.match(source, /id="composerPlusBtn"/);
assert.match(source, /function sendMessage\(\)[\s\S]{0,800}pendingComposerImages/);
assert.match(source, /var finalMessages = applyUserImagesToApiMessages\(apiMessages, 4\)/);

const context = {
    t: function (key) {
        if (key === 'composer_image_source_user') return '图片';
        return key;
    }
};
vm.createContext(context);
[
    'normalizePromptRole',
    'getMessagePlainText',
    'messageContentHasVisibleText',
    'messageHasUserVisionImage',
    'getUserVisionAttachments',
    'buildMultimodalUserContent',
    'flattenMultimodalContentToText',
    'flattenMultimodalMessagesForTextBackend',
    'applyUserImagesToApiMessages',
    'squashConsecutiveSystemMessages',
    'stripInternalMessageMetadata'
].forEach(function (name) {
    vm.runInContext(extractFunction(name), context);
});

const tiny = 'data:image/png;base64,aaa';
const userAtt = { type: 'image', source: 'user', dataUrl: tiny, mime: 'image/jpeg' };
const comfyAtt = { type: 'image', source: 'comfyui', dataUrl: 'data:image/png;base64,bbb' };

assert.equal(context.messageHasUserVisionImage({ attachments: [userAtt] }), true);
assert.equal(context.messageHasUserVisionImage({ attachments: [comfyAtt] }), false);
assert.equal(context.getUserVisionAttachments({ attachments: [userAtt, comfyAtt] }).length, 1);

const parts = context.buildMultimodalUserContent('hello', [userAtt]);
assert.equal(parts[0].type, 'text');
assert.equal(parts[0].text, 'hello');
assert.equal(parts[1].type, 'image_url');
assert.equal(parts[1].image_url.url, tiny);

const imageOnly = context.buildMultimodalUserContent('', [userAtt]);
assert.equal(imageOnly[0].type, 'text');
assert.equal(imageOnly[0].text, ' ');
assert.equal(imageOnly[1].type, 'image_url');

const apiMessages = [
    { role: 'user', content: 'first', _userImages: [{ type: 'image', source: 'user', dataUrl: 'data:1' }] },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'second', _userImages: [{ type: 'image', source: 'user', dataUrl: 'data:2' }] },
    { role: 'user', content: 'third', _userImages: [
        { type: 'image', source: 'user', dataUrl: 'data:3a' },
        { type: 'image', source: 'user', dataUrl: 'data:3b' }
    ] },
    { role: 'user', content: 'fourth', _userImages: [{ type: 'image', source: 'user', dataUrl: 'data:4' }] }
];
const materialized = context.applyUserImagesToApiMessages(apiMessages, 4);
assert.equal(typeof materialized[0].content, 'string');
assert.equal(materialized[0].content, 'first');
assert.equal(Array.isArray(materialized[2].content), true);
assert.equal(materialized[3].content.filter(function (p) { return p.type === 'image_url'; }).length, 2);
assert.equal(materialized[4].content.filter(function (p) { return p.type === 'image_url'; }).length, 1);
assert.equal('_userImages' in materialized[4], false);

const stripped = context.stripInternalMessageMetadata([
    { role: 'user', content: imageOnly, _userImages: [userAtt] },
    { role: 'user', content: '   ' },
    { role: 'assistant', content: 'reply', _stSource: 'x' }
]);
assert.equal(stripped.length, 2);
assert.equal(Array.isArray(stripped[0].content), true);
assert.equal(stripped[0].content.some(function (p) { return p.type === 'image_url'; }), true);
assert.equal(stripped[1].content, 'reply');
assert.equal('_stSource' in stripped[1], false);

const squashed = context.squashConsecutiveSystemMessages([
    { role: 'system', content: 'A' },
    { role: 'system', content: 'B' },
    { role: 'user', content: imageOnly }
]);
assert.equal(squashed.length, 2);
assert.equal(squashed[0].content, 'A\n\nB');
assert.equal(Array.isArray(squashed[1].content), true);

const flattened = context.flattenMultimodalMessagesForTextBackend([
    { role: 'user', content: imageOnly },
    { role: 'assistant', content: 'ok' }
]);
assert.equal(typeof flattened[0].content, 'string');
assert.match(flattened[0].content, /图片/);
assert.equal(flattened[1].content, 'ok');

const liteSource = {
    conversations: {
        real: {
            messages: [{
                role: 'user',
                content: 'keep-me',
                attachments: [{ type: 'image', source: 'user', dataUrl: 'data:image/png;base64,' + 'A'.repeat(80) }]
            }]
        }
    }
};
const stripCtx = { isHeavyPersistedDataUrl: null, stripHeavyPersistedDataUrls: null };
vm.createContext(stripCtx);
vm.runInContext(extractFunction('isHeavyPersistedDataUrl'), stripCtx);
vm.runInContext(extractFunction('stripHeavyPersistedDataUrls'), stripCtx);
stripCtx.stripHeavyPersistedDataUrls(liteSource);
assert.equal(liteSource.conversations.real.messages[0].content, 'keep-me');
assert.equal(liteSource.conversations.real.messages[0].attachments[0].dataUrl, '');

console.log('vision-message-payload.test.mjs: ok');

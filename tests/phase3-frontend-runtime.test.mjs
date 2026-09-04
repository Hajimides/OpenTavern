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

const context = {
    URL,
    location: new URL('https://opentavern.local/index.html'),
    JSON,
    String,
    Math,
    Object,
    RegExp,
    escapeHtml: value => String(value || '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
};
vm.createContext(context);
['hashFrontendText', 'extractFrontendSource', 'extractFrontendNetworkDomains', 'stripFrontendRemoteResources', 'rewriteFrontendParentDocumentCompat', 'frontendRuntimeBootstrap', 'buildFrontendFrameDocument', 'isViewportFrontend']
    .forEach(name => vm.runInContext(extractFunction(name), context));

const frontend = '```html\n<!doctype html><html><head><script src="https://cdn.example.invalid/app.js"></script></head><body><h1 id="status">Ready</h1><script>parent.postMessage({secret: true}, "*")</script></body></html>\n```';
const extracted = context.extractFrontendSource(frontend);
assert.match(extracted, /<!doctype html>/i);
assert.deepEqual(context.extractFrontendNetworkDomains(extracted), ['cdn.example.invalid']);

const documentHtml = context.buildFrontendFrameDocument(extracted, 'otf-test-1');
assert.match(documentHtml, /Content-Security-Policy/);
assert.match(documentHtml, /connect-src 'none'/);
assert.doesNotMatch(documentHtml, /img-src data: blob: https:/);
assert.match(extractFunction('frontendRuntimeBootstrap'), /installHostChatOverlay/);
assert.match(extractFunction('frontendRuntimeBootstrap'), /__OT_HOST_DOCUMENT__/);
assert.match(documentHtml, /getChatMessages/);
assert.match(documentHtml, /<\/script><\/head>/);
assert.doesNotMatch(documentHtml, /cdn\.example\.invalid\/app\.js/);
assert.doesNotMatch(extractFunction('frontendRuntimeBootstrap'), /\}\)\(\);<\/script>/);

assert.match(source, /setAttribute\('sandbox', 'allow-scripts'\)/);
assert.match(source, /else \{\s*frame\.setAttribute\('sandbox', 'allow-scripts'\);\s*frame\.srcdoc/);
assert.match(source, /if \(entry\.runtimeLevel === 'L3'\)[\s\S]*?allow-scripts allow-same-origin/);
assert.match(source, /setAttribute\('referrerpolicy', 'no-referrer'\)/);
assert.match(source, /data-action="frontend-trust"/);
assert.match(source, /class="ot-frontend-trust-btn"/);
assert.doesNotMatch(source, /class="msg-action-btn ot-frontend-trust-btn"/);
assert.match(source, /\.ot-frontend-frame-placeholder \.ot-frontend-trust-btn[\s\S]*width:\s*100%/);
assert.match(source, /点下面按钮后才会在消息 iframe overlay 中显示状态栏和选项/);
assert.match(source, /window\.addEventListener\('message', handleFrontendRuntimeMessage\)/);
assert.match(source, /getVariables:function\(messageId\)/);
assert.match(source, /replaceMvuData:function\(value\)/);
assert.match(source, /eventOn:function\(name,callback\)/);
assert.match(source, /substitudeMacros:function\(text\)/);
assert.match(source, /window\.triggerSlash=function/);
assert.match(source, /window\.__OT_PARENT_DOCUMENT__/);
assert.match(source, /input\.write/);
assert.match(source, /media\.remote/);
assert.match(source, /function isViewportFrontend/);
assert.match(source, /setAttribute\('allow', 'fullscreen'\)/);
assert.match(extractFunction('frontendRuntimeBootstrap'), /patch:function\(ops\)/);
assert.match(extractFunction('frontendRuntimeBootstrap'), /id="send_textarea"/);
assert.match(extractFunction('frontendRuntimeBootstrap'), /id="send_but"/);
assert.match(extractFunction('frontendRuntimeBootstrap'), /canonicalEvent/);
assert.match(extractFunction('handleFrontendRpc'), /case 'patchMvuData'/);
assert.match(extractFunction('handleFrontendRuntimeData'), /entry\.viewportFrontend/);

assert.equal(context.isViewportFrontend('<style>body{min-height:100vh}.topbar{position:fixed;top:0}.btm-nav{position:fixed;bottom:0}.page.active{height:calc(100vh - 114px)}</style>'), true);
assert.equal(context.isViewportFrontend('<div class="status-bar">hp 3</div>'), false);

const rewritten = context.rewriteFrontendParentDocumentCompat(
    "const input = window.parent.document.querySelector('#send_textarea'); parent.document.getElementById('send_textarea'); window.top.document.getElementById('chat'); top.document.querySelector('.mes_text');"
);
assert.match(rewritten, /window\.__OT_PARENT_DOCUMENT__\.querySelector/);
assert.match(rewritten, /window\.__OT_PARENT_DOCUMENT__\.getElementById/);
assert.doesNotMatch(rewritten, /window\.parent\.document/);
assert.match(rewritten, /window\.__OT_HOST_DOCUMENT__\.getElementById\('chat'\)/);
assert.match(rewritten, /window\.__OT_HOST_DOCUMENT__\.querySelector\('\.mes_text'\)/);
assert.doesNotMatch(rewritten, /window\.top/);

const mediaDoc = context.buildFrontendFrameDocument(
    '<!doctype html><html><head><style>@import url("https://fonts.googleapis.com/css2?family=Inter");</style></head><body><img src="https://cdn.example.invalid/hero.png"></body></html>',
    'otf-media',
    'message-1',
    {},
    null,
    null,
    { 'media.remote': true }
);
assert.match(mediaDoc, /img-src data: blob: https:/);
assert.match(mediaDoc, /font-src data: https:/);
assert.match(mediaDoc, /style-src 'unsafe-inline' https:/);
assert.match(mediaDoc, /connect-src 'none'/);
assert.match(mediaDoc, /@import url\("https:\/\/fonts\.googleapis\.com/);
assert.match(mediaDoc, /https:\/\/cdn\.example\.invalid\/hero\.png/);

const blockedMediaDoc = context.buildFrontendFrameDocument(
    '<!doctype html><html><head><style>@import url("https://fonts.googleapis.com/css2?family=Inter");.bg{background:url("https://cdn.example.invalid/bg.png")}</style></head><body><img src="https://cdn.example.invalid/hero.png"></body></html>',
    'otf-media-off',
    'message-1',
    {},
    null,
    null,
    {}
);
assert.doesNotMatch(blockedMediaDoc, /img-src data: blob: https:/);
assert.doesNotMatch(blockedMediaDoc, /font-src data: https:/);
assert.doesNotMatch(blockedMediaDoc, /@import url\("https:\/\/fonts\.googleapis\.com/);
assert.match(blockedMediaDoc, /background:none/);

assert.deepEqual(
    context.extractFrontendNetworkDomains("var DEF_BASE='https://pub-example.r2.dev/a.png'; @import url('https://fonts.googleapis.com/css2');"),
    ['fonts.googleapis.com', 'pub-example.r2.dev']
);

console.log('phase3-frontend-runtime: all assertions passed');

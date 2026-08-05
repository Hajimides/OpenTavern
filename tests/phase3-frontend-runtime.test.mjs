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
['hashFrontendText', 'extractFrontendSource', 'extractFrontendNetworkDomains', 'stripFrontendRemoteResources', 'frontendRuntimeBootstrap', 'buildFrontendFrameDocument']
    .forEach(name => vm.runInContext(extractFunction(name), context));

const frontend = '```html\n<!doctype html><html><head><script src="https://cdn.example.invalid/app.js"></script></head><body><h1 id="status">Ready</h1><script>parent.postMessage({secret: true}, "*")</script></body></html>\n```';
const extracted = context.extractFrontendSource(frontend);
assert.match(extracted, /<!doctype html>/i);
assert.deepEqual(context.extractFrontendNetworkDomains(extracted), ['cdn.example.invalid']);

const documentHtml = context.buildFrontendFrameDocument(extracted, 'otf-test-1');
assert.match(documentHtml, /Content-Security-Policy/);
assert.match(documentHtml, /connect-src 'none'/);
assert.match(documentHtml, /getChatMessages/);
assert.match(documentHtml, /<\/script><\/head>/);
assert.doesNotMatch(documentHtml, /cdn\.example\.invalid\/app\.js/);
assert.doesNotMatch(extractFunction('frontendRuntimeBootstrap'), /\}\)\(\);<\/script>/);

assert.match(source, /setAttribute\('sandbox', 'allow-scripts'\)/);
assert.match(source, /else \{\s*frame\.setAttribute\('sandbox', 'allow-scripts'\);\s*frame\.srcdoc/);
assert.match(source, /if \(entry\.runtimeLevel === 'L3'\)[\s\S]*?allow-scripts allow-same-origin/);
assert.match(source, /setAttribute\('referrerpolicy', 'no-referrer'\)/);
assert.match(source, /data-action="frontend-trust"/);
assert.match(source, /window\.addEventListener\('message', handleFrontendRuntimeMessage\)/);
assert.match(source, /getVariables:function\(messageId\)/);
assert.match(source, /replaceMvuData:function\(value\)/);
assert.match(source, /eventOn:function\(name,callback\)/);
assert.match(source, /substitudeMacros:function\(text\)/);

console.log('phase3-frontend-runtime: all assertions passed');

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

function extractPngChara(buf) {
    let i = 8;
    let found = null;
    while (i < buf.length) {
        const len = buf.readUInt32BE(i);
        const type = buf.slice(i + 4, i + 8).toString('ascii');
        const data = buf.slice(i + 8, i + 8 + len);
        if (type === 'tEXt') {
            const z = data.indexOf(0);
            const key = data.slice(0, Math.max(0, z)).toString();
            if (key === 'ccv3' || key === 'chara') {
                const json = JSON.parse(Buffer.from(data.slice(z + 1).toString('ascii'), 'base64').toString('utf8'));
                if (key === 'ccv3' || !found) found = json;
            }
        }
        i += 12 + len;
        if (type === 'IEND') break;
    }
    return found;
}

const context = { String, JSON, Math, Object, RegExp };
vm.createContext(context);
['isViewportFrontend', 'frontendNeedsHostComposerBridge'].forEach(name => {
    vm.runInContext(extractFunction(name), context);
});

const sample = '<style>body{min-height:100vh}.topbar{position:fixed;top:0;height:52px}.btm-nav{position:fixed;bottom:0}.page.active{height:calc(100vh - 114px)}</style>';
assert.equal(context.isViewportFrontend(sample), true);
assert.equal(context.frontendNeedsHostComposerBridge('function sendToAI(){ document.querySelector("#send_textarea"); Mvu.patch([]); getAllVariables(); }'), true);
assert.equal(context.isViewportFrontend('<p>hello</p>'), false);

const pngPath = path.join(root, 'Cos_1.png');
if (fs.existsSync(pngPath)) {
    const card = extractPngChara(fs.readFileSync(pngPath));
    const data = card.data || card;
    const regex = (data.extensions && data.extensions.regex_scripts) || [];
    const html = String((regex.find(s => String(s.replaceString || '').length > 10000) || {}).replaceString || '');
    assert.ok(html.length > 10000, 'Cos card frontend missing');
    assert.equal(context.isViewportFrontend(html), true);
    assert.equal(context.frontendNeedsHostComposerBridge(html), true);
}

assert.match(source, /ot-frontend-frame-viewport/);
assert.match(source, /启用完整卡功能/);
assert.match(source, /Math\.min\(900/);
assert.match(source, /entry\.viewportFrontend/);
assert.match(source, /allow="fullscreen"|allow', 'fullscreen'/);

console.log('cos-viewport-frontend: all assertions passed');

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
    console,
    JSON,
    Number,
    String,
    Object,
    Array,
    Event: function Event(type) { this.type = type; this.bubbles = true; },
    document: {
        getElementById: () => context.input
    },
    input: {
        value: '',
        focus() { context.focused = true; },
        dispatchEvent() { context.dispatched = true; }
    },
    focused: false,
    dispatched: false,
    sent: false,
    sendMessage() { context.sent = true; },
    hasFrontendCapability: (entry, name) => !!(entry && entry.capabilities && entry.capabilities[name])
};
vm.createContext(context);
['getFrontendComposerInput', 'applyFrontendComposerText', 'runFrontendTriggerSlash'].forEach(name => {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.applyFrontendComposerText('去机场', 'set'), '去机场');
assert.equal(context.input.value, '去机场');
assert.equal(context.dispatched, true);
assert.equal(context.applyFrontendComposerText('再买杯咖啡', 'append'), '去机场\n再买杯咖啡');

context.input.value = '';
context.sent = false;
const entry = { capabilities: { 'input.write': true } };
assert.equal(context.runFrontendTriggerSlash(entry, '/send Excuse me?|/trigger'), true);
assert.equal(context.input.value, 'Excuse me?');
assert.equal(context.sent, false, 'generate.trigger off must not auto-send');

entry.capabilities['generate.trigger'] = true;
assert.equal(context.runFrontendTriggerSlash(entry, '/send 帮她找行李|/trigger'), true);
assert.equal(context.input.value, '帮她找行李');
assert.equal(context.sent, true);

assert.match(source, /function rewriteFrontendParentDocumentCompat/);
assert.match(source, /function applyMvuJsonPatchToMvuData/);
assert.match(source, /media\.remote/);
assert.match(source, /已降级为安全模式/);
assert.match(source, /listFrontendVendorBaseCandidates/);
assert.match(extractFunction('handleFrontendRpc'), /case 'setInputText'/);
assert.match(extractFunction('handleFrontendRpc'), /case 'triggerSlash'/);
assert.match(extractFunction('handleFrontendRpc'), /case 'patchMvuData'/);
assert.match(extractFunction('loadFrontendPinnedHostScriptsFromBase'), /redirect: 'follow'/);

const vendorContext = {
    URL,
    location: new URL('https://opentavern.pages.dev/index.html'),
    window: {},
    Object
};
vm.createContext(vendorContext);
vm.runInContext(extractFunction('listFrontendVendorBaseCandidates'), vendorContext);
const bases = vendorContext.listFrontendVendorBaseCandidates().map(url => url.href);
assert.ok(bases.includes('https://opentavern.pages.dev/vendor/'));
assert.ok(bases.includes('https://opentavern.pages.dev/mobile/vendor/'));

const pinContext = {
    Object,
    String,
    Array,
    JSON,
    TextEncoder,
    FRONTEND_L2_MAX_CARD_SCRIPTS: 32,
    FRONTEND_L2_MAX_MODULE_BYTES: 3 * 1024 * 1024,
    FRONTEND_L2_MAX_CARD_SCRIPT_BYTES: 8 * 1024 * 1024,
    FRONTEND_L2_MAX_TOTAL_BYTES: 8 * 1024 * 1024,
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value)
};
vm.createContext(pinContext);
['tavernHelperScriptHasRemoteImport', 'isHostProtocolTavernHelperScript', 'isHostDocumentMounterTavernHelperScript', 'isMessageDomInjectorTavernHelperScript', 'tavernHelperScriptDedupeKey', 'getCharacterTavernHelperScriptRecords', 'frontendScriptByteLength', 'formatFrontendMib', 'selectFrontendPinnedCardScripts', 'getFrontendPinnedCardScripts'].forEach(name => {
    vm.runInContext(extractFunction(name), pinContext);
});
const londonLike = {
    extensions: {
        tavern_helper: {
            scripts: [{
                type: 'script',
                enabled: false,
                name: 'MVUbeta',
                content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js'"
            }]
        }
    }
};
assert.equal(pinContext.getFrontendPinnedCardScripts(londonLike).length, 0, 'disabled MagVarUpdate must not force L2');

const enabledMvu = {
    extensions: {
        tavern_helper: {
            scripts: [{
                type: 'script',
                enabled: true,
                name: 'MVU 变量系统',
                content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js'"
            }]
        }
    }
};
assert.equal(pinContext.getFrontendPinnedCardScripts(enabledMvu).length, 0, 'host MagVarUpdate must not pin into the message iframe');

const compactMvu = {
    extensions: {
        tavern_helper: {
            scripts: [{
                type: 'script',
                enabled: true,
                name: 'MVU',
                content: "import'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';"
            }]
        }
    }
};
assert.equal(pinContext.getFrontendPinnedCardScripts(compactMvu).length, 0, 'compact MagVarUpdate import must stay on the host adapter');

console.log('sgw-frontend-compat: all assertions passed');

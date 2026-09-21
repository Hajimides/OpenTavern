import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const mainActivitySource = fs.readFileSync(
    path.join(root, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'hajimides', 'opentavern', 'MainActivity.java'),
    'utf8'
);
const nativeBridgeSource = fs.readFileSync(
    path.join(root, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'hajimides', 'opentavern', 'OtAndroidBridge.java'),
    'utf8'
);
const androidBootstrapSource = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'ot-android-bootstrap.js'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const sentEvents = [];
const hostEvents = [];
const conversation = {
    id: 'security-chat',
    messages: [
        { id: 'u1', role: 'user' },
        { id: 'a1', role: 'assistant' }
    ]
};
const context = {
    Object,
    String,
    JSON,
    frontendMountedFrames: Object.create(null),
    frontendFrameSources: Object.create(null),
    frontendVariableWriters: Object.create(null),
    cloneJsonData: value => JSON.parse(JSON.stringify(value)),
    document: { dispatchEvent: event => hostEvents.push(event) },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init.detail; },
    getFrontendRpcContext: () => ({ conv: conversation, character: null }),
    getFrontendRpcMessage: entry => conversation.messages.find(message => message.id === entry.messageId) || null,
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value),
    replaceMvuDataForMessage: (conv, messageId, value) => {
        context.lastWrite = { conv, messageId, value };
        return true;
    }
};
vm.createContext(context);

const capabilityStart = source.indexOf('var frontendRpcCapabilityMap =');
const capabilityEnd = source.indexOf('function createFrontendCapabilitySet', capabilityStart);
assert.notEqual(capabilityStart, -1, 'Missing frontend RPC capability map');
assert.notEqual(capabilityEnd, -1, 'Missing frontend capability declaration boundary');
vm.runInContext(source.slice(capabilityStart, capabilityEnd), context);

[
    'createFrontendCapabilitySet',
    'getFrontendRpcCapabilities',
    'hasFrontendCapability',
    'assertFrontendRpcCapability',
    'normalizeFrontendEventName',
    'postFrontendMessage',
    'emitFrontendLocalEvent',
    'getFrontendVariableWriteTarget',
    'replaceFrontendCurrentMessageVariables'
].forEach(name => vm.runInContext(extractFunction(name), context));

const rpcCases = Array.from(extractFunction('handleFrontendRpc').matchAll(/case '([^']+)'/g), match => match[1]).sort();
const mappedMethods = Object.keys(context.frontendRpcCapabilityMap).sort();
assert.deepEqual(rpcCases, mappedMethods, 'Every safe RPC switch case must have a capability mapping');

const readOnlyCapabilities = context.createFrontendCapabilitySet(false);
const writableCapabilities = context.createFrontendCapabilitySet(true);
assert.equal(readOnlyCapabilities['chat.read'], true);
assert.equal(readOnlyCapabilities['variables.write.current'], undefined);
assert.equal(writableCapabilities['variables.write.current'], true);
assert.doesNotThrow(() => context.assertFrontendRpcCapability({ capabilities: readOnlyCapabilities }, 'getChatMessages'));
assert.throws(
    () => context.assertFrontendRpcCapability({ capabilities: readOnlyCapabilities }, 'replaceVariables'),
    /variables\.write\.current/
);
assert.throws(
    () => context.assertFrontendRpcCapability({ capabilities: writableCapabilities }, 'unknownMethod'),
    /not available in safe mode/
);

const localEntry = {
    token: 'frame-1',
    eventSubscriptions: { CARD_READY: true }
};
context.frontendMountedFrames[localEntry.token] = {
    contentWindow: { postMessage: payload => sentEvents.push(payload) }
};
assert.equal(context.emitFrontendLocalEvent(localEntry, 'CARD_READY', { ok: true }), true);
assert.equal(sentEvents.length, 1);
assert.equal(sentEvents[0].token, localEntry.token);
assert.equal(sentEvents[0].event, 'CARD_READY');
assert.equal(hostEvents.length, 0, 'Card eventEmit must not dispatch on the host document');
assert.equal(context.emitFrontendLocalEvent(localEntry, 'NOT_SUBSCRIBED', {}), false);

const writer = { token: 'frame-1', trustKey: 'card-a', messageId: 'a1' };
assert.equal(context.replaceFrontendCurrentMessageVariables(writer, { stat_data: { hp: 2 } }), true);
assert.equal(context.lastWrite.messageId, 'a1');
assert.equal(context.replaceFrontendCurrentMessageVariables(writer, { stat_data: { hp: 3 } }), true);
assert.throws(
    () => context.replaceFrontendCurrentMessageVariables({ token: 'frame-2', trustKey: 'card-b', messageId: 'a1' }, { stat_data: {} }),
    /another card writer/
);
assert.throws(
    () => context.replaceFrontendCurrentMessageVariables({ token: 'frame-3', trustKey: 'card-a', messageId: 'u1' }, { stat_data: {} }),
    /current assistant message/
);

assert.doesNotMatch(source, /安全模式只开放 sandbox iframe 和只读 RPC/);
assert.match(source, /appDialogCheckbox/);
assert.match(source, /额外允许修改承载该前端的当前 assistant 消息 MVU 变量/);
assert.doesNotMatch(mainActivitySource, /addJavascriptInterface/);
assert.match(mainActivitySource, /WebViewCompat\.addWebMessageListener/);
assert.match(mainActivitySource, /Collections\.singleton\(APP_ORIGIN\)/);
assert.match(mainActivitySource, /!isMainFrame/);
assert.match(mainActivitySource, /removeJavascriptInterface\("CapacitorCookiesAndroidInterface"\)/);
assert.match(mainActivitySource, /removeJavascriptInterface\("CapacitorHttpAndroidInterface"\)/);
assert.match(mainActivitySource, /removeJavascriptInterface\("androidBridge"\)/);
assert.match(mainActivitySource, /reloadAfterBridgeHardening\(\)/);
assert.match(mainActivitySource, /webView\.stopLoading\(\)/);
assert.match(mainActivitySource, /webView\.loadUrl\(url\)/);
assert.match(mainActivitySource, /APP_ORIGIN/);
assert.doesNotMatch(mainActivitySource, /webView\.post\(webView::reload\)/);
assert.doesNotMatch(nativeBridgeSource, /@JavascriptInterface/);
assert.match(nativeBridgeSource, /ACTION_CREATE_DOCUMENT/);
assert.match(nativeBridgeSource, /void finishExport\(/);
assert.match(mainActivitySource, /Native bridge request rejected/);
assert.match(mainActivitySource, /port == 443/);
assert.match(androidBootstrapSource, /window\.OpenTavernNativeTransport/);
assert.match(androidBootstrapSource, /window\.OpenTavernNative = Object\.freeze/);
assert.match(androidBootstrapSource, /timeoutMsForAction/);

const transportCalls = [];
const transport = {
    onmessage: null,
    postMessage(raw) {
        const request = JSON.parse(raw);
        transportCalls.push(request);
        const result = request.action === 'beginExport' ? 'export-1' : true;
        this.onmessage({ data: JSON.stringify({ id: request.id, ok: true, result }) });
    }
};
const bootstrapWindow = { OpenTavernNativeTransport: transport };
const bootstrapContext = {
    window: bootstrapWindow,
    location: new URL('https://localhost/index.html'),
    URL,
    Promise,
    Object,
    JSON,
    String,
    Error,
    setTimeout,
    clearTimeout,
    console: { info() {}, warn() {} },
    localStorage: { setItem() {} }
};
vm.createContext(bootstrapContext);
vm.runInContext(androidBootstrapSource, bootstrapContext);
assert.equal(await bootstrapWindow.OpenTavernNative.beginExport('chat.json', 'application/json'), 'export-1');
assert.equal(await bootstrapWindow.OpenTavernNative.appendExportChunk('export-1', 'e30='), true);
assert.equal(await bootstrapWindow.OpenTavernNative.finishExport('export-1'), true);
assert.equal(await bootstrapWindow.OpenTavernNative.cancelExport('export-1'), true);
assert.deepEqual(transportCalls.map(call => call.action), [
    'beginExport',
    'appendExportChunk',
    'finishExport',
    'cancelExport'
]);

console.log('phase0-runtime-security: all assertions passed');

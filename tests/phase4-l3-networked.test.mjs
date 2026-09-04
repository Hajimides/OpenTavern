import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const runtimeHtml = fs.readFileSync(path.join(root, 'l3-runtime', 'index.html'), 'utf8');
const runtimeSource = fs.readFileSync(path.join(root, 'l3-runtime', 'runtime.js'), 'utf8');
const runtimeConfig = fs.readFileSync(path.join(root, 'l3-runtime', 'config.js'), 'utf8');
const runtimeHeaders = fs.readFileSync(path.join(root, 'l3-runtime', '_headers'), 'utf8');
const syncSource = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'sync-www.mjs'), 'utf8');
const androidBootstrap = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'ot-android-bootstrap.js'), 'utf8');

function extractFunction(name) {
    const marker = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
    const match = marker.exec(source);
    assert.ok(match, 'Missing function ' + name);
    const rest = source.slice(match.index + match[0].length);
    const next = /\n(?:(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(|window\.OpenTavernRuntimeDiagnostics\s*=)/.exec(rest);
    assert.ok(next, 'Missing boundary after function ' + name);
    return source.slice(match.index, match.index + match[0].length + next.index).trim();
}

const platformContext = {
    URL,
    String,
    Object,
    Array,
    RegExp,
    window: { __OT_L3_RUNTIME_URL__: 'https://runtime.example/' },
    navigator: { userAgent: 'Desktop Chrome' },
    document: { querySelector: () => null },
    location: new URL('https://app.example/index.html'),
    normalizeFrontendPinnedUrl: value => value
};
vm.createContext(platformContext);
['isFrontendL3PlatformAllowed', 'isFrontendLoopbackHost', 'getConfiguredFrontendL3RuntimeUrl', 'collectFrontendL3TargetOrigins']
    .forEach(name => vm.runInContext(extractFunction(name), platformContext));
assert.equal(platformContext.getConfiguredFrontendL3RuntimeUrl().origin, 'https://runtime.example');
platformContext.window.__OT_L3_RUNTIME_URL__ = 'https://app.example/l3-runtime/';
assert.throws(() => platformContext.getConfiguredFrontendL3RuntimeUrl(), /不同的标准 HTTPS origin/);
platformContext.window.__OT_L3_RUNTIME_URL__ = 'http://runtime.example/';
assert.throws(() => platformContext.getConfiguredFrontendL3RuntimeUrl(), /不同的标准 HTTPS origin/);
platformContext.window.__OT_L3_RUNTIME_URL__ = 'https://runtime.example/';
platformContext.navigator.userAgent = 'Android WebView';
assert.equal(platformContext.isFrontendL3PlatformAllowed(), false);
platformContext.navigator.userAgent = 'Desktop Chrome';
platformContext.window.OpenTavernNativeTransport = {};
assert.equal(platformContext.isFrontendL3PlatformAllowed(), false);
delete platformContext.window.OpenTavernNativeTransport;

const targets = platformContext.collectFrontendL3TargetOrigins({
    source: '<script>fetch("https://api.example/v1?q=secret")</script>',
    pinnedCardScripts: [{ source: 'const socket = "https://events.example/stream";' }]
});
assert.deepEqual(Array.from(targets), ['https://api.example', 'https://events.example']);

const authContext = {
    window: { crypto: crypto.webcrypto },
    TextEncoder,
    Uint8Array,
    Array,
    Object,
    JSON,
    String,
    FRONTEND_L1_ABI_VERSION: 'opentavern-l1-bundled-compat@1',
    FRONTEND_L2_ABI_VERSION: 'opentavern-l2-pinned-thirdparty@2',
    FRONTEND_L3_ABI_VERSION: 'opentavern-l3-networked@1',
    FRONTEND_L1_DEPENDENCIES: [],
    FRONTEND_L2_HOST_GLOBALS: [],
    loadFrontendBundledCompatSources: async () => ({ scripts: [] }),
    loadFrontendL2HostGlobalSources: async () => ({ scripts: [] })
};
vm.createContext(authContext);
['canonicalizeFrontendAuthorizationValue', 'sha256FrontendBytes', 'sha256FrontendText', 'createFrontendAuthorization']
    .forEach(name => vm.runInContext(extractFunction(name), authContext));
const entry = { source: '<html></html>', pinnedCardScripts: [{ id: 'script', source: 'export default 1' }] };
const closure = { modules: [{ url: 'https://cdn.example/a.js', bytes: 16, sha256: 'a'.repeat(64) }] };
const policy = {
    runtimeUrl: 'https://runtime.example/',
    runtimeOrigin: 'https://runtime.example',
    targets: ['https://api.example'],
    quota: { maxRequests: 50, maxRequestBytes: 262144, maxResponseBytes: 1048576, maxTotalResponseBytes: 8388608, requestTimeoutMs: 12000 }
};
const authA = await authContext.createFrontendAuthorization(entry, { 'runtime.networked': true }, true, closure, policy);
assert.equal(authA.manifest.runtime.level, 'L3');
assert.equal(authA.manifest.runtime.abiVersion, 'opentavern-l3-networked@1');
assert.deepEqual(Array.from(authA.manifest.network.targets), ['https://api.example']);
assert.match(authA.authKey, /^[a-f0-9]{64}$/);
const authB = await authContext.createFrontendAuthorization(entry, { 'runtime.networked': true }, true, closure, { ...policy, targets: ['https://other.example'] });
assert.notEqual(authA.authKey, authB.authKey, 'Changing an outbound target must invalidate authorization');
const authC = await authContext.createFrontendAuthorization(entry, { 'runtime.networked': true, 'chat.read': true }, true, closure, policy);
assert.notEqual(authA.authKey, authC.authKey, 'Changing data capabilities must invalidate authorization');

const frameContext = {
    JSON,
    String,
    Object,
    Array,
    RegExp,
    URL,
    escapeHtml: value => String(value),
    normalizeMvuData: value => value
};
vm.createContext(frameContext);
['stripFrontendRemoteResources', 'rewriteFrontendParentDocumentCompat', 'frontendRuntimeBootstrap', 'frontendL3NetworkBootstrap', 'escapeFrontendInlineScript', 'frontendPinnedRuntimeScripts', 'buildFrontendFrameDocument']
    .forEach(name => vm.runInContext(extractFunction(name), frameContext));
const generatedL3Document = frameContext.buildFrontendFrameDocument('<!doctype html><html><head></head><body></body></html>', 'otf-' + 'a'.repeat(32), 'message-1', {}, null, null, { 'runtime.networked': true }, policy);
assert.match(generatedL3Document, /data-ot-l3-network/);
assert.match(generatedL3Document, /connect-src 'none'/);
for (const scriptMatch of generatedL3Document.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    new vm.Script(scriptMatch[1]);
}

assert.match(runtimeHtml, /connect-src 'self' https:/);
assert.match(runtimeHtml, /frame-src 'self'/);
assert.match(runtimeHeaders, /Permissions-Policy: camera=\(\), microphone=\(\)/);
assert.match(runtimeConfig, /allowedParentOrigins/);
assert.match(runtimeSource, /event\.source !== parentWindow/);
assert.match(runtimeSource, /allowedParents\.has\(event\.origin\)/);
assert.match(runtimeSource, /childFrame\.setAttribute\('sandbox', 'allow-scripts'\)/);
assert.doesNotMatch(runtimeSource, /childFrame\.setAttribute\('sandbox', '[^']*allow-same-origin/);
assert.match(runtimeSource, /credentials: 'omit'/);
assert.match(runtimeSource, /redirect: 'error'/);
assert.match(runtimeSource, /authorization\|cookie\|host\|origin\|referer\|proxy-\|sec-/);
assert.match(runtimeSource, /Session request quota exceeded/);
assert.match(runtimeSource, /Session response quota exceeded/);
assert.match(runtimeSource, /readLimitedResponseBody/);
assert.match(runtimeSource, /response\.body\.getReader/);
assert.match(runtimeSource, /safeAuditPath/);
assert.match(runtimeSource, /request\.body|data\.body/);
assert.doesNotMatch(syncSource, /l3-runtime/);
assert.doesNotMatch(androidBootstrap, /__OT_L3_RUNTIME/);

assert.match(source, /id: 'networkedThirdParty',[\s\S]*?checked: false/);
assert.match(source, /Android\/WebView 最高只允许 L2/);
assert.match(source, /至少选择一个出站站点/);
assert.match(source, /FRONTEND_L3_AUDIT_STORAGE_KEY/);
assert.match(source, /new MessageChannel\(\)/);
assert.match(source, /runtimeLevel === 'L3'[\s\S]*?allow-scripts allow-same-origin/);
assert.match(source, /frontendL3NetworkBootstrap/);
assert.match(source, /connect-src \\'none\\'/);
assert.match(source, /navigate-to \\'none\\'/);
assert.match(source, /meta name="opentavern-l3-runtime" content="https:\/\/opentavern-l3\.pages\.dev\/"/);
assert.match(fs.readFileSync(path.join(root, 'l3-runtime', 'wrangler.toml'), 'utf8'), /name = "opentavern-l3"/);
assert.match(runtimeConfig, /https:\/\/opentavern\.pages\.dev/);

console.log('phase4-l3-networked: all assertions passed');

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const syncSource = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'sync-www.mjs'), 'utf8');
const androidBootstrap = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'ot-android-bootstrap.js'), 'utf8');
const lexerPath = path.join(root, 'mobile', 'vendor', 'es-module-lexer.js');
const lexerBytes = fs.readFileSync(lexerPath);
assert.equal(lexerBytes.length, 20560);
assert.equal(crypto.createHash('sha256').update(lexerBytes).digest('hex'), '11c73b8379b531f2b77ffd89c75ca720ecf7059ab15bdc71da66ee22f3fc9ae7');
assert.match(fs.readFileSync(path.join(root, 'mobile', 'vendor', 'LICENSE.es-module-lexer.txt'), 'utf8'), /MIT License/);
assert.match(syncSource, /BUNDLED_HOST_TOOLS/);
assert.match(syncSource, /LICENSE\.es-module-lexer\.txt/);
assert.match(androidBootstrap, /__OT_L2_LEXER_URL__ = '\.\/vendor\/es-module-lexer\.js'/);
const moduleLexer = await import('data:text/javascript;base64,' + lexerBytes.toString('base64'));
await moduleLexer.init;

function extractFunction(name) {
    const marker = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
    const match = marker.exec(source);
    assert.ok(match, 'Missing function ' + name);
    const rest = source.slice(match.index + match[0].length);
    const next = /\n(?:(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(|window\.OpenTavernRuntimeDiagnostics\s*=)/.exec(rest);
    assert.ok(next, 'Missing boundary after function ' + name);
    return source.slice(match.index, match.index + match[0].length + next.index).trim();
}

const moduleContext = {
    URL,
    String,
    Object,
    Array,
    Math,
    TextEncoder,
    FRONTEND_L2_ABI_VERSION: 'opentavern-l2-pinned-thirdparty@2',
    FRONTEND_L2_MAX_MODULES: 48,
    FRONTEND_L2_MAX_TOTAL_BYTES: 4 * 1024 * 1024,
    loadFrontendModuleLexer: async () => moduleLexer,
    collectFrontendInlineModuleSources: () => [],
    collectFrontendRemoteScriptDeclarations: () => []
};
vm.createContext(moduleContext);
[
    'getFrontendL2HostBootstrapScripts',
    'scanFrontendModuleSpecifiers',
    'normalizeFrontendPinnedUrl',
    'rewriteFrontendModuleSpecifiers',
    'downloadFrontendPinnedClosure'
].forEach(name => vm.runInContext(extractFunction(name), moduleContext));
// Unit test pins synthetic modules only; skip MagVarUpdate/zod host bootstrap roots.
moduleContext.getFrontendL2HostBootstrapScripts = () => [];

const scanSource = `
// import('https://ignored.example/comment.js')
const text = "import('https://ignored.example/string.js')";
import value from './dep.js';
export { named } from "https://cdn.example/export.js";
const lazy = import('https://cdn.example/lazy.js');
console.log(import.meta.url);
`;
const scanned = await moduleContext.scanFrontendModuleSpecifiers(scanSource);
assert.deepEqual(Array.from(scanned, row => row.value), [
    './dep.js',
    'https://cdn.example/export.js',
    'https://cdn.example/lazy.js'
]);
await assert.rejects(() => moduleContext.scanFrontendModuleSpecifiers('import(variableName)'), /动态表达式/);
assert.throws(() => moduleContext.normalizeFrontendPinnedUrl('http://cdn.example/a.js'), /HTTPS/);
assert.throws(() => moduleContext.normalizeFrontendPinnedUrl('https://localhost/a.js'), /非公共主机名/);
assert.throws(() => moduleContext.normalizeFrontendPinnedUrl('https://127.0.0.1/a.js'), /非公共主机名/);
assert.throws(() => moduleContext.normalizeFrontendPinnedUrl('https://cdn.example:8443/a.js'), /标准端口/);
assert.throws(() => moduleContext.normalizeFrontendPinnedUrl('bare-package', 'https://cdn.example/root.js'), /模块根/);

const moduleSources = new Map([
    ['https://cdn.example/root.js', `import value from './dep.js'; export { named } from './export.js';`],
    ['https://cdn.example/dep.js', `export default import('https://cdn.example/lazy.js');`],
    ['https://cdn.example/export.js', `export const named = 1;`],
    ['https://cdn.example/lazy.js', `export default 2;`]
]);
moduleContext.fetchFrontendPinnedModule = async url => {
    const text = moduleSources.get(url);
    assert.notEqual(text, undefined, 'Unexpected closure URL ' + url);
    return {
        url,
        source: text,
        bytes: new TextEncoder().encode(text).byteLength,
        sha256: crypto.createHash('sha256').update(text).digest('hex'),
        cached: false
    };
};
const closure = await moduleContext.downloadFrontendPinnedClosure({
    source: '',
    pinnedCardScripts: [{ id: 'card-script', name: 'Card script', source: `import 'https://cdn.example/root.js';` }]
});
assert.equal(closure.modules.length, 4);
assert.deepEqual(Array.from(closure.modules, row => row.url), [
    'https://cdn.example/dep.js',
    'https://cdn.example/export.js',
    'https://cdn.example/lazy.js',
    'https://cdn.example/root.js'
]);
assert.match(closure.modules.find(row => row.url.endsWith('/root.js')).source, /https:\/\/cdn\.example\/dep\.js/);
assert.match(closure.cardScripts[0].source, /https:\/\/cdn\.example\/root\.js/);

const frameContext = {
    URL,
    location: new URL('https://opentavern.local/index.html'),
    JSON,
    String,
    Math,
    Object,
    RegExp,
    escapeHtml: value => String(value),
    normalizeMvuData: value => value
};
vm.createContext(frameContext);
[
    'stripFrontendRemoteResources',
    'rewriteFrontendParentDocumentCompat',
    'frontendRuntimeBootstrap',
    'escapeFrontendInlineScript',
    'frontendPinnedRuntimeScripts',
    'buildFrontendFrameDocument'
].forEach(name => vm.runInContext(extractFunction(name), frameContext));
const pinnedRuntime = {
    modules: [{
        url: 'https://cdn.example/root.js',
        source: 'globalThis.pinnedDependencyLoaded=true; export default true;'
    }],
    roots: [],
    cardScripts: [{
        id: 'card-script',
        source: `import value from 'https://cdn.example/root.js'; globalThis.pinnedCardLoaded=value;`
    }]
};
const frameHtml = frameContext.buildFrontendFrameDocument(
    '<!doctype html><html><head><script>globalThis.frontendLoaded=true</script></head><body></body></html>',
    'l2-token',
    'message-1',
    {},
    { scripts: [{ id: 'lodash', source: 'globalThis.lodashLoaded=true;' }] },
    pinnedRuntime
);
assert.match(frameHtml, /script-src 'unsafe-inline' blob:/);
assert.match(frameHtml, /connect-src 'none'/);
assert.match(frameHtml, /worker-src 'none'/);
assert.match(frameHtml, /type="importmap"/);
assert.match(frameHtml, /URL\.createObjectURL\(new Blob/);
assert.ok(frameHtml.indexOf('globalThis.lodashLoaded=true') < frameHtml.indexOf('window.OpenTavernFrontend='));
assert.ok(frameHtml.indexOf('window.OpenTavernFrontend=') < frameHtml.indexOf('data-ot-l2-loader'));
assert.ok(frameHtml.indexOf('data-ot-l2-launcher') < frameHtml.indexOf('globalThis.frontendLoaded=true'));

// MagVarUpdate embeds `$__META_EXTENSIBLE__$';` — `$';` is a special String.replace token.
// Building the frame document must not expand those sequences when injecting the head.
const dollarRuntime = {
    modules: [{
        url: 'https://cdn.example/meta.js',
        source: "var v='$__META_EXTENSIBLE__$';function b(e,t){if('没有用别管这个'===t)return{type:'any'};export default true;}"
    }],
    roots: [],
    cardScripts: [{
        id: 'meta-card',
        source: "import 'https://cdn.example/meta.js';"
    }]
};
const dollarHtml = frameContext.buildFrontendFrameDocument(
    '<!doctype html><html><body>CARD_BODY</body></html>',
    'l2-dollar',
    'message-1',
    {},
    null,
    dollarRuntime
);
assert.match(dollarHtml, /\$__META_EXTENSIBLE__\$';function b/);
assert.match(dollarHtml, /'没有用别管这个'===t/);
assert.doesNotMatch(dollarHtml, /\$__META_EXTENSIBLE__<body>/);
assert.equal((dollarHtml.match(/<\/html>/gi) || []).length, 1);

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
    FRONTEND_L1_DEPENDENCIES: [{ id: 'lodash', version: '4.17.21', sha256: 'a'.repeat(64) }],
    FRONTEND_L2_HOST_GLOBALS: [{ id: 'vue', version: '3.5.13', sha256: 'b'.repeat(64) }],
    loadFrontendBundledCompatSources: async () => ({ abiVersion: 'opentavern-l1-bundled-compat@1', scripts: [] }),
    loadFrontendL2HostGlobalSources: async () => ({ scripts: [] })
};
vm.createContext(authContext);
['canonicalizeFrontendAuthorizationValue', 'sha256FrontendBytes', 'sha256FrontendText', 'createFrontendAuthorization']
    .forEach(name => vm.runInContext(extractFunction(name), authContext));
const authEntry = {
    source: '<html></html>',
    pinnedCardScripts: [{ id: 'card-script', source: `import 'https://cdn.example/root.js';` }]
};
const authA = await authContext.createFrontendAuthorization(authEntry, { 'chat.read': true, 'runtime.pinned.thirdparty': true }, true, closure);
assert.equal(authA.manifest.runtime.level, 'L2');
assert.equal(authA.manifest.runtime.abiVersion, 'opentavern-l2-pinned-thirdparty@2');
assert.equal(authA.manifest.executableCardArtifacts.length, 2);
// L1 lodash + L2 host vue + 4 pinned modules
assert.equal(authA.manifest.dependencies.length, 6);
assert.match(authA.authKey, /^[a-f0-9]{64}$/);
const modifiedClosure = { ...closure, modules: closure.modules.map((row, index) => index ? row : { ...row, sha256: 'f'.repeat(64) }) };
const authB = await authContext.createFrontendAuthorization(authEntry, { 'chat.read': true, 'runtime.pinned.thirdparty': true }, true, modifiedClosure);
assert.notEqual(authA.authKey, authB.authKey, 'Dependency digest changes must invalidate authorization');
const authC = await authContext.createFrontendAuthorization(authEntry, { 'variables.read': true, 'runtime.pinned.thirdparty': true }, true, closure);
assert.notEqual(authA.authKey, authC.authKey, 'Capability changes must invalidate authorization');

const eventContext = {
    cloneJsonData: value => JSON.parse(JSON.stringify(value)),
    hasFrontendCapability: (entry, name) => !!entry.capabilities[name]
};
vm.createContext(eventContext);
vm.runInContext(extractFunction('filterFrontendEventDetailForEntry'), eventContext);
const redacted = eventContext.filterFrontendEventDetailForEntry('mag_variable_update_ended', {
    message: { content: 'secret chat' },
    variables: { stat_data: { secret: true } },
    commands: [{ path: 'secret' }],
    chatId: 'visible-metadata'
}, { capabilities: { 'events.subscribe': true } });
assert.equal(redacted.message, undefined);
assert.equal(redacted.variables, undefined);
assert.equal(redacted.commands, undefined);
assert.equal(redacted.chatId, 'visible-metadata');

const samplePath = path.join(root, 'tmp', 'card-32832.json');
if (fs.existsSync(samplePath)) {
    const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    const sampleScripts = sample.data.extensions.tavern_helper.scripts.filter(script => script.enabled !== false);
    assert.equal(sampleScripts.length, 2);
    const sampleImports = (await Promise.all(sampleScripts.map(script => moduleContext.scanFrontendModuleSpecifiers(script.content))))
        .flatMap(rows => Array.from(rows, row => row.value));
    assert.deepEqual(sampleImports, [
        'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js',
        'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js'
    ]);
}

assert.match(source, /id: 'pinnedThirdParty',[\s\S]*?checked: false/);
assert.match(source, /id: 'remoteMedia',\s*checked: false/);
assert.match(extractFunction('createFrontendL2CapabilityCheckboxes'), /name === 'media\.remote'\) checked = false/);
assert.match(source, /确认 L2 钉死第三方运行时/);
assert.match(source, /capability:/);
assert.match(source, /open\('opentavern-pinned-runtime', 1\)/);
assert.match(source, /await sha256FrontendText\(module\.source\) !== module\.sha256/);
assert.match(source, /function stopFrontendRuntime\(/);
assert.match(source, /async function revokeFrontendFrameTrust\(/);
assert.match(source, /data-action', 'frontend-revoke'/);
assert.match(source, /delete frontendAuthorizationRecords\[trust\.authKey\]/);
assert.match(source, /function requireCapability\(name\)/);
assert.match(source, /requireCapability\("variables\.read"\);return variables/);
assert.match(source, /filterFrontendEventDetailForEntry/);
assert.match(source, /setAttribute\('sandbox', 'allow-scripts'\)/);
assert.match(source, /if \(entry\.runtimeLevel === 'L3'\)[\s\S]*?setAttribute\('sandbox', 'allow-scripts allow-same-origin'\)/);
assert.match(source, /else \{\s*frame\.setAttribute\('sandbox', 'allow-scripts'\);\s*frame\.srcdoc/);

console.log('phase3-pinned-thirdparty: all assertions passed');

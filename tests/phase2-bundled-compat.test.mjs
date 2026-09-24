import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const dependencies = [
    {
        file: 'lodash.min.js',
        license: 'LICENSE.lodash.txt',
        bytes: 73015,
        maxGzipBytes: 27000,
        sha256: 'a9705dfc47c0763380d851ab1801be6f76019f6b67e40e9b873f8b4a0603f7a9'
    },
    {
        file: 'jquery.min.js',
        license: 'LICENSE.jquery.txt',
        bytes: 87533,
        maxGzipBytes: 32000,
        sha256: 'fc9a93dd241f6b045cbff0481cf4e1901becd0e12fb45166a8f17f95823f0b1a'
    }
];

for (const dependency of dependencies) {
    const bytes = fs.readFileSync(path.join(root, 'mobile', 'vendor', dependency.file));
    assert.equal(bytes.length, dependency.bytes, dependency.file + ' byte size changed');
    assert.ok(zlib.gzipSync(bytes, { level: 9 }).length <= dependency.maxGzipBytes, dependency.file + ' gzip budget exceeded');
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), dependency.sha256, dependency.file + ' digest changed');
    assert.match(fs.readFileSync(path.join(root, 'mobile', 'vendor', dependency.license), 'utf8'), /MIT|Permission is hereby granted/i);
}

const syncSource = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'sync-www.mjs'), 'utf8');
const androidBootstrap = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'ot-android-bootstrap.js'), 'utf8');
assert.match(syncSource, /BUNDLED_COMPAT_SCRIPTS/);
assert.match(syncSource, /Vendor digest mismatch/);
assert.match(syncSource, /LICENSE\.lodash\.txt/);
assert.match(syncSource, /LICENSE\.jquery\.txt/);
assert.match(androidBootstrap, /window\.__OT_L1_VENDOR_BASE__ = '\.\/vendor\/'/);

function extractFunction(name) {
    const marker = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
    const match = marker.exec(source);
    assert.ok(match, 'Missing function ' + name);
    const rest = source.slice(match.index + match[0].length);
    const next = /\n(?:(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(|window\.OpenTavernRuntimeDiagnostics\s*=)/.exec(rest);
    assert.ok(next, 'Missing boundary after function ' + name);
    return source.slice(match.index, match.index + match[0].length + next.index).trim();
}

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
['stripFrontendRemoteResources', 'rewriteFrontendParentDocumentCompat', 'frontendRuntimeBootstrap', 'escapeFrontendInlineScript', 'buildFrontendFrameDocument']
    .forEach(name => vm.runInContext(extractFunction(name), frameContext));

const card = '<!doctype html><html><head><script>window.cardStarted=true</script></head><body></body></html>';
const documentHtml = frameContext.buildFrontendFrameDocument(card, 'token', 'message', {}, {
    scripts: [
        { id: 'lodash', source: 'window.lodashLoaded=true;' },
        { id: 'jquery', source: 'window.jqueryLoaded=true;' }
    ]
});
const lodashPosition = documentHtml.indexOf('window.lodashLoaded=true');
const jqueryPosition = documentHtml.indexOf('window.jqueryLoaded=true');
const bootstrapPosition = documentHtml.indexOf('window.OpenTavernFrontend=');
const cardPosition = documentHtml.indexOf('window.cardStarted=true');
assert.ok(lodashPosition >= 0 && lodashPosition < jqueryPosition);
assert.ok(jqueryPosition < bootstrapPosition && bootstrapPosition < cardPosition);
assert.match(documentHtml, /connect-src 'none'/);

const bootstrap = frameContext.frontendRuntimeBootstrap('token', 'message', {});
assert.match(bootstrap, /window\.TH=window\.TavernHelper/);
assert.match(bootstrap, /window\.MVU=window\.Mvu/);
assert.match(bootstrap, /window\.getAllVariables=function/);
assert.match(bootstrap, /window\.waitGlobalInitialized=function/);
assert.match(bootstrap, /window\.errorCatched=function/);
assert.match(bootstrap, /VARIABLE_INITIALIZED:"mag_variable_initialized"/);
assert.match(bootstrap, /VARIABLE_UPDATE_ENDED:"mag_variable_update_ended"/);
assert.match(bootstrap, /data\.detail\.variables/);

const authContext = {
    window: { crypto: crypto.webcrypto },
    TextEncoder,
    Uint8Array,
    Array,
    Object,
    JSON,
    String,
    FRONTEND_L1_ABI_VERSION: 'opentavern-l1-bundled-compat@1',
    FRONTEND_L1_DEPENDENCIES: dependencies.map((dependency, index) => ({
        id: index === 0 ? 'lodash' : 'jquery',
        version: index === 0 ? '4.17.21' : '3.7.1',
        sha256: dependency.sha256
    })),
    loadFrontendBundledCompatSources: async () => ({ abiVersion: 'opentavern-l1-bundled-compat@1', scripts: [] })
};
vm.createContext(authContext);
['canonicalizeFrontendAuthorizationValue', 'sha256FrontendBytes', 'sha256FrontendText', 'createFrontendAuthorization']
    .forEach(name => vm.runInContext(extractFunction(name), authContext));
const authorization = await authContext.createFrontendAuthorization(
    { source: card },
    { 'chat.read': true, 'runtime.bundled.compat': true },
    true
);
assert.match(authorization.authKey, /^[a-f0-9]{64}$/);
assert.equal(authorization.manifest.runtime.level, 'L1');
assert.equal(authorization.manifest.runtime.abiVersion, 'opentavern-l1-bundled-compat@1');
assert.deepEqual(Array.from(authorization.manifest.permissionSet), ['chat.read', 'runtime.bundled.compat']);
assert.deepEqual(Array.from(authorization.manifest.dependencies, row => row.id), ['lodash', 'jquery']);

const emitted = [];
const eventContext = {
    cloneJsonData: value => JSON.parse(JSON.stringify(value)),
    normalizeMvuData: value => value,
    Object,
    Array,
    emitTavernEvent: (name, detail) => emitted.push({ name, detail })
};
vm.createContext(eventContext);
vm.runInContext(extractFunction('emitMvuUpdateEvents'), eventContext);
eventContext.emitMvuUpdateEvents([{ path: 'stat_data.score' }], { stat_data: { score: 2 } }, { messageId: 'm1' });
assert.deepEqual(emitted.map(row => row.name), [
    'mag_variable_update_started',
    'mag_variable_updated',
    'mag_variable_update_ended'
]);
assert.equal(emitted[2].detail.variables.stat_data.score, 2);

const sample = fs.readFileSync(path.join(root, 'tests', 'fixtures', 'l1-bundled-compat-script.js'), 'utf8');
for (const contract of [
    /_\.get\(/,
    /getAllVariables\(\)/,
    /waitGlobalInitialized\(['"]Mvu['"]\)/,
    /eventOn\(Mvu\.events\.VARIABLE_INITIALIZED/,
    /eventOn\(Mvu\.events\.VARIABLE_UPDATE_ENDED/,
    /\$\(errorCatched\(init\)\)/
]) assert.match(sample, contract);

assert.match(source, /id="appDialogCheckboxes"/);
assert.match(source, /id="appDialogPanel"/);
assert.match(source, /id="appDialogBody"/);
assert.match(source, /#appDialogPanel\s*\{[\s\S]*overflow:\s*hidden/);
assert.match(source, /#appDialogBody\s*\{[\s\S]*overflow-y:\s*auto/);
assert.match(source, /#appDialogActions\s*\{[\s\S]*flex-shrink:\s*0/);
assert.match(source, /id: 'variableWrite',[\s\S]*?checked: isViewportFrontend\(entry\.source\) && \/Mvu\\.patch\/\.test\(entry\.source\)/);
assert.match(source, /id: 'bundledCompat',[\s\S]*?checked: \/_\\\.\(\?:get\|set\)/);
assert.match(source, /frontendAuthorizationRecords\[trust\.authKey\] = trust/);
assert.match(source, /existingTrust\.executableSource !== entry\.source/);
assert.match(source, /setAttribute\('sandbox', 'allow-scripts'\)/);
assert.match(source, /else \{\s*frame\.setAttribute\('sandbox', 'allow-scripts'\);\s*frame\.srcdoc/);
assert.match(source, /if \(entry\.runtimeLevel === 'L3'\)[\s\S]*?allow-scripts allow-same-origin/);

console.log('phase2-bundled-compat: all assertions passed');

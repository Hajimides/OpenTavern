/**
 * Android export protocol, phase 1 (docs/android-large-backup-export-import-plan.md §4):
 * capability negotiation, size precheck before any chunk, structured native results
 * judged strictly by success === true, and distinct user-facing diagnostics.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const javaDir = path.join(root, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'hajimides', 'opentavern');
const nativeBridgeSource = fs.readFileSync(path.join(javaDir, 'OtAndroidBridge.java'), 'utf8');
const mainActivitySource = fs.readFileSync(path.join(javaDir, 'MainActivity.java'), 'utf8');
const protocolSource = fs.readFileSync(path.join(javaDir, 'ExportProtocol.java'), 'utf8');
const bootstrapSource = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'ot-android-bootstrap.js'), 'utf8');

function extractRegion(startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, 'Missing region start ' + startMarker);
    const end = source.indexOf(endMarker, start);
    assert.ok(end > start, 'Missing region end ' + endMarker);
    return source.slice(start, end);
}

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const bridgeRegion = extractRegion('// Older APKs without getExportCapabilities', 'function downloadViaWebShare(');
const prepareRegion = extractRegion('// String and buffer limits surface', 'function rejectOversizedImportFile(');

// ---------------------------------------------------------------- every new message exists in all three languages
const usedKeys = new Set([...bridgeRegion.matchAll(/'((?:export_android|export_prepare)_[a-z_]*[a-z])'/g)].map((m) => m[1]));
for (const suffix of ['downloads', 'saf', 'app']) usedKeys.add('export_android_target_' + suffix);
usedKeys.add('export_prepare_failed');
assert.ok(usedKeys.size >= 25, 'expected the phase 1 message keys to be discovered');
for (const key of usedKeys) {
    const count = source.split('\n        ' + key + ': ').length - 1;
    assert.equal(count, 3, key + ' must be defined once each in zh-CN, zh-TW and en');
}

// ---------------------------------------------------------------- runtime
function templateT(key) {
    return {
        export_android_too_large: 'too_large {size}|{bytes}|{limit}',
        export_android_too_large_limit: 'too_large_limit {limit}',
        export_android_no_space_save: 'no_space_save {target}',
        export_android_save_failed: 'save_failed {target}',
        export_android_failed: 'failed {error}'
    }[key] || key;
}

const alerts = [];
const runtime = {
    window: {},
    t: templateT,
    alert(message) { alerts.push(String(message)); },
    console: { warn() {}, error() {} },
    Promise,
    Error,
    Object,
    JSON,
    String,
    Number,
    Math,
    Uint8Array,
    FileReader: undefined,
    btoa,
    Blob
};
vm.createContext(runtime);
vm.runInContext(extractFunction('uint8ToBase64') + '\n' + bridgeRegion, runtime);

function decodeBase64(text) {
    return Buffer.from(text, 'base64');
}

function makeNative(overrides = {}) {
    const calls = [];
    const received = [];
    const native = {
        calls,
        received,
        getExportCapabilities() {
            calls.push('getExportCapabilities');
            return Promise.resolve({ success: true, protocolVersion: 2, maxExportBytes: 12, chunkBytes: 4 });
        },
        beginExport(filename, mime, expectedBytes) {
            calls.push('beginExport');
            native.beginArgs = [filename, mime, expectedBytes];
            return Promise.resolve({ success: true, exportId: 'exp_1' });
        },
        appendExportChunk(id, chunk) {
            calls.push('appendExportChunk');
            received.push(decodeBase64(chunk));
            return Promise.resolve({ success: true });
        },
        finishExport(id, fallbackText) {
            calls.push('finishExport');
            native.fallbackText = fallbackText;
            return Promise.resolve({ success: true, where: 'downloads', filename: 'x.json' });
        },
        cancelExport() {
            calls.push('cancelExport');
            return Promise.resolve(true);
        },
        ...overrides
    };
    return native;
}

async function exportWith(native, blob) {
    runtime.window.OpenTavernNative = native;
    return runtime.downloadViaNativeBridge(blob, 'x.json');
}

async function rejectsWithCode(promise, code) {
    let caught = null;
    try {
        await promise;
    } catch (error) {
        caught = error;
    }
    assert.ok(caught, 'expected rejection with ' + code);
    assert.equal(caught.exportCode, code);
    return caught;
}

const twelveBytes = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])], { type: 'application/json' });
const thirteenBytes = new Blob([new Uint8Array(13)], { type: 'application/json' });

// Exactly at the negotiated limit: native chunk size is honoured and bytes arrive intact.
{
    const native = makeNative();
    const result = await exportWith(native, twelveBytes);
    assert.equal(result.where, 'downloads');
    assert.deepEqual(native.calls, ['getExportCapabilities', 'beginExport', 'appendExportChunk', 'appendExportChunk', 'appendExportChunk', 'finishExport']);
    assert.equal(native.beginArgs[2], 12, 'beginExport must receive the Blob byte length');
    assert.deepEqual([...Buffer.concat(native.received)], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const key of ['title', 'noSpaceMessage', 'downloadsFailedMessage', 'chooseLabel', 'cancelLabel']) {
        assert.equal(typeof native.fallbackText[key], 'string', 'fallback dialog text ' + key);
    }
}

// One byte over: rejected before any native session or chunk.
{
    const native = makeNative();
    const error = await rejectsWithCode(exportWith(native, thirteenBytes), 'EXPORT_TOO_LARGE');
    assert.deepEqual(native.calls, ['getExportCapabilities']);
    assert.equal(error.exportDetails.sizeBytes, 13);
    assert.equal(error.exportDetails.limitBytes, 12);
}

// Missing, failing or implausible capabilities fall back to the legacy 200 MiB cap, never "unlimited".
const legacyMax = 200 * 1024 * 1024;
const overLegacy = { size: legacyMax + 1, type: 'application/json' };
for (const capabilities of [
    undefined,
    () => Promise.reject(new Error('Unsupported native bridge action')),
    () => Promise.resolve(null),
    () => Promise.resolve({ maxExportBytes: 0 }),
    () => Promise.resolve({ maxExportBytes: -1 }),
    () => Promise.resolve({ maxExportBytes: 1.5 }),
    () => Promise.resolve({ maxExportBytes: Infinity }),
    () => Promise.resolve({ maxExportBytes: '999999999999' })
]) {
    const native = makeNative({ getExportCapabilities: capabilities });
    if (!capabilities) delete native.getExportCapabilities;
    const error = await rejectsWithCode(exportWith(native, overLegacy), 'EXPORT_TOO_LARGE');
    assert.equal(error.exportDetails.limitBytes, legacyMax);
    assert.equal(native.calls.includes('beginExport'), false);
}

// A structured append failure must stop the export: the audit's minimal reproduction.
{
    const native = makeNative({
        appendExportChunk() {
            native.calls.push('appendExportChunk');
            return Promise.resolve({ success: false, code: 'EXPORT_WRITE_FAILED', stage: 'transfer', writtenBytes: 0 });
        }
    });
    await rejectsWithCode(exportWith(native, twelveBytes), 'EXPORT_WRITE_FAILED');
    assert.equal(native.calls.includes('finishExport'), false);
    assert.equal(native.calls.at(-1), 'cancelExport');
}

// Only result === true or result.success === true counts; other truthy values do not.
for (const value of [false, 1, 'ok', { ok: true }, { success: 'true' }, { success: 1 }, {}, null]) {
    const native = makeNative({
        appendExportChunk() {
            native.calls.push('appendExportChunk');
            return Promise.resolve(value);
        }
    });
    await rejectsWithCode(exportWith(native, twelveBytes), 'EXPORT_FAILED');
    assert.equal(native.calls.includes('finishExport'), false, 'append result ' + JSON.stringify(value) + ' must not finish');
}

// The legacy boolean branch accepts true; a legacy string export id is still understood.
{
    const native = makeNative({
        beginExport() { native.calls.push('beginExport'); return Promise.resolve('exp-legacy'); },
        appendExportChunk() { native.calls.push('appendExportChunk'); return Promise.resolve(true); }
    });
    const result = await exportWith(native, twelveBytes);
    assert.equal(result.success, true);
}

// beginExport failures keep their native code and transfer nothing.
{
    const native = makeNative({
        beginExport() {
            native.calls.push('beginExport');
            return Promise.resolve({ success: false, code: 'EXPORT_INVALID_REQUEST' });
        }
    });
    await rejectsWithCode(exportWith(native, twelveBytes), 'EXPORT_INVALID_REQUEST');
    assert.equal(native.calls.includes('appendExportChunk'), false);
}

// finishExport: structured failures surface; a result without success === true is not a save.
for (const [value, code] of [
    [{ success: false, code: 'EXPORT_CANCELLED' }, 'EXPORT_CANCELLED'],
    [{ success: false, code: 'EXPORT_NO_SPACE', stage: 'save', target: 'downloads' }, 'EXPORT_NO_SPACE'],
    [{ where: 'downloads', filename: 'x.json' }, 'EXPORT_FAILED']
]) {
    const native = makeNative({
        finishExport() { native.calls.push('finishExport'); return Promise.resolve(value); }
    });
    await rejectsWithCode(exportWith(native, twelveBytes), code);
}

// A finishExport timeout is unconfirmed, not a failure: no cancel is sent for a save that may still land.
{
    const native = makeNative({
        finishExport() {
            native.calls.push('finishExport');
            const error = new Error('Native bridge timeout while saving');
            error.code = 'BRIDGE_TIMEOUT';
            return Promise.reject(error);
        }
    });
    await rejectsWithCode(exportWith(native, twelveBytes), 'EXPORT_SAVE_UNCONFIRMED');
    assert.equal(native.calls.includes('cancelExport'), false);
}

// A Blob that WebView cannot read back (e.g. its disk-backed storage is full) gets its own code.
{
    const native = makeNative();
    const unreadable = {
        size: 12,
        type: 'application/json',
        arrayBuffer() {
            const error = new Error('The requested file could not be read');
            error.name = 'NotReadableError';
            return Promise.reject(error);
        }
    };
    const error = await rejectsWithCode(exportWith(native, unreadable), 'EXPORT_READ_FAILED');
    assert.equal(error.exportDetails.errorName, 'NotReadableError');
    assert.equal(native.calls.includes('appendExportChunk'), false);
    assert.equal(native.calls.at(-1), 'cancelExport');
}

// A bridge rejection during transfer is rethrown and the session is cancelled.
{
    const native = makeNative({
        appendExportChunk() {
            native.calls.push('appendExportChunk');
            const error = new Error('Native bridge request failed');
            error.code = 'BRIDGE_REJECTED';
            return Promise.reject(error);
        }
    });
    await assert.rejects(() => exportWith(native, twelveBytes), (error) => error.code === 'BRIDGE_REJECTED');
    assert.equal(native.calls.at(-1), 'cancelExport');
}

// ---------------------------------------------------------------- messages
const format = (code, details) => runtime.formatAndroidExportError(runtime.makeExportError(code, details));
assert.equal(format('EXPORT_TOO_LARGE', { sizeBytes: legacyMax + 1, limitBytes: legacyMax }), 'too_large 200 MiB|209,715,201|200 MiB');
assert.equal(format('EXPORT_TOO_LARGE', { sizeBytes: 255340544, limitBytes: legacyMax }), 'too_large 243.51 MiB|255,340,544|200 MiB');
assert.equal(format('EXPORT_TOO_LARGE', { writtenBytes: 10, limitBytes: legacyMax }), 'too_large_limit 200 MiB');
assert.equal(format('EXPORT_NO_SPACE', { stage: 'transfer' }), 'export_android_no_space_transfer');
assert.equal(format('EXPORT_NO_SPACE', { stage: 'save', target: 'downloads' }), 'no_space_save export_android_target_downloads');
assert.equal(format('EXPORT_NO_SPACE', { stage: 'save', target: 'saf' }), 'no_space_save export_android_target_saf');
assert.equal(format('EXPORT_SAVE_FAILED', { stage: 'save', target: 'app' }), 'save_failed export_android_target_app');
assert.equal(format('EXPORT_SAVE_FAILED', { stage: 'save', target: 'downloads', reason: 'source' }), 'export_android_source_unreadable');
assert.equal(format('EXPORT_SOMETHING_NEW', {}), 'export_android_failed_unknown');

const distinct = ['EXPORT_TOO_LARGE', 'EXPORT_SESSION_MISSING', 'EXPORT_INVALID_CHUNK', 'EXPORT_WRITE_FAILED',
    'EXPORT_SIZE_MISMATCH', 'EXPORT_READ_FAILED', 'EXPORT_INVALID_REQUEST', 'EXPORT_CANCELLED', 'EXPORT_SAVE_BUSY',
    'EXPORT_SAVE_UNCONFIRMED', 'EXPORT_PREPARE_FAILED', 'EXPORT_FAILED'].map((code) => format(code, { limitBytes: 1 }));
assert.equal(new Set(distinct).size, distinct.length, 'each export failure needs its own diagnosis');
for (const message of distinct) {
    assert.doesNotMatch(message, /appendExportChunk|finishExport|beginExport/, 'internal method names are not an explanation');
}

const timeout = new Error('Native bridge timeout');
timeout.code = 'BRIDGE_TIMEOUT';
assert.equal(runtime.formatAndroidExportError(timeout), 'export_android_bridge_failed');
assert.equal(runtime.formatAndroidExportError(new Error('cancelled')), 'export_android_cancelled');
assert.equal(runtime.formatAndroidExportError(new Error('boom')), 'failed boom');

runtime.showAndroidExportSuccess({ success: true, where: 'saf', filename: 'a.json', fallbackReason: 'no_space' }, 'a.json');
assert.match(alerts.pop(), /export_android_saved_saf[\s\S]*export_android_fallback_saved_no_space/);
runtime.showAndroidExportSuccess({ success: true, where: 'app', filename: 'a.json', fallbackReason: 'picker_unavailable' }, 'a.json');
assert.match(alerts.pop(), /export_android_fallback_saved_picker_unavailable/);
runtime.showAndroidExportSuccess({ success: true, where: 'downloads', filename: 'a.json' }, 'a.json');
assert.doesNotMatch(alerts.pop(), /fallback/);

// ---------------------------------------------------------------- export preparation errors
const prepareRuntime = {
    t: templateT,
    alert(message) { alerts.push(String(message)); },
    console: { warn() {}, error() {} },
    Promise,
    Error,
    String,
    Blob,
    makeExportError: runtime.makeExportError,
    stringifyExportJson() { return prepareRuntime.nextStringify(); },
    downloadBlobFile() { prepareRuntime.blobCalls++; return Promise.resolve({ success: true }); },
    blobCalls: 0
};
vm.createContext(prepareRuntime);
vm.runInContext(prepareRegion, prepareRuntime);

prepareRuntime.nextStringify = () => { throw new RangeError('Invalid string length'); };
await rejectsWithCode(prepareRuntime.downloadJsonFile({}, 'x.json'), 'EXPORT_PREPARE_FAILED');
assert.equal(alerts.pop(), 'export_prepare_failed');
assert.equal(prepareRuntime.blobCalls, 0);

prepareRuntime.nextStringify = () => { throw new TypeError('Converting circular structure to JSON'); };
await assert.rejects(() => prepareRuntime.downloadJsonFile({}, 'x.json'), TypeError);
assert.match(alerts.pop(), /Converting circular structure/, 'non-resource errors must not be reported as oversized data');

prepareRuntime.nextStringify = () => '{}';
await prepareRuntime.downloadJsonFile({}, 'x.json');
assert.equal(prepareRuntime.blobCalls, 1);

// exportAllConversations: the settings snapshot runs before serialization and shares its error handling.
const exportAllRuntime = {
    t: templateT,
    alert(message) { alerts.push(String(message)); },
    confirm() { return true; },
    console: { warn() {}, error() {} },
    Promise,
    Date,
    state: { conversationOrder: ['c1'], conversations: { c1: { id: 'c1', messages: [] } }, worldBookOrder: [], characters: {}, worldBooks: {} },
    pendingPresetDraft: null,
    STATE_SCHEMA_VERSION: 1,
    MESSAGE_HISTORY_VERSION: 1,
    isPlaceholderConversation() { return false; },
    snapshotHasSubstantialUserData() { return true; },
    normalizeConversation() {},
    syncActiveResponseVersion() {},
    alertExportPrepareError(error) { exportAllRuntime.prepareErrors.push(error); },
    setExportAllBusy() { exportAllRuntime.busyCalls++; },
    downloadJsonFile() { exportAllRuntime.downloads++; return exportAllRuntime.nextDownload(); },
    recordBackupMade() { exportAllRuntime.backups++; },
    prepareErrors: [],
    busyCalls: 0,
    downloads: 0,
    backups: 0
};
vm.createContext(exportAllRuntime);
vm.runInContext(extractFunction('exportAllConversations'), exportAllRuntime);

exportAllRuntime.getSafeSettingsForPersist = () => { throw new RangeError('Invalid string length'); };
exportAllRuntime.exportAllConversations();
assert.equal(exportAllRuntime.prepareErrors.length, 1);
assert.equal(exportAllRuntime.prepareErrors[0].name, 'RangeError');
assert.equal(exportAllRuntime.downloads, 0);
assert.equal(exportAllRuntime.busyCalls, 0);
assert.equal(exportAllRuntime.backups, 0);

exportAllRuntime.getSafeSettingsForPersist = () => ({});
exportAllRuntime.nextDownload = () => Promise.reject(runtime.makeExportError('EXPORT_SAVE_UNCONFIRMED'));
await exportAllRuntime.exportAllConversations();
assert.equal(exportAllRuntime.downloads, 1);
assert.equal(exportAllRuntime.backups, 0, 'an unconfirmed save must not be recorded as a backup');

exportAllRuntime.nextDownload = () => Promise.resolve({ success: true });
await exportAllRuntime.exportAllConversations();
assert.equal(exportAllRuntime.backups, 1);

// ---------------------------------------------------------------- bootstrap transport
{
    const posted = [];
    const timers = [];
    const transport = {
        onmessage: null,
        postMessage(raw) { posted.push(JSON.parse(raw)); }
    };
    const bootstrapWindow = { OpenTavernNativeTransport: transport };
    const context = {
        window: bootstrapWindow,
        location: new URL('https://localhost/index.html'),
        URL,
        Promise,
        Object,
        JSON,
        String,
        Error,
        setTimeout(callback) { timers.push(callback); return timers.length; },
        clearTimeout() {},
        console: { info() {}, warn() {} },
        localStorage: { setItem() {} }
    };
    vm.createContext(context);
    vm.runInContext(bootstrapSource, context);
    const bridge = bootstrapWindow.OpenTavernNative;
    assert.equal(typeof bridge.getExportCapabilities, 'function');

    const caps = bridge.getExportCapabilities();
    transport.onmessage({ data: JSON.stringify({ id: posted[0].id, ok: true, result: { success: true, maxExportBytes: 5 } }) });
    assert.equal((await caps).maxExportBytes, 5);
    assert.equal(posted[0].action, 'getExportCapabilities');

    const begin = bridge.beginExport('x.json', 'application/json', 42);
    assert.deepEqual(posted[1].args, ['x.json', 'application/json', 42]);
    transport.onmessage({ data: JSON.stringify({ id: posted[1].id, ok: false, error: 'Native bridge request failed' }) });
    await assert.rejects(begin, (error) => error.code === 'BRIDGE_REJECTED' && error.action === 'beginExport');

    const finish = bridge.finishExport('exp_1', { title: 'T' });
    assert.deepEqual(posted[2].args, ['exp_1', { title: 'T' }]);
    timers.at(-1)();
    await assert.rejects(finish, (error) => error.code === 'BRIDGE_TIMEOUT' && error.action === 'finishExport');
}

// ---------------------------------------------------------------- native source guards
// Runtime behaviour of these is covered by ExportProtocolTest (JVM) and emulator runs.
assert.match(protocolSource, /MAX_EXPORT_BYTES = 200L \* 1024L \* 1024L/);
assert.doesNotMatch(nativeBridgeSource, /long MAX_EXPORT_BYTES/, 'the limit has a single native definition');

const beginSource = nativeBridgeSource.slice(nativeBridgeSource.indexOf('public JSONObject beginExport('), nativeBridgeSource.indexOf('public JSONObject appendExportChunk('));
assert.ok(beginSource.indexOf('parseExpectedBytes') < beginSource.indexOf('new FileOutputStream'), 'validate the declared size before creating the cache file');
assert.ok(beginSource.indexOf('ExportProtocol.TOO_LARGE') < beginSource.indexOf('new FileOutputStream'));

const appendSource = nativeBridgeSource.slice(nativeBridgeSource.indexOf('public JSONObject appendExportChunk('), nativeBridgeSource.indexOf('public void finishExport('));
assert.ok(appendSource.indexOf('checkAppend') < appendSource.indexOf('pe.out.write(chunk)'));
assert.ok(appendSource.indexOf('pe.out.write(chunk)') < appendSource.indexOf('pe.written += chunk.length'), 'count bytes only after they are written');

const finishSource = nativeBridgeSource.slice(nativeBridgeSource.indexOf('public void finishExport('), nativeBridgeSource.indexOf('public void cancelExport('));
assert.match(finishSource, /pe\.written != pe\.expected/);
assert.match(finishSource, /confirmSaveAsFallback\(/, 'a failed Downloads save must ask before opening the picker');
assert.match(nativeBridgeSource, /if \(!ExportProtocol\.canRetryDownloadTarget\(e\)\)[\s\S]{0,160}throw e;/, 'same-volume retries only for rejected inserts');
const insertSource = nativeBridgeSource.slice(nativeBridgeSource.indexOf('private Uri insertDownload('), nativeBridgeSource.indexOf('private void copyToUri('));
assert.ok(insertSource.indexOf('resolver.insert(') < insertSource.indexOf('new TargetWriteException(e)'), 'failures after insert are target write failures');
assert.ok(insertSource.indexOf('IS_PENDING, 0') < insertSource.indexOf('new TargetWriteException(e)'), 'publish failures are not retried either');
assert.match(protocolSource, /canRetryDownloadTarget[\s\S]*TargetWriteException[\s\S]*isNoSpace/);

// Declining the fallback dialog is a cancel; being unable to show it keeps the Downloads failure.
const fallbackSource = nativeBridgeSource.slice(nativeBridgeSource.indexOf('private void confirmSaveAsFallback('), nativeBridgeSource.indexOf('private void launchSaveAs('));
assert.match(fallbackSource, /Runnable cancel = [\s\S]*?outcome\(ExportProtocol\.CANCELLED,[\s\S]*?"declinedFallback"/);
assert.match(fallbackSource, /setNegativeButton\([^\n]*cancel\.run\(\)\)/);
assert.match(fallbackSource, /setOnCancelListener\(dialog -> cancel\.run\(\)\)/);
assert.match(fallbackSource, /isDestroyed\(\)\) \{\s*fail\.run\(\);/);
assert.match(fallbackSource, /catch \(Exception e\) \{[\s\S]*?fail\.run\(\);/);

assert.match(mainActivitySource, /case "getExportCapabilities":/);
assert.match(mainActivitySource, /beginExport\(args\.optString\(0, ""\), args\.optString\(1, ""\), args\.opt\(2\)\)/);
assert.match(mainActivitySource, /finishExport\(args\.optString\(0, ""\), args\.optJSONObject\(1\)/);
assert.doesNotMatch(mainActivitySource, /finishRequestId, false, null, error/, 'finish failures travel as business results');

console.log('android-export-protocol: all assertions passed');

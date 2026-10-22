/**
 * Android export protocol (docs/android-large-backup-export-import-plan.md §4–5):
 * capability negotiation, size precheck before any chunk, structured native results
 * judged strictly by success === true, distinct user-facing diagnostics, chunk offsets,
 * slice-by-slice reads, and following a native save to its recorded result.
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
const journalSource = fs.readFileSync(path.join(javaDir, 'ExportJournal.java'), 'utf8');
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
        export_android_failed: 'failed {error}',
        export_android_previous_failed: 'previous_failed {reason}'
    }[key] || key;
}

const alerts = [];
const storage = new Map();
const runtime = {
    window: {},
    t: templateT,
    alert(message) { alerts.push(String(message)); },
    localStorage: {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); },
        removeItem(key) { storage.delete(key); }
    },
    setTimeout,
    Date,
    recordBackupMade() { runtime.backups = (runtime.backups || 0) + 1; },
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
runtime.NATIVE_EXPORT_POLL_MS = 1;
runtime.NATIVE_EXPORT_MAX_POLL_MS = 1;
const PENDING_KEY = 'opentavern-native-export-pending';
const pendingExports = () => JSON.parse(storage.get(PENDING_KEY) || '[]');
const pendingExport = () => pendingExports()[0] || null;

function decodeBase64(text) {
    return Buffer.from(text, 'base64');
}

const completed = { state: 'completed', result: { success: true, where: 'downloads', filename: 'x.json' } };

// statuses: what successive getExportStatus calls answer (the last one repeats).
function makeNative(overrides = {}, statuses = [completed]) {
    const calls = [];
    const received = [];
    const offsets = [];
    const phases = [];
    let statusIndex = 0;
    const native = {
        calls,
        received,
        offsets,
        phases,
        getExportCapabilities() {
            calls.push('getExportCapabilities');
            return Promise.resolve({ success: true, protocolVersion: 2, maxExportBytes: 12, chunkBytes: 4 });
        },
        beginExport(filename, mime, expectedBytes) {
            calls.push('beginExport');
            native.beginArgs = [filename, mime, expectedBytes];
            return Promise.resolve({ success: true, exportId: 'exp_1' });
        },
        appendExportChunk(id, chunk, offset) {
            calls.push('appendExportChunk');
            received.push(decodeBase64(chunk));
            offsets.push(offset);
            return Promise.resolve({ success: true });
        },
        finishExport(id, fallbackText) {
            calls.push('finishExport');
            native.fallbackText = fallbackText;
            native.pendingAtFinish = pendingExport();
            return Promise.resolve({ success: true, state: 'active', phase: 'saving' });
        },
        getExportStatus() {
            calls.push('getExportStatus');
            const status = statuses[Math.min(statusIndex++, statuses.length - 1)];
            return typeof status === 'function' ? status() : Promise.resolve(status);
        },
        cancelExport() {
            calls.push('cancelExport');
            return Promise.resolve(true);
        },
        ...overrides
    };
    return native;
}

async function exportWith(native, blob, onProgress, options) {
    runtime.window.OpenTavernNative = native;
    return runtime.downloadViaNativeBridge(blob, 'x.json', onProgress, options);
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

// Exactly at the negotiated limit: native chunk size is honoured, bytes arrive intact with their
// offsets, and the result is the recorded status, not the reply to finishExport.
{
    const native = makeNative();
    const result = await exportWith(native, twelveBytes, null, { recordsBackup: true });
    assert.equal(result.where, 'downloads');
    assert.deepEqual(native.calls, ['getExportCapabilities', 'beginExport', 'appendExportChunk', 'appendExportChunk',
        'appendExportChunk', 'finishExport', 'getExportStatus']);
    assert.equal(native.beginArgs[2], 12, 'beginExport must receive the Blob byte length');
    assert.deepEqual([...Buffer.concat(native.received)], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.deepEqual(native.offsets, [0, 4, 8]);
    assert.equal(native.pendingAtFinish.id, 'exp_1', 'the save is remembered before it starts');
    assert.equal(native.pendingAtFinish.recordsBackup, true);
    assert.equal(pendingExport(), null, 'a settled save is forgotten');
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

// finishExport refusing to start the save surfaces its code and forgets the pending record.
{
    const native = makeNative({
        finishExport() {
            native.calls.push('finishExport');
            return Promise.resolve({ success: false, code: 'EXPORT_SIZE_MISMATCH', writtenBytes: 8, expectedBytes: 12 });
        }
    });
    await rejectsWithCode(exportWith(native, twelveBytes), 'EXPORT_SIZE_MISMATCH');
    assert.equal(native.calls.includes('getExportStatus'), false);
    assert.equal(pendingExport(), null);
}

// The recorded terminal state decides; a completed record without success === true is not a save.
for (const [status, code] of [
    [{ state: 'cancelled', result: { success: false, code: 'EXPORT_CANCELLED', stage: 'save' } }, 'EXPORT_CANCELLED'],
    [{ state: 'failed', result: { success: false, code: 'EXPORT_NO_SPACE', stage: 'save', target: 'downloads' } }, 'EXPORT_NO_SPACE'],
    [{ state: 'completed', result: { where: 'downloads', filename: 'x.json' } }, 'EXPORT_FAILED'],
    [{ state: 'completed', result: true }, 'EXPORT_FAILED']
]) {
    const native = makeNative({}, [status]);
    await rejectsWithCode(exportWith(native, twelveBytes), code);
    assert.equal(native.calls.includes('cancelExport'), false, 'a save that ended natively is not cancelled again');
    assert.equal(pendingExport(), null);
}

// While the save continues natively (choice dialog, picker left open) the page keeps waiting and shows the phase.
{
    const seen = [];
    const native = makeNative({}, [
        { state: 'active', phase: 'saving' },
        { state: 'active', phase: 'awaiting_choice' },
        { state: 'active', phase: 'awaiting_picker' },
        { state: 'active', phase: 'awaiting_picker' },
        { state: 'active', phase: 'copying' },
        { state: 'completed', result: { success: true, where: 'saf', filename: 'x.json', fallbackReason: 'no_space' } }
    ]);
    const result = await exportWith(native, twelveBytes, (phase, current) => { if (phase === 'saving') seen.push(current); });
    assert.equal(result.where, 'saf');
    assert.deepEqual(seen, [undefined, 'saving', 'awaiting_choice', 'awaiting_picker', 'awaiting_picker', 'copying']);
}

// A status call that fails now and then does not end the wait.
{
    const flaky = () => { const error = new Error('Native bridge timeout'); error.code = 'BRIDGE_TIMEOUT'; return Promise.reject(error); };
    const native = makeNative({}, [flaky, { state: 'active', phase: 'copying' }, flaky, flaky, completed]);
    assert.equal((await exportWith(native, twelveBytes)).where, 'downloads');
}

// A bridge that stops answering leaves the save unconfirmed: no cancel, and the pending record is kept.
{
    const lost = () => { const error = new Error('Native bridge timeout'); error.code = 'BRIDGE_TIMEOUT'; return Promise.reject(error); };
    const native = makeNative({}, [lost]);
    await rejectsWithCode(exportWith(native, twelveBytes), 'EXPORT_SAVE_UNCONFIRMED');
    assert.equal(native.calls.filter((call) => call === 'getExportStatus').length, 5);
    assert.equal(native.calls.includes('cancelExport'), false);
    assert.equal(pendingExport().id, 'exp_1');
    storage.clear();
}

// A finishExport timeout is unconfirmed, not a failure: no cancel is sent for a save that may still land.
{
    const native = makeNative({
        finishExport() {
            native.calls.push('finishExport');
            const error = new Error('Native bridge timeout');
            error.code = 'BRIDGE_TIMEOUT';
            return Promise.reject(error);
        }
    });
    await rejectsWithCode(exportWith(native, twelveBytes), 'EXPORT_SAVE_UNCONFIRMED');
    assert.equal(native.calls.includes('cancelExport'), false);
    assert.equal(pendingExport().id, 'exp_1');
    storage.clear();
}

// The Blob is read window by window: never whole, never more than one window at a time,
// and each window is sent as whole native chunks.
{
    runtime.NATIVE_EXPORT_READ_WINDOW_BYTES = 9; // rounded down to two 4-byte chunks
    const native = makeNative();
    const sliceSizes = [];
    const source = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const sliced = {
        size: 12,
        type: 'application/json',
        arrayBuffer() { throw new Error('the whole Blob must not be read'); },
        slice(start, end) {
            sliceSizes.push(end - start);
            return new Blob([source.slice(start, end)]);
        }
    };
    await exportWith(native, sliced);
    assert.deepEqual(sliceSizes, [8, 4]);
    assert.deepEqual(native.offsets, [0, 4, 8]);
    assert.deepEqual(native.received.map((chunk) => chunk.length), [4, 4, 4]);
    assert.deepEqual([...Buffer.concat(native.received)], [...source]);
    runtime.NATIVE_EXPORT_READ_WINDOW_BYTES = 4 * 1024 * 1024;
}

// A Blob that WebView cannot read back (e.g. its disk-backed storage is full) gets its own code.
{
    const native = makeNative();
    const unreadable = {
        size: 12,
        type: 'application/json',
        slice() {
            return {
                arrayBuffer() {
                    const error = new Error('The requested file could not be read');
                    error.name = 'NotReadableError';
                    return Promise.reject(error);
                }
            };
        }
    };
    const error = await rejectsWithCode(exportWith(native, unreadable), 'EXPORT_READ_FAILED');
    assert.equal(error.exportDetails.errorName, 'NotReadableError');
    assert.equal(native.calls.includes('appendExportChunk'), false);
    assert.equal(native.calls.at(-1), 'cancelExport');
}

// A short slice is never sent as if it were the full chunk.
{
    const native = makeNative();
    const short = { size: 12, type: 'application/json', slice() { return new Blob([new Uint8Array(3)]); } };
    const error = await rejectsWithCode(exportWith(native, short), 'EXPORT_READ_FAILED');
    assert.equal(error.exportDetails.reason, 'short_read');
    assert.equal(native.calls.includes('appendExportChunk'), false);
}

// ---------------------------------------------------------------- a save that outlived its page
async function resumeWith(native, pending) {
    runtime.window.OpenTavernNative = native;
    storage.clear();
    if (pending) storage.set(PENDING_KEY, JSON.stringify(Array.isArray(pending) ? pending : [pending]));
    runtime.backups = 0;
    await runtime.resumePendingNativeExport();
    return alerts.splice(0);
}

{
    // Nothing remembered: nothing asked, nothing shown.
    const native = makeNative();
    assert.deepEqual(await resumeWith(native, null), []);
    assert.equal(native.calls.length, 0);
}
{
    // A saved backup: reported once, and only now recorded as a backup.
    const shown = await resumeWith(makeNative(), { id: 'exp_9', filename: 'b.json', recordsBackup: true, at: Date.now() });
    assert.equal(shown.length, 1);
    assert.match(shown[0], /^export_android_previous_saved\nexport_android_saved_downloads/);
    assert.equal(runtime.backups, 1);
    assert.equal(pendingExport(), null);
}
{
    // A backup that was saved but not read back is reported, but not recorded as a backup.
    const native = makeNative({}, [{ state: 'completed', result: { success: true, where: 'saf', filename: 'b.json', verified: false } }]);
    const shown = await resumeWith(native, { id: 'exp_9', filename: 'b.json', recordsBackup: true, at: Date.now() });
    assert.equal(shown.length, 1);
    assert.match(shown[0], /export_android_saved_unverified$/);
    assert.equal(runtime.backups, 0);
}
{
    // A saved file that was not a backup does not touch the backup time.
    await resumeWith(makeNative(), { id: 'exp_9', filename: 'card.json', recordsBackup: false, at: Date.now() });
    assert.equal(runtime.backups, 0);
}
{
    // Interrupted by process death: reported with its reason and any file left behind.
    const shown = await resumeWith(makeNative({}, [{ state: 'failed', result: { success: false, code: 'EXPORT_INTERRUPTED',
        residue: { target: 'saf', filename: 'b.json' } } }]), { id: 'exp_9', filename: 'b.json', recordsBackup: true, at: Date.now() });
    assert.deepEqual(shown, ['previous_failed export_android_interrupted\nexport_android_residue']);
    assert.equal(runtime.backups, 0);
    assert.equal(pendingExport(), null);
}
{
    // No record any more: say so and stop asking.
    const shown = await resumeWith(makeNative({}, [{ state: 'unknown' }]), { id: 'exp_9', filename: 'b.json', at: Date.now() });
    assert.deepEqual(shown, ['export_android_previous_unknown']);
    assert.equal(pendingExport(), null);
}
{
    // After a restart the native side could not check the target and kept it: say so, keep asking.
    const shown = await resumeWith(makeNative({}, [{ state: 'unconfirmed', result: { success: false,
        code: 'EXPORT_SAVE_UNCONFIRMED', target: 'downloads', filename: 'b.json' } }]),
        { id: 'exp_9', filename: 'b.json', recordsBackup: true, at: Date.now() });
    assert.deepEqual(shown, ['export_android_previous_unconfirmed']);
    assert.equal(pendingExport().id, 'exp_9');
    assert.equal(runtime.backups, 0);
}
{
    // Every remembered export is settled, not only the last one.
    const native = makeNative({
        getExportStatus(id) {
            native.calls.push(id);
            return Promise.resolve(id === 'exp_a' ? completed
                : { state: 'cancelled', result: { success: false, code: 'EXPORT_CANCELLED', stage: 'save' } });
        }
    });
    const shown = await resumeWith(native, [
        { id: 'exp_a', filename: 'a.json', recordsBackup: true, at: Date.now() },
        { id: 'exp_b', filename: 'b.json', recordsBackup: true, at: Date.now() }
    ]);
    assert.deepEqual(native.calls, ['exp_a', 'exp_b']);
    assert.equal(shown.length, 2);
    assert.match(shown[0], /^export_android_previous_saved/);
    assert.equal(shown[1], 'previous_failed export_android_cancelled');
    assert.equal(runtime.backups, 1);
    assert.deepEqual(pendingExports(), []);
}
{
    // A new pending record never replaces an older one that is still unsettled.
    storage.clear();
    runtime.rememberPendingNativeExport({ id: 'exp_old', at: 1 });
    runtime.rememberPendingNativeExport({ id: 'exp_new', at: 2 });
    runtime.rememberPendingNativeExport({ id: 'exp_old', at: 3 });
    assert.deepEqual(pendingExports().map((record) => record.id), ['exp_new', 'exp_old']);
    runtime.forgetPendingNativeExport('exp_new');
    assert.deepEqual(pendingExports().map((record) => record.id), ['exp_old']);
    storage.clear();
}
{
    // The bridge does not answer: keep the record and ask again next start, unless it is a day old.
    const lost = () => Promise.reject(new Error('Native bridge timeout'));
    assert.deepEqual(await resumeWith(makeNative({}, [lost]), { id: 'exp_9', filename: 'b.json', at: Date.now() }), []);
    assert.equal(pendingExport().id, 'exp_9');
    const stale = await resumeWith(makeNative({}, [lost]), { id: 'exp_9', filename: 'b.json', at: Date.now() - 25 * 60 * 60 * 1000 });
    assert.deepEqual(stale, ['export_android_previous_unknown']);
    assert.equal(pendingExport(), null);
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
// A document written but not shown complete (non-truncating provider that cannot be read back) is
// explained as such, not as a lost bridge.
assert.equal(format('EXPORT_SAVE_UNCONFIRMED', { stage: 'save', target: 'saf', state: 'unconfirmed', filename: 'b.json' }),
    'export_android_save_unverifiable');
assert.notEqual(format('EXPORT_SAVE_UNCONFIRMED', {}), 'export_android_save_unverifiable');

const distinct = ['EXPORT_TOO_LARGE', 'EXPORT_SESSION_MISSING', 'EXPORT_INVALID_CHUNK', 'EXPORT_WRITE_FAILED',
    'EXPORT_SIZE_MISMATCH', 'EXPORT_READ_FAILED', 'EXPORT_INVALID_REQUEST', 'EXPORT_CANCELLED', 'EXPORT_SAVE_BUSY',
    'EXPORT_SAVE_UNCONFIRMED', 'EXPORT_PREPARE_FAILED', 'EXPORT_INTERRUPTED', 'EXPORT_FAILED'].map((code) => format(code, { limitBytes: 1 }));
assert.equal(new Set(distinct).size, distinct.length, 'each export failure needs its own diagnosis');
for (const message of distinct) {
    assert.doesNotMatch(message, /appendExportChunk|finishExport|beginExport/, 'internal method names are not an explanation');
}

// A target the native side could not remove is named so it can be deleted by hand.
assert.equal(format('EXPORT_SAVE_FAILED', { stage: 'save', target: 'saf', residue: { target: 'saf', filename: 'b.json' } }),
    'save_failed export_android_target_saf\nexport_android_residue');
assert.equal(format('EXPORT_CANCELLED', { residue: { target: 'app', filename: 'b.json' } }), 'export_android_cancelled\nexport_android_residue');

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
assert.doesNotMatch(alerts.pop(), /fallback|residue/);
// Saved on the fallback target, but the first target could not be removed: still say so.
runtime.showAndroidExportSuccess({ success: true, where: 'saf', filename: 'a.json', fallbackReason: 'downloads_failed',
    residue: { target: 'downloads', filename: 'a_2101.json' } }, 'a.json');
assert.match(alerts.pop(), /export_android_fallback_saved_downloads_failed\nexport_android_residue_after_save$/);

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
    // The page asks through its own dialog (UI-12); answers come from the confirm() stub above.
    showGlassConfirm(message) { return Promise.resolve(exportAllRuntime.confirm(message)); },
    console: { warn() {}, error() {} },
    Promise,
    Date,
    Blob,
    JSON,
    Object,
    state: { settings: {}, conversationOrder: ['c1'], conversations: { c1: { id: 'c1', messages: [] } }, worldBookOrder: [], characters: {}, worldBooks: {} },
    pendingPresetDraft: null,
    STATE_SCHEMA_VERSION: 1,
    MESSAGE_HISTORY_VERSION: 1,
    isPlaceholderConversation() { return false; },
    snapshotHasSubstantialUserData() { return true; },
    normalizeConversation() {},
    syncActiveResponseVersion() {},
    alertExportPrepareError(error) { exportAllRuntime.prepareErrors.push(error); },
    setExportAllBusy(busy, label) { exportAllRuntime.busyCalls++; exportAllRuntime.busyLabels.push(busy ? label : false); },
    downloadBlobFile(blob) { exportAllRuntime.downloads++; exportAllRuntime.lastBlob = blob; return exportAllRuntime.nextDownload(); },
    recordBackupMade() { exportAllRuntime.backups++; },
    prepareErrors: [],
    busyCalls: 0,
    busyLabels: [],
    setTimeout,
    clearTimeout,
    downloads: 0,
    backups: 0
};
vm.createContext(exportAllRuntime);
vm.runInContext(['exportAllConversations', 'waitForPaint', 'exportCountsAsBackup', 'settingsHaveApiKeys', 'backupSettings', 'backupJsonReplacer',
    'buildFullBackupBlob', 'isDerivedPersistenceKey', 'isUnsafePersistenceKey'].map(extractFunction).join('\n'), exportAllRuntime);

exportAllRuntime.getSafeSettingsForPersist = () => { throw new RangeError('Invalid string length'); };
await exportAllRuntime.exportAllConversations(); // resolves after the (page) confirmations
assert.equal(exportAllRuntime.prepareErrors.length, 1);
assert.equal(exportAllRuntime.prepareErrors[0].name, 'RangeError');
assert.equal(exportAllRuntime.downloads, 0);
// "Preparing" is shown before the backup is built, and cleared when building fails.
assert.deepEqual(exportAllRuntime.busyLabels, ['export_preparing', false]);
assert.equal(exportAllRuntime.backups, 0);

exportAllRuntime.getSafeSettingsForPersist = () => ({});
exportAllRuntime.nextDownload = () => Promise.reject(runtime.makeExportError('EXPORT_SAVE_UNCONFIRMED'));
await exportAllRuntime.exportAllConversations();
assert.equal(exportAllRuntime.downloads, 1);
assert.equal(exportAllRuntime.backups, 0, 'an unconfirmed save must not be recorded as a backup');

exportAllRuntime.nextDownload = () => Promise.resolve({ success: true });
exportAllRuntime.busyLabels = [];
await exportAllRuntime.exportAllConversations();
assert.equal(exportAllRuntime.backups, 1);
assert.deepEqual(exportAllRuntime.busyLabels, ['export_preparing', 'export_android_working', false]);

// Saved in full but not read back: reported as saved, not recorded as a backup.
exportAllRuntime.nextDownload = () => Promise.resolve({ success: true, where: 'saf', verified: false });
await exportAllRuntime.exportAllConversations();
assert.equal(exportAllRuntime.backups, 1, 'an unverified save is not recorded as a backup');

// waitForPaint: after the next animation frame, or after a timer when frames never come (hidden page).
{
    const frames = [];
    const paint = vm.createContext({ setTimeout, clearTimeout, Promise, requestAnimationFrame(fn) { frames.push(fn); } });
    vm.runInContext(extractFunction('waitForPaint'), paint);
    let resolved = false;
    const started = Date.now();
    const waiting = paint.waitForPaint().then(() => { resolved = true; });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(resolved, false, 'waits for the frame');
    frames.shift()();
    await waiting;
    assert.ok(Date.now() - started < 90, 'the frame ends the wait before the timer');

    const hidden = Date.now();
    await paint.waitForPaint();
    assert.ok(Date.now() - hidden >= 90, 'a page without frames waits for the timer');
}

// ---------------------------------------------------------------- full backup: API keys and streaming
{
    // API Keys stay out of full backups unless the user chose to include them, and then only
    // after confirming the warning.
    const keys = { apiKey: 'sk-main', summarizeApiKey: 'sk-sum', ttsApiKey: 'sk-tts', saveApiKey: true, saveTtsApiKey: true, model: 'm' };
    exportAllRuntime.getSafeSettingsForPersist = () => JSON.parse(JSON.stringify(keys));
    exportAllRuntime.nextDownload = () => Promise.resolve({ success: true });
    const confirms = [];
    exportAllRuntime.confirm = (message) => { confirms.push(message); return true; };

    exportAllRuntime.state.settings = { backupIncludeApiKeys: false };
    await exportAllRuntime.exportAllConversations();
    let exported = JSON.parse(await exportAllRuntime.lastBlob.text());
    assert.deepEqual([exported.settings.apiKey, exported.settings.summarizeApiKey, exported.settings.ttsApiKey], ['', '', '']);
    assert.equal(exported.settings.model, 'm');
    assert.deepEqual(confirms, [], 'no warning when keys stay out');

    exportAllRuntime.state.settings = { backupIncludeApiKeys: true };
    exportAllRuntime.confirm = (message) => { confirms.push(message); return false; };
    const downloadsBefore = exportAllRuntime.downloads;
    await exportAllRuntime.exportAllConversations();
    assert.equal(exportAllRuntime.downloads, downloadsBefore, 'declining the warning exports nothing');
    assert.deepEqual(confirms, ['backup_api_keys_confirm']);

    exportAllRuntime.confirm = () => true;
    await exportAllRuntime.exportAllConversations();
    exported = JSON.parse(await exportAllRuntime.lastBlob.text());
    assert.deepEqual([exported.settings.apiKey, exported.settings.summarizeApiKey, exported.settings.ttsApiKey], ['sk-main', 'sk-sum', 'sk-tts']);

    // Choosing to include keys when none are saved asks nothing.
    exportAllRuntime.getSafeSettingsForPersist = () => ({ apiKey: '', model: 'm' });
    exportAllRuntime.confirm = () => { throw new Error('no warning expected'); };
    await exportAllRuntime.exportAllConversations();
    exportAllRuntime.confirm = () => true;
    exportAllRuntime.state.settings = {};
}
{
    // Streamed piece by piece, the backup is the same JSON as one stringify, minus runtime-only data.
    exportAllRuntime.FULL_BACKUP_FLUSH_CHARS = 16;
    const data = {
        version: 4, type: 'opentavern-full-export', skipped: undefined,
        settings: { text: '中文 🙂 "quoted"', nested: { _mvuRuntime: 1, keep: [1, null] } },
        conversations: [
            { id: 'c1', messages: [{ role: 'user', content: 'x'.repeat(40), mvuSnapshot: { big: true } }], _mvuRuntime: {} },
            { id: 'c2', messages: [], streamingDraft: 'partial' }
        ],
        conversationOrder: ['c1', 'c2'], worldBookOrder: ['wb1'],
        characters: { alice: { name: 'Alice' }, bob: { name: 'Bob', dropped: undefined } },
        worldBooks: { wb1: { name: 'Lore', entries: [{ key: 'k', mvuSwipeSnapshots: [] }] } },
        charactersMigrated: true
    };
    const derived = new Set(['mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
    const expected = JSON.parse(JSON.stringify(data, (key, value) => derived.has(key) ? undefined : value));
    const blob = exportAllRuntime.buildFullBackupBlob(data);
    assert.equal(blob.type, 'application/json');
    assert.deepEqual(JSON.parse(await blob.text()), expected);
    const empty = { conversations: [], characters: {}, worldBooks: {} };
    assert.deepEqual(JSON.parse(await exportAllRuntime.buildFullBackupBlob(empty).text()), empty);
    exportAllRuntime.FULL_BACKUP_FLUSH_CHARS = 4 * 1024 * 1024;
}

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

    bridge.appendExportChunk('exp_1', 'AAAA', 480);
    assert.deepEqual(posted[3].args, ['exp_1', 'AAAA', 480]);
    const status = bridge.getExportStatus('exp_1');
    assert.equal(posted[4].action, 'getExportStatus');
    transport.onmessage({ data: JSON.stringify({ id: posted[4].id, ok: true, result: { state: 'active', phase: 'awaiting_picker' } }) });
    assert.equal((await status).phase, 'awaiting_picker');

    const streamBegin = bridge.beginStreamExport('large.json', 'application/json');
    assert.equal(posted[5].action, 'beginStreamExport');
    assert.deepEqual(posted[5].args, ['large.json', 'application/json']);
    transport.onmessage({ data: JSON.stringify({ id: posted[5].id, ok: true, result: { success: true, exportId: 'stream_1' } }) });
    assert.equal((await streamBegin).exportId, 'stream_1');
    const streamFinish = bridge.finishStreamExport('stream_1', 700 * 1024 * 1024, { title: 'T' });
    assert.equal(posted[6].action, 'finishStreamExport');
    assert.deepEqual(posted[6].args, ['stream_1', 700 * 1024 * 1024, { title: 'T' }]);
    transport.onmessage({ data: JSON.stringify({ id: posted[6].id, ok: true, result: { success: false, code: 'EXPORT_SIZE_MISMATCH' } }) });
    assert.equal((await streamFinish).code, 'EXPORT_SIZE_MISMATCH', 'business failures are preserved');
    const timeout = bridge.finishStreamExport('stream_1', 12);
    timers[7]();
    await assert.rejects(timeout, error => error.code === 'BRIDGE_TIMEOUT' && error.action === 'finishStreamExport');
    const rejected = bridge.beginStreamExport('x.json', 'application/json');
    transport.onmessage({ data: JSON.stringify({ id: posted[8].id, ok: false, error: 'denied' }) });
    await assert.rejects(rejected, error => error.code === 'BRIDGE_REJECTED' && error.action === 'beginStreamExport');

}
// finishExport only starts the save, so no bridge call waits for a picker.
assert.doesNotMatch(bootstrapSource, /5 \* 60 \* 1000/);

// ---------------------------------------------------------------- native source guards
// Runtime behaviour of these is covered by ExportProtocolTest (JVM) and emulator runs.
assert.match(protocolSource, /MAX_EXPORT_BYTES = 512L \* 1024L \* 1024L/);
assert.doesNotMatch(nativeBridgeSource, /long MAX_EXPORT_BYTES/, 'the limit has a single native definition');

function javaMethod(source, signature) {
    const start = source.indexOf(signature);
    assert.notEqual(start, -1, 'Missing ' + signature);
    const next = source.slice(start + signature.length).search(/\n    (?:@RequiresApi\([^)]*\)\n    )?(?:public |private |static |JSONObject |void |Outcome )[^\n]*\(/);
    return next === -1 ? source.slice(start) : source.slice(start, start + signature.length + next);
}

const beginSource = javaMethod(nativeBridgeSource, 'void beginExport(') + javaMethod(nativeBridgeSource, 'private void beginExportSession(');
assert.ok(beginSource.indexOf('parseExpectedBytes') < beginSource.indexOf('new FileOutputStream'), 'validate the declared size before creating the temporary file');
assert.ok(beginSource.indexOf('ExportProtocol.TOO_LARGE') < beginSource.indexOf('new FileOutputStream'));
assert.ok(beginSource.indexOf('hasRoomForTemp') < beginSource.indexOf('new FileOutputStream'), 'check the export volume before writing');
assert.ok(beginSource.indexOf('transferExecutor.execute') < beginSource.indexOf('new FileOutputStream'), 'file work runs off the UI thread');

const appendSource = javaMethod(nativeBridgeSource, 'private Outcome append(');
assert.ok(appendSource.indexOf('isNextChunk') < appendSource.indexOf('out.write(chunk)'), 'a repeated or reordered chunk is rejected before writing');
assert.ok(appendSource.indexOf('checkAppend') < appendSource.indexOf('out.write(chunk)'));
assert.ok(appendSource.indexOf('out.write(chunk)') < appendSource.indexOf('session.recordWrite(chunk.length'), 'count bytes only after they are written');
assert.match(javaMethod(nativeBridgeSource, 'void appendExportChunk('), /transferExecutor\.execute/);

const finishSource = javaMethod(nativeBridgeSource, 'private void finishExportSession(');
assert.match(finishSource, /session\.written\(\) != session\.expected/);
assert.match(finishSource, /moveTo\(Phase\.SAVING\)[\s\S]*saveExecutor\.execute\(\(\) -> runSave\(session\)\)/, 'the session keeps its identity while it saves');
assert.doesNotMatch(finishSource, /sessions\.remove/, 'finishExport must not drop the session before the save ends');

assert.match(javaMethod(nativeBridgeSource, 'private void runSave('), /offerChoice\(session, failed\)/, 'a failed Downloads save must ask before opening the picker');
assert.match(nativeBridgeSource, /if \(!ExportProtocol\.canRetryDownloadTarget\(e\)\)[\s\S]{0,160}throw e;/, 'same-volume retries only for rejected inserts');
const writeDownloadSource = javaMethod(nativeBridgeSource, 'private void writeDownload(');
assert.ok(writeDownloadSource.indexOf('beginCommit()') < writeDownloadSource.indexOf('IS_PENDING, 0'), 'publishing is the Downloads commit point');
assert.match(writeDownloadSource, /rows != 1/, 'the publish result is checked');
assert.match(writeDownloadSource, /new TargetWriteException\(e\)/);
assert.match(protocolSource, /canRetryDownloadTarget[\s\S]*TargetWriteException[\s\S]*CancelledException[\s\S]*isNoSpace/);

const documentSource = javaMethod(nativeBridgeSource, 'private void copyToDocument(');
assert.ok(documentSource.indexOf('measureDocument(uri)') !== -1 &&
    documentSource.indexOf('measureDocument(uri)') < documentSource.indexOf('beginCommit()'), 'the saved document length is checked after closing, before the commit point');
assert.match(documentSource, /deleteDocument\(uri\)/);
const overwriteSource = javaMethod(nativeBridgeSource, 'private DocumentOutput openForOverwrite(');
assert.match(overwriteSource, /openOutputStream\(uri, "wt"\)/);
assert.match(overwriteSource, /openOutputStream\(uri, "w"\);\s*truncates = false;/, 'the "w" fallback is known not to truncate');
// Without truncation an old tail is only ruled out by reading the length back: an unmeasurable
// document is then kept and left unconfirmed, never completed.
assert.match(documentSource, /if \(!verified && !truncated\) \{\s*finishUnconfirmed\(session\);\s*return;/);
const unconfirmedSource = javaMethod(nativeBridgeSource, 'private void finishUnconfirmed(');
assert.match(unconfirmedSource, /journal\.markUnconfirmed\(/);
assert.doesNotMatch(unconfirmedSource, /deleteDocument|markTerminal|releaseDocumentGrant|releaseGrantOnceRecorded/);
const appDirSource = javaMethod(nativeBridgeSource, 'private void saveToAppDir(');
assert.ok(appDirSource.indexOf('.partial') < appDirSource.indexOf('renameTo(dest)'), 'the app directory copy is renamed into place');
assert.match(appDirSource, /dest\.exists\(\) \|\| !partial\.renameTo\(dest\)/, 'an existing file is never replaced');

// Declining the fallback dialog is a cancel; being unable to show it keeps the Downloads failure.
assert.match(javaMethod(nativeBridgeSource, 'private void declineChoice('), /Outcome\.of\(ExportProtocol\.CANCELLED,[\s\S]*?"declinedFallback"/);
const choiceSource = javaMethod(nativeBridgeSource, 'private void showPendingChoice(');
assert.match(choiceSource, /setNegativeButton\([^\n]*declineChoice\(choice\)\)/);
assert.match(choiceSource, /setOnCancelListener\(dialog -> declineChoice\(choice\)\)/);
assert.match(choiceSource, /catch \(Exception e\) \{[\s\S]*?finishSession\(choice\.session, Phase\.FAILED, choice\.failed\)/);

// A late picker result for a finished session removes the document the picker just created.
assert.match(javaMethod(nativeBridgeSource, 'public void onSaveDocumentResult('), /session == null \|\| session\.phase\(\) != Phase\.AWAITING_PICKER[\s\S]*deleteDocument\(uri\)/);
// One unfinished export at a time, checked where exports start.
assert.ok(beginSource.indexOf('hasUnfinishedExport()') < beginSource.indexOf('new FileOutputStream'));
assert.match(beginSource, /hasUnfinishedExport\(\)\) \{[\s\S]*?ExportProtocol\.SAVE_BUSY/);
assert.match(javaMethod(nativeBridgeSource, 'private void offerChoice('), /pendingChoice\.session != session[\s\S]*?SAVE_BUSY/, 'a pending choice is never replaced');
// Journal records that recovery depends on reach disk before any external write.
assert.match(beginSource, /if \(!\(streaming \? journal\.markStreamActive\(id, safe\) : journal\.markActive\(id, expected, safe\)\)\)/);
assert.ok(javaMethod(nativeBridgeSource, 'private SaveResult saveToPublicDownloads(').indexOf('journal.setTarget') <
    javaMethod(nativeBridgeSource, 'private SaveResult saveToPublicDownloads(').indexOf('resolver.insert('), 'the Downloads name is registered before the insert');
assert.ok(writeDownloadSource.indexOf('journal.setTarget') < writeDownloadSource.indexOf('openOutputStream(item)'));
assert.ok(documentSource.indexOf('journal.setTarget') < documentSource.indexOf('openForOverwrite(uri)'));
assert.ok(appDirSource.indexOf('journal.setTarget') < appDirSource.indexOf('new FileOutputStream(partial)'));
assert.match(journalSource, /boolean markActive\([\s\S]*?return saveNow\(\);/);
assert.match(journalSource, /boolean setTarget\([\s\S]*?return saveNow\(\);/);
assert.match(journalSource, /private boolean saveNow\(\) \{[\s\S]*?\.commit\(\)/);
// Recovery removes only what it positively saw as incomplete.
const recoverSource = javaMethod(nativeBridgeSource, 'private void recoverAfterRestart(');
assert.match(recoverSource, /case INCOMPLETE:[\s\S]*?removeTarget\(/);
assert.match(recoverSource, /default:[\s\S]*?journal\.markUnconfirmed\(/);
const unknownCase = recoverSource.slice(recoverSource.indexOf('default:'), recoverSource.indexOf('break;', recoverSource.indexOf('default:')));
assert.doesNotMatch(unknownCase, /removeTarget|delete/, 'an unchecked target is never removed');
assert.match(javaMethod(nativeBridgeSource, 'private Probe probeDownload('), /cursor == null[\s\S]*?downloadState\(false/);
// Found only by name (no URI recorded yet): nothing was written, so it is never "saved", and
// only this export's own empty insert may be removed.
const unwrittenSource = javaMethod(nativeBridgeSource, 'private Probe probeUnwrittenDownload(');
assert.match(unwrittenSource, /ExportRecovery\.unwrittenInsert\(/);
assert.doesNotMatch(unwrittenSource, /downloadState|SAVED/);
assert.match(unwrittenSource, /registeredAt < 0\)[\s\S]*?TargetState\.UNKNOWN/);
assert.match(javaMethod(nativeBridgeSource, 'private static JSONObject downloadsTarget('), /"registeredAt", System\.currentTimeMillis\(\)/);

// Temporary files leave cacheDir, which the system clears under storage pressure.
assert.match(nativeBridgeSource, /getNoBackupFilesDir\(\), "exports"/);
assert.match(javaMethod(nativeBridgeSource, 'private void recoverAfterRestart('), /deleteChildren\(exportsDir\)/);
assert.doesNotMatch(nativeBridgeSource, /shutdownNow/, 'saves are stopped cooperatively, not by interrupting the executor');

assert.match(mainActivitySource, /case "getExportCapabilities":/);
assert.match(mainActivitySource, /case "getExportStatus":/);
assert.match(mainActivitySource, /beginExport\(args\.optString\(0, ""\), args\.optString\(1, ""\), args\.opt\(2\), reply\)/);
assert.match(mainActivitySource, /appendExportChunk\(args\.optString\(0, ""\), args\.optString\(1, ""\), args\.opt\(2\), reply\)/);
assert.match(mainActivitySource, /finishExport\(args\.optString\(0, ""\), args\.optJSONObject\(1\), reply\)/);
assert.match(mainActivitySource, /OtAndroidBridge\.get\(this\)\.onSaveDocumentResult/, 'picker results reach the process-wide export service');
assert.match(mainActivitySource, /nativeBridge\.detach\(exportHost\)/);
assert.doesNotMatch(mainActivitySource, /finishRequestId, false, null, error/, 'finish failures travel as business results');

console.log('android-export-protocol: all assertions passed');

// Stream wiring checks supplement the behavioural JVM and transport tests.
assert.match(protocolSource, /PROTOCOL_VERSION = 4/);
assert.match(javaMethod(nativeBridgeSource, 'JSONObject getExportCapabilities('), /"streamExportVersion", ExportProtocol.STREAM_EXPORT_VERSION/);
assert.match(javaMethod(nativeBridgeSource, 'void beginStreamExport('), /-1, true, reply/);
assert.match(mainActivitySource, /finishStreamExport\(args\.optString\(0, ""\), args\.opt\(1\), args\.optJSONObject\(2\), reply\)/);
assert.match(mainActivitySource, /beginStreamExport\(args\.optString\(0, ""\), args\.optString\(1, ""\), reply\)/);
assert.ok(appendSource.indexOf('validEncodedChunk') < appendSource.indexOf('Base64.decode'));
assert.ok(appendSource.indexOf('needsSpaceCheck') < appendSource.indexOf('out.write(chunk)'));
assert.match(appendSource, /session.streaming \? ExportProtocol.checkStreamAppend/);
assert.ok(finishSource.indexOf('out.close()') < finishSource.indexOf('journal.sealStream'));
assert.ok(finishSource.indexOf('journal.sealStream') < finishSource.indexOf('session.seal('));
assert.ok(finishSource.indexOf('session.seal(') < finishSource.indexOf('moveTo(Phase.SAVING)'));
assert.match(recoverSource, /expected < 0 \? Probe.of\(TargetState.UNKNOWN\)/);

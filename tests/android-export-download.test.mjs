/**
 * Android full-export must save a real file (or show a real error).
 * The old "export triggered, check Downloads" path hid native failures
 * behind a blob <a download> that WebView ignores.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const mainActivitySource = fs.readFileSync(
    path.join(root, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'hajimides', 'opentavern', 'MainActivity.java'),
    'utf8'
);
const nativeBridgeSource = fs.readFileSync(
    path.join(root, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'hajimides', 'opentavern', 'OtAndroidBridge.java'),
    'utf8'
);
const androidBootstrapSource = fs.readFileSync(
    path.join(root, 'mobile', 'scripts', 'ot-android-bootstrap.js'),
    'utf8'
);

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const from = source.slice(Math.max(0, start - 6), start) === 'async ' ? start - 6 : start;
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(from, next).trim();
}

const exportAllSource = extractFunction('exportAllConversations');
const downloadBlobSource = extractFunction('downloadBlobFile');
const downloadJsonSource = extractFunction('downloadJsonFile');
const stringifySource = extractFunction('stringifyExportJson');
const worldInfoExportSource = extractFunction('exportCurrentWorldInfo');

const androidBranchStart = downloadBlobSource.indexOf('if (isAndroidShellDownload())');
const androidBranchEnd = downloadBlobSource.indexOf('fallbackAnchorDownload');
assert.ok(androidBranchStart >= 0 && androidBranchEnd > androidBranchStart, 'Android branch must run before desktop anchor download');
const androidBranch = downloadBlobSource.slice(androidBranchStart, androidBranchEnd);
assert.doesNotMatch(androidBranch, /export_android_hint/, 'Android failures must not claim export already triggered');
assert.doesNotMatch(androidBranch, /fallbackAnchorDownload/, 'Android shell must not fall back to ignored blob downloads');
assert.doesNotMatch(androidBranch, /downloadViaWebShare/, 'Android shell must not pretend Web Share saved a file');
assert.match(androidBranch, /export_android_unsupported/);
assert.match(androidBranch, /formatAndroidExportError/);
assert.match(downloadBlobSource, /showAndroidExportSuccess/);

assert.match(exportAllSource, /setExportAllBusy\(true/);
// The busy label is set, and painted, before the synchronous build of the backup.
assert.ok(exportAllSource.indexOf("setExportAllBusy(true, t('export_preparing')") >= 0);
assert.ok(exportAllSource.indexOf("setExportAllBusy(true, t('export_preparing')") < exportAllSource.indexOf('waitForPaint().then('));
assert.ok(exportAllSource.indexOf('waitForPaint().then(') < exportAllSource.indexOf('buildFullBackupBlob(exportData)'));
assert.match(exportAllSource, /\.then\(\s*function\s*\(\s*(?:result\s*)?\)\s*\{[\s\S]*recordBackupMade/);
assert.doesNotMatch(
    exportAllSource.replace(/\.then\(\s*function\s*\(\s*(?:result\s*)?\)\s*\{[\s\S]*recordBackupMade[\s\S]*\}\s*\)/, ''),
    /recordBackupMade/,
    'Backup timestamp must wait for downloadJsonFile to succeed'
);

assert.match(exportAllSource, /exportCountsAsBackup\(result\)\) recordBackupMade\(\)/, 'an unverified save is not a backup');
assert.match(worldInfoExportSource, /exportCountsAsBackup\(result\)\) recordBackupMade\(\)/);
assert.match(worldInfoExportSource, /\.then\(\s*function\s*\(\s*(?:result\s*)?\)\s*\{[\s\S]*recordBackupMade/);
assert.match(stringifySource, /JSON\.stringify\(data\)/);
assert.match(stringifySource, /JSON\.stringify\(data,\s*null,\s*2\)/);
assert.match(downloadJsonSource, /stringifyExportJson\(data\)/);

assert.match(nativeBridgeSource, /ACTION_CREATE_DOCUMENT/);
assert.match(nativeBridgeSource, /RELATIVE_PATH/);
assert.match(nativeBridgeSource, /DIRECTORY_DOWNLOADS \+ "\/OpenTavern"/);
assert.match(nativeBridgeSource, /saveExecutor\.execute/);
assert.match(nativeBridgeSource, /transferExecutor\.execute/);
assert.match(nativeBridgeSource, /main\.post\(\(\) -> reply\.send\(result\)\)/);
assert.match(nativeBridgeSource, /void finishExport\(/);
assert.match(nativeBridgeSource, /interface Reply/);
assert.doesNotMatch(nativeBridgeSource, /Intent\.createChooser/);
assert.doesNotMatch(nativeBridgeSource, /@JavascriptInterface/);
assert.match(nativeBridgeSource, /IS_PENDING/);
assert.match(nativeBridgeSource, /deleteDownload\(item\)/);

assert.match(mainActivitySource, /port == 443/);
assert.match(mainActivitySource, /Native bridge request rejected/);
assert.match(mainActivitySource, /postNativeBridgeResponse\(replyProxy, requestId, false, null, "Native bridge request rejected"\)/);
assert.match(mainActivitySource, /respondNow = false/);
assert.match(mainActivitySource, /saveDocumentLauncher/);
assert.doesNotMatch(mainActivitySource, /addJavascriptInterface/);

assert.match(androidBootstrapSource, /timeoutMsForAction/);
const timeoutFunction = androidBootstrapSource.match(/function timeoutMsForAction\(action\) \{[\s\S]*?\n    \}/);
assert.ok(timeoutFunction);
const timeoutFor = vm.runInNewContext('(' + timeoutFunction[0] + ')');
for (const action of ['appendExportChunk', 'finishExport', 'finishStreamExport']) {
    assert.equal(timeoutFor(action), 60 * 1000);
}
for (const action of ['beginExport', 'beginStreamExport', 'getExportStatus']) {
    assert.equal(timeoutFor(action), 30 * 1000);
}

function i18n(key) {
    return {
        export_android_cancelled: '已取消保存。',
        export_android_failed: '导出失败：{error}',
        export_android_saved_downloads: '已保存到「下载 / OpenTavern / {filename}」',
        export_android_saved_saf: '已保存：{filename}',
        export_android_saved_app: '已保存到应用目录：{filename}',
        export_android_unsupported: '当前 WebView 不支持原生导出。请更新 Android System WebView 或 APK。',
        export_failed: '导出失败'
    }[key] || key;
}

const alerts = [];
const runtime = {
    window: { __OT_IS_ANDROID_SHELL__: false, OpenTavernNative: undefined },
    t: i18n,
    alert(message) { alerts.push(String(message)); },
    console: { warn() {}, error() {} },
    Promise,
    JSON,
    String,
    Error,
    Blob: class Blob {
        constructor(parts) {
            this._text = (parts || []).join('');
            this.type = 'application/json';
            this.size = this._text.length;
        }
    }
};
vm.createContext(runtime);
vm.runInContext(
    extractFunction('isAndroidShellDownload') + '\n' +
    extractFunction('stringifyExportJson') + '\n' +
    extractFunction('formatAndroidExportError') + '\n' +
    extractFunction('describeExportResidue') + '\n' +
    extractFunction('showAndroidExportSuccess'),
    runtime
);

assert.equal(runtime.stringifyExportJson({ a: 1 }), JSON.stringify({ a: 1 }, null, 2));
runtime.window.__OT_IS_ANDROID_SHELL__ = true;
assert.equal(runtime.stringifyExportJson({ a: 1 }), JSON.stringify({ a: 1 }));
assert.equal(runtime.formatAndroidExportError(new Error('cancelled')), '已取消保存。');
assert.equal(runtime.formatAndroidExportError(new Error('MediaStore insert failed')), '导出失败：MediaStore insert failed');
runtime.showAndroidExportSuccess({ where: 'downloads', filename: 'opentavern_all_2026-09-21_0819.json' });
assert.equal(alerts.pop(), '已保存到「下载 / OpenTavern / opentavern_all_2026-09-21_0819.json」');
// A save that could not be read back says so instead of looking like a checked one.
runtime.showAndroidExportSuccess({ where: 'saf', filename: 'b.json', verified: false });
assert.equal(alerts.pop(), '已保存：b.json\nexport_android_saved_unverified');
runtime.showAndroidExportSuccess({ where: 'saf', filename: 'b.json' });
assert.equal(alerts.pop(), '已保存：b.json');

const downloadRuntime = {
    window: { __OT_IS_ANDROID_SHELL__: true, OpenTavernNative: undefined },
    t: i18n,
    alert(message) { alerts.push(String(message)); },
    console: { warn() {}, error() {} },
    Promise,
    JSON,
    String,
    Error,
    isAndroidShellDownload() { return true; },
    formatAndroidExportError: runtime.formatAndroidExportError,
    showAndroidExportSuccess: runtime.showAndroidExportSuccess,
    fallbackAnchorDownload() { downloadRuntime.anchor = true; },
    downloadViaWebShare() { downloadRuntime.shared = true; return Promise.resolve(true); },
    downloadViaNativeBridge() { return Promise.resolve({ where: 'downloads', filename: 'ok.json' }); }
};
vm.createContext(downloadRuntime);
vm.runInContext(extractFunction('downloadBlobFile'), downloadRuntime);

await assert.rejects(
    () => downloadRuntime.downloadBlobFile({ type: 'application/json' }, 'x.json'),
    /OpenTavernNative unavailable/
);
assert.equal(alerts.pop(), '当前 WebView 不支持原生导出。请更新 Android System WebView 或 APK。');
assert.equal(downloadRuntime.anchor, undefined);
assert.equal(downloadRuntime.shared, undefined);

downloadRuntime.window.OpenTavernNative = {
    beginExport() { return Promise.resolve('exp-1'); }
};
const saved = await downloadRuntime.downloadBlobFile({ type: 'application/json' }, 'x.json');
assert.equal(saved.where, 'downloads');
assert.match(alerts.pop(), /已保存到「下载 \/ OpenTavern \/ ok.json」/);

downloadRuntime.downloadViaNativeBridge = () => Promise.reject(new Error('Native bridge timeout'));
await assert.rejects(
    () => downloadRuntime.downloadBlobFile({ type: 'application/json' }, 'x.json'),
    /Native bridge timeout/
);
assert.equal(alerts.pop(), '导出失败：Native bridge timeout');
assert.doesNotMatch(alerts.join('\n'), /导出已触发/);

const rejectCalls = [];
const rejectTransport = {
    onmessage: null,
    postMessage(raw) {
        const request = JSON.parse(raw);
        rejectCalls.push(request.action);
        this.onmessage({
            data: JSON.stringify({ id: request.id, ok: false, error: 'cancelled' })
        });
    }
};
const bootstrapWindow = { OpenTavernNativeTransport: rejectTransport };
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
await assert.rejects(
    () => bootstrapWindow.OpenTavernNative.finishExport('export-1'),
    /cancelled/
);
assert.deepEqual(rejectCalls, ['finishExport']);

console.log('android-export-download: all assertions passed');

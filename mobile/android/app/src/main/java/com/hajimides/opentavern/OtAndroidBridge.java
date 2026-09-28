package com.hajimides.opentavern;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import com.hajimides.opentavern.ExportProtocol.SourceReadException;
import com.hajimides.opentavern.ExportProtocol.TargetWriteException;

/**
 * JS bridge for saving exported files from the WebView.
 *
 * Android WebView ignores the HTML {@code a[download]} attribute for blob/data URLs,
 * so conversation/character export must go through a native path.
 *
 * Transfer is chunked (base64) to stay under the Binder transaction size limit.
 * The cache file is closed quickly; copying into public storage happens off the UI
 * thread so the JS reply is not blocked by MediaStore or a save-as picker.
 *
 * Every export action returns a business result: {@code {success:true, ...}} or
 * {@code {success:false, code:"EXPORT_*", ...}}. The bridge-level {@code ok} flag
 * only says whether the call itself ran; see {@link ExportProtocol} for the codes.
 */
public final class OtAndroidBridge {
    private static final String TAG = "OTAndroidBridge";

    interface ResultCallback {
        void onResult(JSONObject result);
    }

    interface SaveAsLauncher {
        void launch(Intent intent);
    }

    private final Activity activity;
    private final SaveAsLauncher saveAsLauncher;
    private final Map<String, PendingExport> pending = new ConcurrentHashMap<>();
    private final ExecutorService exportExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "ot-export");
        thread.setDaemon(true);
        return thread;
    });
    private final Object safLock = new Object();
    private PendingSaf pendingSaf;

    private static final class PendingExport {
        final String filename;
        final String mimeType;
        final File file;
        final FileOutputStream out;
        final long expected;
        long written;

        PendingExport(String filename, String mimeType, File file, FileOutputStream out, long expected) {
            this.filename = filename;
            this.mimeType = mimeType;
            this.file = file;
            this.out = out;
            this.expected = expected;
        }
    }

    private static final class PendingSaf {
        final File file;
        final String filename;
        final String mimeType;
        final String fallbackReason;
        final ResultCallback callback;

        PendingSaf(File file, String filename, String mimeType, String fallbackReason, ResultCallback callback) {
            this.file = file;
            this.filename = filename;
            this.mimeType = mimeType;
            this.fallbackReason = fallbackReason;
            this.callback = callback;
        }
    }

    public OtAndroidBridge(Activity activity, SaveAsLauncher saveAsLauncher) {
        this.activity = activity;
        this.saveAsLauncher = saveAsLauncher;
    }

    public JSONObject getExportCapabilities() {
        JSONArray targets = new JSONArray();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            targets.put("downloads");
        }
        targets.put("saf");
        targets.put("app");
        return outcome(null,
                "protocolVersion", ExportProtocol.PROTOCOL_VERSION,
                "errorProtocolVersion", ExportProtocol.ERROR_PROTOCOL_VERSION,
                "maxExportBytes", ExportProtocol.MAX_EXPORT_BYTES,
                "chunkBytes", ExportProtocol.CHUNK_BYTES,
                "saveTargets", targets);
    }

    public JSONObject beginExport(String filename, String mimeType, Object expectedBytes) {
        // Validate the declared size before touching the disk.
        long expected = ExportProtocol.parseExpectedBytes(expectedBytes);
        if (expected < 0) {
            Log.w(TAG, "export stage=begin rejected: invalid expected size");
            return outcome(ExportProtocol.INVALID_REQUEST);
        }
        if (expected > ExportProtocol.MAX_EXPORT_BYTES) {
            Log.w(TAG, "export stage=begin rejected: expected=" + expected
                    + " limit=" + ExportProtocol.MAX_EXPORT_BYTES);
            return outcome(ExportProtocol.TOO_LARGE,
                    "expectedBytes", expected, "limitBytes", ExportProtocol.MAX_EXPORT_BYTES);
        }
        try {
            String safe = sanitizeFilename(filename);
            String mime = (mimeType == null || mimeType.trim().isEmpty())
                    ? "application/octet-stream"
                    : mimeType.trim();

            File dir = new File(activity.getCacheDir(), "exports");
            if (!dir.exists() && !dir.mkdirs()) {
                Log.e(TAG, "export stage=begin cannot create cache dir");
                return outcome(ExportProtocol.WRITE_FAILED, "stage", "begin");
            }

            // Unique on-disk name to avoid collisions; display name stays as filename.
            String id = "exp_" + UUID.randomUUID().toString().replace("-", "");
            File file = new File(dir, id + "_" + safe);
            FileOutputStream out = new FileOutputStream(file);
            pending.put(id, new PendingExport(safe, mime, file, out, expected));
            return outcome(null, "exportId", id, "limitBytes", ExportProtocol.MAX_EXPORT_BYTES);
        } catch (Exception e) {
            Log.e(TAG, "export stage=begin failed error=" + e.getClass().getSimpleName(), e);
            return outcome(ExportProtocol.isNoSpace(e) ? ExportProtocol.NO_SPACE : ExportProtocol.WRITE_FAILED,
                    "stage", "begin");
        }
    }

    public JSONObject appendExportChunk(String exportId, String base64Chunk) {
        PendingExport pe = pending.get(exportId);
        if (pe == null) {
            return outcome(ExportProtocol.SESSION_MISSING);
        }
        byte[] chunk;
        try {
            chunk = base64Chunk == null ? new byte[0] : Base64.decode(base64Chunk, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            chunk = new byte[0];
        }
        synchronized (pe) {
            if (chunk.length == 0) {
                Log.w(TAG, "export stage=append id=" + exportId + " invalid chunk written=" + pe.written);
                discard(exportId, pe);
                return outcome(ExportProtocol.INVALID_CHUNK, "writtenBytes", pe.written);
            }
            String limitError = ExportProtocol.checkAppend(pe.written, chunk.length, pe.expected);
            if (limitError != null) {
                Log.w(TAG, "export stage=append id=" + exportId + " " + limitError + " written=" + pe.written
                        + " chunk=" + chunk.length + " expected=" + pe.expected);
                discard(exportId, pe);
                return ExportProtocol.TOO_LARGE.equals(limitError)
                        ? outcome(limitError, "writtenBytes", pe.written, "limitBytes", ExportProtocol.MAX_EXPORT_BYTES)
                        : outcome(limitError, "writtenBytes", pe.written, "expectedBytes", pe.expected);
            }
            try {
                pe.out.write(chunk);
            } catch (IOException e) {
                boolean noSpace = ExportProtocol.isNoSpace(e);
                Log.e(TAG, "export stage=append id=" + exportId + " write failed written=" + pe.written
                        + " noSpace=" + noSpace + " error=" + e.getClass().getSimpleName());
                discard(exportId, pe);
                return outcome(noSpace ? ExportProtocol.NO_SPACE : ExportProtocol.WRITE_FAILED,
                        "stage", "transfer", "writtenBytes", pe.written);
            }
            // Count bytes only once they are actually written.
            pe.written += chunk.length;
            return outcome(null, "writtenBytes", pe.written);
        }
    }

    public void finishExport(String exportId, JSONObject fallbackText, ResultCallback callback) {
        if (callback == null) {
            cancelExport(exportId);
            return;
        }
        PendingExport pe = pending.remove(exportId);
        if (pe == null) {
            reply(callback, outcome(ExportProtocol.SESSION_MISSING));
            return;
        }
        try {
            synchronized (pe) {
                pe.out.flush();
                pe.out.close();
            }
        } catch (Exception e) {
            boolean noSpace = ExportProtocol.isNoSpace(e);
            Log.e(TAG, "export stage=finish id=" + exportId + " close failed noSpace=" + noSpace
                    + " error=" + e.getClass().getSimpleName());
            deleteQuietly(pe.file);
            reply(callback, outcome(noSpace ? ExportProtocol.NO_SPACE : ExportProtocol.WRITE_FAILED,
                    "stage", "transfer"));
            return;
        }
        if (pe.written != pe.expected) {
            Log.w(TAG, "export stage=finish id=" + exportId + " size mismatch written=" + pe.written
                    + " expected=" + pe.expected);
            deleteQuietly(pe.file);
            reply(callback, outcome(ExportProtocol.SIZE_MISMATCH,
                    "writtenBytes", pe.written, "expectedBytes", pe.expected));
            return;
        }

        final File file = pe.file;
        final String filename = pe.filename;
        final String mime = pe.mimeType;

        exportExecutor.execute(() -> {
            SaveResult saved = null;
            Exception failure = null;
            try {
                saved = saveToPublicDownloads(filename, file, mime);
            } catch (Exception e) {
                failure = e;
            }
            if (saved != null) {
                deleteQuietly(file);
                notifySuccess(callback, "downloads", saved.filename, null);
                return;
            }
            if (failure == null) {
                // No MediaStore Downloads before Android 10: the picker is the primary target, not a fallback.
                activity.runOnUiThread(() -> launchSaveAs(file, filename, mime, null, callback));
                return;
            }
            final JSONObject failed = saveFailure("downloads", failure);
            Log.w(TAG, "export stage=save target=downloads failed code=" + failed.optString("code")
                    + " error=" + failure.getClass().getSimpleName());
            if (failure instanceof SourceReadException) {
                deleteQuietly(file);
                reply(callback, failed);
                return;
            }
            activity.runOnUiThread(() -> confirmSaveAsFallback(file, filename, mime, failed, fallbackText, callback));
        });
    }

    public void cancelExport(String exportId) {
        PendingExport pe = pending.remove(exportId);
        if (pe != null) {
            closeAndDelete(pe);
        }
    }

    public void onSaveDocumentResult(int resultCode, Intent data) {
        final PendingSaf saf;
        synchronized (safLock) {
            saf = pendingSaf;
            pendingSaf = null;
        }
        if (saf == null) {
            return;
        }
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            deleteQuietly(saf.file);
            reply(saf.callback, outcome(ExportProtocol.CANCELLED));
            return;
        }

        final Uri dest = data.getData();
        exportExecutor.execute(() -> {
            try {
                copyToUri(dest, saf.file);
                deleteQuietly(saf.file);
                notifySuccess(saf.callback, "saf", saf.filename, saf.fallbackReason);
            } catch (Exception e) {
                Log.e(TAG, "SAF write failed", e);
                deleteQuietly(saf.file);
                reply(saf.callback, saveFailure("saf", e));
            }
        });
    }

    public void shutdown() {
        exportExecutor.shutdownNow();
    }

    /**
     * Downloads could not take the file. Explain why and let the user decide whether to
     * pick another location; never switch to the save-as picker silently.
     */
    private void confirmSaveAsFallback(File file, String filename, String mime, JSONObject failed,
                                       JSONObject text, ResultCallback callback) {
        boolean noSpace = ExportProtocol.NO_SPACE.equals(failed.optString("code"));
        AtomicBoolean settled = new AtomicBoolean(false);
        // The user saw why Downloads failed and chose not to save elsewhere: that is a cancel.
        // The original failure stays available for diagnostics.
        Runnable cancel = () -> {
            if (settled.compareAndSet(false, true)) {
                deleteQuietly(file);
                reply(callback, outcome(ExportProtocol.CANCELLED,
                        "stage", "save", "declinedFallback", failed.optString("code")));
            }
        };
        // No dialog could be shown, so the user never decided: report the Downloads failure itself.
        Runnable fail = () -> {
            if (settled.compareAndSet(false, true)) {
                deleteQuietly(file);
                reply(callback, failed);
            }
        };
        if (activity.isFinishing() || activity.isDestroyed()) {
            fail.run();
            return;
        }
        try {
            new AlertDialog.Builder(activity)
                    .setTitle(uiText(text, "title", "Could not save to Downloads"))
                    .setMessage(noSpace
                            ? uiText(text, "noSpaceMessage",
                                    "There is not enough storage space for Downloads. Choose another location to save the backup, or cancel and free up space.")
                            : uiText(text, "downloadsFailedMessage",
                                    "The backup could not be saved to Downloads. Choose another location to save it, or cancel."))
                    .setPositiveButton(uiText(text, "chooseLabel", "Choose location"), (dialog, which) -> {
                        if (settled.compareAndSet(false, true)) {
                            launchSaveAs(file, filename, mime, noSpace ? "no_space" : "downloads_failed", callback);
                        }
                    })
                    .setNegativeButton(uiText(text, "cancelLabel", "Cancel"), (dialog, which) -> cancel.run())
                    .setOnCancelListener(dialog -> cancel.run())
                    .show();
        } catch (Exception e) {
            Log.e(TAG, "export stage=save fallback dialog failed error=" + e.getClass().getSimpleName());
            fail.run();
        }
    }

    private void launchSaveAs(File file, String filename, String mime, String fallbackReason, ResultCallback callback) {
        synchronized (safLock) {
            if (pendingSaf != null) {
                deleteQuietly(file);
                reply(callback, outcome(ExportProtocol.SAVE_BUSY));
                return;
            }
            pendingSaf = new PendingSaf(file, filename, mime, fallbackReason, callback);
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType((mime == null || mime.trim().isEmpty()) ? "application/json" : mime);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        try {
            saveAsLauncher.launch(intent);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "ACTION_CREATE_DOCUMENT unavailable", e);
            synchronized (safLock) {
                pendingSaf = null;
            }
            exportExecutor.execute(() -> saveToAppDirAndNotify(file, filename, callback));
        } catch (Exception e) {
            Log.e(TAG, "Failed to launch save-as picker", e);
            synchronized (safLock) {
                pendingSaf = null;
            }
            deleteQuietly(file);
            reply(callback, outcome(ExportProtocol.SAVE_FAILED,
                    "stage", "save", "target", "saf", "reason", "picker_failed"));
        }
    }

    private void saveToAppDirAndNotify(File source, String filename, ResultCallback callback) {
        try {
            File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) {
                dir = new File(activity.getFilesDir(), "downloads");
            }
            if (!dir.exists() && !dir.mkdirs()) {
                throw new Exception("Cannot create app downloads dir");
            }
            File dest = new File(dir, uniqueExportFilename(filename));
            copyFile(source, dest);
            deleteQuietly(source);
            notifySuccess(callback, "app", dest.getName(), "picker_unavailable");
        } catch (Exception e) {
            Log.e(TAG, "App-dir export failed", e);
            deleteQuietly(source);
            reply(callback, saveFailure("app", e));
        }
    }

    private void notifySuccess(ResultCallback callback, String where, String filename, String fallbackReason) {
        JSONObject result = outcome(null, "where", where, "filename", filename, "fallbackReason", fallbackReason);
        activity.runOnUiThread(() -> {
            Toast.makeText(activity, "Saved: " + filename, Toast.LENGTH_LONG).show();
            callback.onResult(result);
        });
    }

    private void reply(ResultCallback callback, JSONObject result) {
        activity.runOnUiThread(() -> callback.onResult(result));
    }

    private void discard(String exportId, PendingExport pe) {
        pending.remove(exportId, pe);
        closeAndDelete(pe);
    }

    private static JSONObject saveFailure(String target, Exception e) {
        if (e instanceof SourceReadException) {
            return outcome(ExportProtocol.SAVE_FAILED, "stage", "save", "target", target, "reason", "source");
        }
        return outcome(ExportProtocol.isNoSpace(e) ? ExportProtocol.NO_SPACE : ExportProtocol.SAVE_FAILED,
                "stage", "save", "target", target);
    }

    /** Business result: {success:true, ...fields} or {success:false, code, ...fields}. */
    private static JSONObject outcome(String errorCode, Object... fields) {
        JSONObject result = new JSONObject();
        try {
            result.put("success", errorCode == null);
            if (errorCode != null) {
                result.put("code", errorCode);
            }
            for (int i = 0; i + 1 < fields.length; i += 2) {
                // A null value leaves the field out.
                result.put((String) fields[i], fields[i + 1]);
            }
        } catch (JSONException e) {
            // Keys are literals and values are strings, integers, booleans or arrays.
            Log.e(TAG, "Failed to build export result", e);
        }
        return result;
    }

    private static String uiText(JSONObject text, String key, String fallback) {
        String value = text == null ? "" : text.optString(key, "").trim();
        return value.isEmpty() ? fallback : value;
    }

    private static final class SaveResult {
        final Uri uri;
        final String filename;

        SaveResult(Uri uri, String filename) {
            this.uri = uri;
            this.filename = filename;
        }
    }

    /** Returns null before Android 10, where MediaStore Downloads does not exist. */
    private SaveResult saveToPublicDownloads(String filename, File source, String mime) throws Exception {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return null;
        }
        String displayName = uniqueExportFilename(filename);
        String[] paths = new String[] {
                Environment.DIRECTORY_DOWNLOADS + "/OpenTavern",
                Environment.DIRECTORY_DOWNLOADS
        };
        String primaryMime = (mime == null || mime.trim().isEmpty()) ? "application/json" : mime.trim();
        String[] mimes = new String[] { primaryMime, "application/octet-stream" };
        Exception last = null;
        for (String relativePath : paths) {
            for (String tryMime : mimes) {
                try {
                    Uri uri = insertDownload(displayName, tryMime, relativePath, source);
                    return new SaveResult(uri, displayName);
                } catch (Exception e) {
                    if (!ExportProtocol.canRetryDownloadTarget(e)) {
                        // Only a rejected insert depends on the path or MIME type; anything else would copy again.
                        throw e;
                    }
                    last = e;
                    Log.w(TAG, "MediaStore insert failed path=" + relativePath + " mime=" + tryMime + ": " + e.getMessage());
                }
            }
        }
        throw last != null ? last : new IOException("MediaStore save failed");
    }

    private Uri insertDownload(String filename, String mime, String relativePath, File source) throws Exception {
        ContentResolver resolver = activity.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
        values.put(MediaStore.Downloads.MIME_TYPE, mime);
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        values.put(MediaStore.Downloads.RELATIVE_PATH, relativePath);
        Uri item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (item == null) {
            throw new Exception("MediaStore insert failed");
        }
        // Past this point the target exists: any failure is a write/publish failure, not a path or MIME problem.
        try {
            try (FileInputStream in = openSource(source);
                 OutputStream os = resolver.openOutputStream(item)) {
                if (os == null) {
                    throw new Exception("openOutputStream failed");
                }
                copyStream(in, os);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(item, values, null, null);
        } catch (Exception e) {
            try {
                resolver.delete(item, null, null);
            } catch (Exception ignored) {
            }
            throw e instanceof SourceReadException ? e : new TargetWriteException(e);
        }
        return item;
    }

    private void copyToUri(Uri dest, File source) throws Exception {
        try (FileInputStream in = openSource(source);
             OutputStream os = activity.getContentResolver().openOutputStream(dest)) {
            if (os == null) {
                throw new Exception("openOutputStream failed");
            }
            copyStream(in, os);
        }
    }

    private static void copyFile(File source, File dest) throws Exception {
        try (FileInputStream in = openSource(source);
             FileOutputStream out = new FileOutputStream(dest)) {
            copyStream(in, out);
        }
    }

    private static FileInputStream openSource(File source) throws SourceReadException {
        try {
            return new FileInputStream(source);
        } catch (FileNotFoundException e) {
            throw new SourceReadException(e);
        }
    }

    private static void copyStream(FileInputStream in, OutputStream os) throws IOException {
        byte[] buf = new byte[64 * 1024];
        while (true) {
            int n;
            try {
                n = in.read(buf);
            } catch (IOException e) {
                throw new SourceReadException(e);
            }
            if (n == -1) {
                break;
            }
            os.write(buf, 0, n);
        }
        os.flush();
    }

    private static void closeAndDelete(PendingExport pe) {
        try {
            pe.out.close();
        } catch (Exception ignored) {
        }
        deleteQuietly(pe.file);
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private static String uniqueExportFilename(String filename) {
        String base = sanitizeFilename(filename);
        String ts = new SimpleDateFormat("HHmmss", Locale.US).format(new Date());
        int dot = base.lastIndexOf('.');
        if (dot > 0 && dot < base.length() - 1) {
            return base.substring(0, dot) + "_" + ts + base.substring(dot);
        }
        return base + "_" + ts;
    }

    private static String sanitizeFilename(String name) {
        if (name == null || name.trim().isEmpty()) {
            return "download.bin";
        }
        String s = name.trim().replaceAll("[\\\\/:*?\"<>|\\u0000-\\u001f]", "_");
        if (s.length() > 180) {
            int dot = s.lastIndexOf('.');
            if (dot > 0 && dot < s.length() - 1) {
                String ext = s.substring(dot);
                int keep = Math.max(1, 180 - ext.length());
                s = s.substring(0, Math.min(dot, keep)) + ext;
            } else {
                s = s.substring(0, 180);
            }
        }
        return s;
    }
}

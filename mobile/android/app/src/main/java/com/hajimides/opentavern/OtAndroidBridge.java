package com.hajimides.opentavern;

import android.app.Activity;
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

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * JS bridge for saving exported files from the WebView.
 *
 * Android WebView ignores the HTML {@code a[download]} attribute for blob/data URLs,
 * so conversation/character export must go through a native path.
 *
 * Transfer is chunked (base64) to stay under the Binder transaction size limit.
 * The cache file is closed quickly; copying into public storage happens off the UI
 * thread so the JS reply is not blocked by MediaStore or a save-as picker.
 */
public final class OtAndroidBridge {
    private static final String TAG = "OTAndroidBridge";
    private static final long MAX_EXPORT_BYTES = 200L * 1024L * 1024L; // 200 MiB safety cap

    interface ResultCallback {
        void onSuccess(JSONObject result);
        void onError(String error);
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
        long written;

        PendingExport(String filename, String mimeType, File file, FileOutputStream out) {
            this.filename = filename;
            this.mimeType = mimeType;
            this.file = file;
            this.out = out;
        }
    }

    private static final class PendingSaf {
        final File file;
        final String filename;
        final String mimeType;
        final ResultCallback callback;

        PendingSaf(File file, String filename, String mimeType, ResultCallback callback) {
            this.file = file;
            this.filename = filename;
            this.mimeType = mimeType;
            this.callback = callback;
        }
    }

    public OtAndroidBridge(Activity activity, SaveAsLauncher saveAsLauncher) {
        this.activity = activity;
        this.saveAsLauncher = saveAsLauncher;
    }

    public String beginExport(String filename, String mimeType) {
        try {
            String safe = sanitizeFilename(filename);
            String mime = (mimeType == null || mimeType.trim().isEmpty())
                    ? "application/octet-stream"
                    : mimeType.trim();

            File dir = new File(activity.getCacheDir(), "exports");
            if (!dir.exists() && !dir.mkdirs()) {
                Log.e(TAG, "Cannot create export cache dir");
                return "";
            }

            // Unique on-disk name to avoid collisions; display name stays as filename.
            String id = "exp_" + UUID.randomUUID().toString().replace("-", "");
            File file = new File(dir, id + "_" + safe);
            FileOutputStream out = new FileOutputStream(file);
            pending.put(id, new PendingExport(safe, mime, file, out));
            return id;
        } catch (Exception e) {
            Log.e(TAG, "beginExport failed", e);
            return "";
        }
    }

    public boolean appendExportChunk(String exportId, String base64Chunk) {
        PendingExport pe = pending.get(exportId);
        if (pe == null || base64Chunk == null || base64Chunk.isEmpty()) {
            return false;
        }
        try {
            byte[] chunk = Base64.decode(base64Chunk, Base64.DEFAULT);
            synchronized (pe) {
                pe.written += chunk.length;
                if (pe.written > MAX_EXPORT_BYTES) {
                    Log.e(TAG, "Export exceeds max size");
                    closeAndDelete(pe);
                    pending.remove(exportId);
                    return false;
                }
                pe.out.write(chunk);
            }
            return true;
        } catch (Exception e) {
            Log.e(TAG, "appendExportChunk failed", e);
            cancelExport(exportId);
            return false;
        }
    }

    public void finishExport(String exportId, ResultCallback callback) {
        if (callback == null) {
            cancelExport(exportId);
            return;
        }
        PendingExport pe = pending.remove(exportId);
        if (pe == null) {
            replyError(callback, "Export session not found");
            return;
        }
        try {
            synchronized (pe) {
                pe.out.flush();
                pe.out.close();
            }
        } catch (Exception e) {
            Log.e(TAG, "finishExport close failed", e);
            deleteQuietly(pe.file);
            replyError(callback, "Failed to close export file");
            return;
        }

        final File file = pe.file;
        final String filename = pe.filename;
        final String mime = pe.mimeType;

        exportExecutor.execute(() -> {
            try {
                SaveResult saved = saveToPublicDownloads(filename, file, mime);
                if (saved != null && saved.uri != null) {
                    deleteQuietly(file);
                    notifySuccess(callback, "downloads", saved.filename);
                    return;
                }
            } catch (Exception e) {
                Log.w(TAG, "MediaStore Downloads save failed: " + e.getMessage());
            }

            activity.runOnUiThread(() -> launchSaveAs(file, filename, mime, callback));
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
            replyError(saf.callback, "cancelled");
            return;
        }

        final Uri dest = data.getData();
        exportExecutor.execute(() -> {
            try {
                copyToUri(dest, saf.file);
                deleteQuietly(saf.file);
                notifySuccess(saf.callback, "saf", saf.filename);
            } catch (Exception e) {
                Log.e(TAG, "SAF write failed", e);
                deleteQuietly(saf.file);
                replyError(saf.callback, "Failed to write selected file");
            }
        });
    }

    public void shutdown() {
        exportExecutor.shutdownNow();
    }

    private void launchSaveAs(File file, String filename, String mime, ResultCallback callback) {
        synchronized (safLock) {
            if (pendingSaf != null) {
                deleteQuietly(file);
                replyError(callback, "Another export is waiting to be saved");
                return;
            }
            pendingSaf = new PendingSaf(file, filename, mime, callback);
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
            replyError(callback, "Failed to open save dialog");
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
            notifySuccess(callback, "app", dest.getName());
        } catch (Exception e) {
            Log.e(TAG, "App-dir export failed", e);
            deleteQuietly(source);
            replyError(callback, "Failed to save export file");
        }
    }

    private void notifySuccess(ResultCallback callback, String where, String filename) {
        try {
            JSONObject result = new JSONObject();
            result.put("where", where);
            result.put("filename", filename);
            activity.runOnUiThread(() -> {
                Toast.makeText(activity, "Saved: " + filename, Toast.LENGTH_LONG).show();
                callback.onSuccess(result);
            });
        } catch (Exception e) {
            Log.e(TAG, "Failed to notify export success", e);
            replyError(callback, "Export saved but reply failed");
        }
    }

    private void replyError(ResultCallback callback, String error) {
        activity.runOnUiThread(() -> callback.onError(error));
    }

    private static final class SaveResult {
        final Uri uri;
        final String filename;

        SaveResult(Uri uri, String filename) {
            this.uri = uri;
            this.filename = filename;
        }
    }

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
                    if (uri != null) {
                        return new SaveResult(uri, displayName);
                    }
                } catch (Exception e) {
                    last = e;
                    Log.w(TAG, "MediaStore insert failed path=" + relativePath + " mime=" + tryMime + ": " + e.getMessage());
                }
            }
        }
        if (last != null) {
            throw last;
        }
        return null;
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
        try (OutputStream os = resolver.openOutputStream(item);
             FileInputStream in = new FileInputStream(source)) {
            if (os == null) {
                throw new Exception("openOutputStream failed");
            }
            copyStream(in, os);
        } catch (Exception e) {
            try {
                resolver.delete(item, null, null);
            } catch (Exception ignored) {
            }
            throw e;
        }
        values.clear();
        values.put(MediaStore.Downloads.IS_PENDING, 0);
        resolver.update(item, values, null, null);
        return item;
    }

    private void copyToUri(Uri dest, File source) throws Exception {
        try (OutputStream os = activity.getContentResolver().openOutputStream(dest);
             FileInputStream in = new FileInputStream(source)) {
            if (os == null) {
                throw new Exception("openOutputStream failed");
            }
            copyStream(in, os);
        }
    }

    private static void copyFile(File source, File dest) throws Exception {
        try (FileInputStream in = new FileInputStream(source);
             FileOutputStream out = new FileOutputStream(dest)) {
            copyStream(in, out);
        }
    }

    private static void copyStream(FileInputStream in, OutputStream os) throws Exception {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) {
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

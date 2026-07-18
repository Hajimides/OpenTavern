package com.hajimides.opentavern;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * JS bridge for saving/sharing exported files from the WebView.
 *
 * Android WebView ignores the HTML {@code a[download]} attribute for blob/data URLs,
 * so conversation/character export must go through a native path.
 *
 * Transfer is chunked (base64) to stay under the Binder transaction size limit.
 */
public final class OtAndroidBridge {
    private static final String TAG = "OTAndroidBridge";
    private static final long MAX_EXPORT_BYTES = 200L * 1024L * 1024L; // 200 MiB safety cap

    private final Activity activity;
    private final Map<String, PendingExport> pending = new ConcurrentHashMap<>();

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

    public OtAndroidBridge(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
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

    @JavascriptInterface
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

    @JavascriptInterface
    public boolean finishExport(String exportId) {
        PendingExport pe = pending.remove(exportId);
        if (pe == null) {
            return false;
        }
        try {
            synchronized (pe) {
                pe.out.flush();
                pe.out.close();
            }
        } catch (Exception e) {
            Log.e(TAG, "finishExport close failed", e);
            deleteQuietly(pe.file);
            return false;
        }

        final File file = pe.file;
        final String filename = pe.filename;
        final String mime = pe.mimeType;

        activity.runOnUiThread(() -> {
            try {
                // Best-effort copy into public Downloads (Android 10+).
                try {
                    saveToDownloads(filename, file, mime);
                } catch (Exception e) {
                    Log.w(TAG, "MediaStore Downloads save skipped: " + e.getMessage());
                }

                Uri uri = FileProvider.getUriForFile(
                        activity,
                        activity.getPackageName() + ".fileprovider",
                        file
                );
                Intent share = new Intent(Intent.ACTION_SEND);
                share.setType(mime);
                share.putExtra(Intent.EXTRA_STREAM, uri);
                share.putExtra(Intent.EXTRA_SUBJECT, filename);
                share.putExtra(Intent.EXTRA_TITLE, filename);
                share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(Intent.createChooser(share, filename));
                Toast.makeText(activity, "Exported: " + filename, Toast.LENGTH_LONG).show();
            } catch (Exception e) {
                Log.e(TAG, "finishExport UI failed", e);
                Toast.makeText(activity, "Export failed: " + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        });
        return true;
    }

    @JavascriptInterface
    public void cancelExport(String exportId) {
        PendingExport pe = pending.remove(exportId);
        if (pe != null) {
            closeAndDelete(pe);
        }
    }

    private void saveToDownloads(String filename, File source, String mime) throws Exception {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return;
        }
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
        values.put(MediaStore.Downloads.MIME_TYPE, mime);
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        Uri item = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (item == null) {
            throw new Exception("MediaStore insert failed");
        }
        try (OutputStream os = activity.getContentResolver().openOutputStream(item);
             java.io.FileInputStream in = new java.io.FileInputStream(source)) {
            if (os == null) {
                throw new Exception("openOutputStream failed");
            }
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                os.write(buf, 0, n);
            }
        }
        values.clear();
        values.put(MediaStore.Downloads.IS_PENDING, 0);
        activity.getContentResolver().update(item, values, null, null);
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

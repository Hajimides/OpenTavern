package com.hajimides.opentavern;

import static org.junit.Assert.*;

import android.content.ContentUris;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Debug;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Native disk/MediaStore evidence; intentionally does not claim WebView or restore coverage. */
@RunWith(AndroidJUnit4.class)
public class StreamingExportInstrumentedTest {
    private Context app;
    private OtAndroidBridge bridge;

    @Before public void isolate() {
        app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        // This suite must never run against the user's normal app or export journal.
        assertTrue("Build with -PbackupInstrumentation=true", app.getPackageName().endsWith(".backuptest"));
        bridge = OtAndroidBridge.get(app);
    }

    private interface Dispatch { void run(OtAndroidBridge.Reply reply); }

    private JSONObject call(Dispatch dispatch) throws Exception {
        ArrayBlockingQueue<JSONObject> replies = new ArrayBlockingQueue<>(1);
        dispatch.run(replies::offer);
        JSONObject response = replies.poll(30, TimeUnit.SECONDS);
        assertNotNull("Native reply timed out", response);
        return response;
    }

    private String begin() throws Exception {
        JSONObject result = call(reply -> bridge.beginStreamExport("ot-instrumentation.json", "application/json", reply));
        assertTrue(result.toString(), result.getBoolean("success"));
        return result.getString("exportId");
    }

    private long append(String id, byte[] bytes, long offset) throws Exception {
        String encoded = Base64.encodeToString(bytes, Base64.NO_WRAP);
        JSONObject result = call(reply -> bridge.appendExportChunk(id, encoded, offset, reply));
        assertTrue(result.toString(), result.getBoolean("success"));
        assertEquals(offset + bytes.length, result.getLong("writtenBytes"));
        return offset + bytes.length;
    }

    private JSONObject terminal(String id) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 120_000;
        JSONObject status;
        do {
            status = bridge.getExportStatus(id);
            if (!"active".equals(status.optString("state"))) return status;
            Thread.sleep(50);
        } while (SystemClock.elapsedRealtime() < deadline);
        throw new AssertionError("Save timed out: " + status);
    }

    private File temporary(String id) {
        return new File(new File(app.getNoBackupFilesDir(), "exports"), id + ".part");
    }

    private Uri savedUri(String filename) {
        try (Cursor cursor = app.getContentResolver().query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                new String[] { MediaStore.Downloads._ID, MediaStore.Downloads.IS_PENDING },
                MediaStore.Downloads.DISPLAY_NAME + "=? AND " + MediaStore.Downloads.OWNER_PACKAGE_NAME + "=?",
                new String[] { filename, app.getPackageName() }, null)) {
            assertNotNull(cursor);
            assertEquals("Exactly one owned output", 1, cursor.getCount());
            assertTrue(cursor.moveToFirst());
            assertEquals("Output must be published", 0, cursor.getInt(1));
            return ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(0));
        }
    }

    @Test public void writesAndPublishesMoreThanLegacyLimit() throws Exception {
        String id = begin();
        Uri output = null;
        try {
            MessageDigest expected = MessageDigest.getInstance("SHA-256");
            byte[] header = "{\"type\":\"opentavern-full-export\",\"conversations\":[{\"id\":\"large\",\"messages\":[".getBytes(StandardCharsets.UTF_8);
            byte[] footer = "]}]}".getBytes(StandardCharsets.UTF_8);
            byte[] message = new byte[ExportProtocol.CHUNK_BYTES];
            Arrays.fill(message, (byte) 'x');
            byte[] prefix = ",\"".getBytes(StandardCharsets.UTF_8);
            System.arraycopy(prefix, 0, message, 0, prefix.length);
            message[message.length - 1] = '"';
            long start = SystemClock.elapsedRealtime();
            long written = append(id, header, 0); expected.update(header);
            byte[] first = "\"first\"".getBytes(StandardCharsets.UTF_8);
            written = append(id, first, written); expected.update(first);
            long target = 520L * 1024 * 1024;
            long peakPss = Debug.getPss();
            while (written < target) {
                written = append(id, message, written); expected.update(message);
                peakPss = Math.max(peakPss, Debug.getPss());
            }
            written = append(id, footer, written); expected.update(footer);
            assertTrue(written > ExportProtocol.MAX_EXPORT_BYTES);
            assertEquals(written, temporary(id).length());
            JSONObject active = new ExportJournal(app).find(id);
            assertFalse(active.optBoolean("sealed"));
            assertFalse(active.has("expected"));
            long transferredAt = SystemClock.elapsedRealtime();
            final long total = written;
            JSONObject finish = call(reply -> bridge.finishStreamExport(id, total, null, reply));
            assertTrue(finish.toString(), finish.getBoolean("success"));
            JSONObject status = terminal(id);
            assertEquals(status.toString(), "completed", status.getString("state"));
            long savedAt = SystemClock.elapsedRealtime();
            JSONObject persisted = new ExportJournal(app).find(id);
            assertTrue(persisted.getBoolean("sealed"));
            assertEquals(total, persisted.getLong("expected"));
            assertFalse(temporary(id).exists());
            JSONObject result = status.getJSONObject("result");
            assertEquals("downloads", result.getString("where"));
            output = savedUri(result.getString("filename"));
            MessageDigest actual = MessageDigest.getInstance("SHA-256");
            long read = 0;
            try (InputStream in = app.getContentResolver().openInputStream(output)) {
                assertNotNull(in);
                byte[] buffer = new byte[64 * 1024];
                for (int count; (count = in.read(buffer)) != -1;) { actual.update(buffer, 0, count); read += count; }
            }
            assertEquals(total, read);
            byte[] hash = actual.digest();
            assertArrayEquals(expected.digest(), hash);
            Log.i("OTStreamEvidence", "bytes=" + total + " transferMs=" + (transferredAt - start)
                    + " saveMs=" + (savedAt - transferredAt) + " peakPssKiB=" + peakPss
                    + " sha256Base64=" + Base64.encodeToString(hash, Base64.NO_WRAP));
        } finally {
            call(reply -> bridge.cancelExport(id, reply));
            if (output != null) assertEquals(1, app.getContentResolver().delete(output, null, null));
        }
    }

    @Test public void cancellationRemovesUnsealedFile() throws Exception {
        String id = begin();
        append(id, "{}".getBytes(StandardCharsets.UTF_8), 0);
        assertTrue(temporary(id).exists());
        call(reply -> bridge.cancelExport(id, reply));
        assertEquals("cancelled", terminal(id).getString("state"));
        assertFalse(temporary(id).exists());
        JSONObject result = call(reply -> bridge.finishStreamExport(id, 2, null, reply));
        assertFalse(result.optBoolean("success"));
    }

    @Test public void wrongFinalSizeNeverPublishes() throws Exception {
        String id = begin();
        append(id, "{}".getBytes(StandardCharsets.UTF_8), 0);
        JSONObject result = call(reply -> bridge.finishStreamExport(id, 3, null, reply));
        assertEquals(ExportProtocol.SIZE_MISMATCH, result.getString("code"));
        assertEquals("failed", terminal(id).getString("state"));
        assertFalse(temporary(id).exists());
        assertFalse(new ExportJournal(app).find(id).optBoolean("sealed"));
    }
}

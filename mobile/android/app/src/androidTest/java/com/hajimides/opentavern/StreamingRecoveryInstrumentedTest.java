package com.hajimides.opentavern;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Process;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Log;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Run seed, force-stop the isolated app, then run verify in a fresh process. */
@RunWith(AndroidJUnit4.class)
public class StreamingRecoveryInstrumentedTest {
    @Test public void unfinishedStreamSurvivesProcessDeathAsInterrupted() throws Exception {
        String phase = InstrumentationRegistry.getArguments().getString("backupRecoveryPhase");
        assumeTrue("Explicit seed/verify invocation required", phase != null);
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertTrue("Use the isolated test application", app.getPackageName().endsWith(".backuptest"));
        SharedPreferences evidence = app.getSharedPreferences("stream_recovery_test", Context.MODE_PRIVATE);
        OtAndroidBridge bridge = OtAndroidBridge.get(app);
        if ("seed".equals(phase)) {
            ArrayBlockingQueue<JSONObject> replies = new ArrayBlockingQueue<>(1);
            bridge.beginStreamExport("ot-restart-test.json", "application/json", replies::offer);
            JSONObject begun = replies.poll(30, TimeUnit.SECONDS);
            assertNotNull(begun);
            assertTrue(begun.toString(), begun.getBoolean("success"));
            String id = begun.getString("exportId");
            byte[] chunk = new byte[ExportProtocol.CHUNK_BYTES];
            String encoded = Base64.encodeToString(chunk, Base64.NO_WRAP);
            long written = 0;
            for (int i = 0; i < 13; i++) {
                bridge.appendExportChunk(id, encoded, written, replies::offer);
                JSONObject ack = replies.poll(30, TimeUnit.SECONDS);
                assertNotNull(ack);
                assertTrue(ack.toString(), ack.getBoolean("success"));
                written += chunk.length;
                assertEquals(written, ack.getLong("writtenBytes"));
            }
            File file = new File(app.getNoBackupFilesDir(), "exports/" + id + ".part");
            assertEquals(written, file.length());
            JSONObject record = new ExportJournal(app).find(id);
            assertEquals("active", record.getString("state"));
            assertFalse(record.getBoolean("sealed"));
            assertFalse(record.has("target"));
            assertFalse(record.has("expected"));
            assertTrue(evidence.edit().putString("id", id).putInt("pid", Process.myPid()).commit());
            Log.i("OTStreamRecovery", "seed id=" + id + " pid=" + Process.myPid() + " bytes=" + written);
            // Intentionally leave the stream open. The host must kill this process.
        } else {
            assertEquals("verify", phase);
            String id = evidence.getString("id", "");
            assertFalse("Seed must run first", id.isEmpty());
            assertNotEquals("Must verify in a new process", evidence.getInt("pid", -1), Process.myPid());
            long deadline = SystemClock.elapsedRealtime() + 30_000;
            JSONObject status;
            File file = new File(app.getNoBackupFilesDir(), "exports/" + id + ".part");
            do {
                status = bridge.getExportStatus(id);
                if (!"active".equals(status.optString("state")) && !file.exists()) break;
                Thread.sleep(50);
            } while (SystemClock.elapsedRealtime() < deadline);
            assertEquals(status.toString(), "failed", status.getString("state"));
            assertEquals(ExportProtocol.INTERRUPTED, status.getJSONObject("result").getString("code"));
            assertFalse("Abandoned temp file removed", file.exists());
            JSONObject persisted = new ExportJournal(app).find(id);
            assertEquals("failed", persisted.getString("state"));
            assertFalse(persisted.has("target"));
            assertFalse(persisted.getBoolean("sealed"));
            Log.i("OTStreamRecovery", "verified id=" + id + " pid=" + Process.myPid() + " code=" + ExportProtocol.INTERRUPTED);
            assertTrue(evidence.edit().clear().commit());
        }
    }
}

package com.hajimides.opentavern;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.os.SystemClock;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.widget.Toast;

import androidx.annotation.RequiresApi;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import com.hajimides.opentavern.ExportProtocol.CancelledException;
import com.hajimides.opentavern.ExportProtocol.JournalWriteException;
import com.hajimides.opentavern.ExportProtocol.SourceReadException;
import com.hajimides.opentavern.ExportProtocol.TargetSpaceException;
import com.hajimides.opentavern.ExportProtocol.TargetWriteException;
import com.hajimides.opentavern.ExportRecovery.TargetState;
import com.hajimides.opentavern.ExportSession.Outcome;
import com.hajimides.opentavern.ExportSession.Phase;

/**
 * Process-wide native export service behind the WebView bridge.
 *
 * Android WebView ignores the HTML {@code a[download]} attribute for blob/data URLs,
 * so conversation/character export must go through a native path.
 *
 * Sessions live for the process, not the Activity: a recreated Activity attaches as the
 * UI host and picks up pending dialogs and picker results, and a reloaded page can ask
 * for an export's result by id. Chunks are decoded and written on a serial I/O thread;
 * copies into the save targets run on a second thread and stop between buffers when
 * cancelled. Every target has a commit point: a cancel before it removes what was
 * written, a cancel after it cannot undo the save. {@link ExportJournal} records active
 * targets so a new process can finish or remove what a killed one left behind.
 *
 * Every export action returns a business result: {@code {success:true, ...}} or
 * {@code {success:false, code:"EXPORT_*", ...}}. The bridge-level {@code ok} flag only
 * says whether the call itself ran; see {@link ExportProtocol} for the codes.
 */
public final class OtAndroidBridge {
    private static final String TAG = "OTAndroidBridge";
    private static OtAndroidBridge instance;

    /** Delivers a result to the page; always called on the UI thread. */
    interface Reply {
        void send(JSONObject result);
    }

    /** The Activity currently able to show dialogs and launch the save-as picker. */
    interface UiHost {
        Activity activity();

        void launchSaveAs(Intent intent);
    }

    private static final class PendingChoice {
        final ExportSession session;
        final Outcome failed;

        PendingChoice(ExportSession session, Outcome failed) {
            this.session = session;
            this.failed = failed;
        }
    }

    private static final class SaveResult {
        final Uri uri;
        final String filename;

        SaveResult(Uri uri, String filename) {
            this.uri = uri;
            this.filename = filename;
        }
    }

    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final File exportsDir;
    private final ExportJournal journal;
    private final Map<String, ExportSession> sessions = new ConcurrentHashMap<>();
    private final Map<String, JSONObject> fallbackTexts = new ConcurrentHashMap<>();
    private final Map<String, String> fallbackReasons = new ConcurrentHashMap<>();
    private final Map<String, Map<String, Object>> residues = new ConcurrentHashMap<>();
    // Picked documents whose persistable grant this session took; released when it finishes.
    private final Map<String, String> documentGrants = new ConcurrentHashMap<>();
    // Begin, append, finish and cancel run here in arrival order, off the UI thread.
    private final ExecutorService transferExecutor = newSerialExecutor("ot-export-io");
    // Copies into Downloads, a picked document or the app directory.
    private final ExecutorService saveExecutor = newSerialExecutor("ot-export-save");

    // UI thread only.
    private UiHost host;
    private PendingChoice pendingChoice;
    private AlertDialog choiceDialog;
    private ExportSession pendingPicker;
    private String pickerSessionId;

    static synchronized OtAndroidBridge get(Context context) {
        if (instance == null) {
            instance = new OtAndroidBridge(context.getApplicationContext());
        }
        return instance;
    }

    private OtAndroidBridge(Context app) {
        this.app = app;
        // Not cacheDir: the system clears caches under storage pressure, even mid-export.
        this.exportsDir = new File(app.getNoBackupFilesDir(), "exports");
        this.journal = new ExportJournal(app);
        // A new process has no live session; settle what a previous one left behind first.
        transferExecutor.execute(this::recoverAfterRestart);
    }

    // ------------------------------------------------------------------ UI host

    void attach(UiHost uiHost) {
        host = uiHost;
        if (pendingChoice != null) {
            showPendingChoice();
        }
        if (pendingPicker != null) {
            ExportSession session = pendingPicker;
            pendingPicker = null;
            launchPicker(session);
        }
        transferExecutor.execute(this::expireIdleTransfers);
    }

    void detach(UiHost uiHost) {
        if (host != uiHost) {
            return;
        }
        host = null;
        if (choiceDialog != null) {
            // Dismissing is not a decision; the choice is shown again on the next attach.
            choiceDialog.dismiss();
            choiceDialog = null;
        }
        // The page that was sending these chunks is gone with its WebView.
        transferExecutor.execute(() -> {
            for (ExportSession session : sessions.values()) {
                if (session.phase() == Phase.TRANSFERRING) {
                    finishSession(session, Phase.CANCELLED,
                            Outcome.of(ExportProtocol.CANCELLED, "reason", "page_closed"));
                }
            }
        });
    }

    // ------------------------------------------------------------------ bridge actions

    JSONObject getExportCapabilities() {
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
                "streamExportVersion", ExportProtocol.STREAM_EXPORT_VERSION,
                "streamChunkBytes", ExportProtocol.CHUNK_BYTES,
                "saveTargets", targets);
    }

    void beginExport(String filename, String mimeType, Object expectedBytes, Reply reply) {
        // Validate the declared size before touching the disk.
        long expected = ExportProtocol.parseExpectedBytes(expectedBytes);
        if (expected < 0) {
            Log.w(TAG, "export stage=begin rejected: invalid expected size");
            respond(reply, outcome(ExportProtocol.INVALID_REQUEST));
            return;
        }
        if (expected > ExportProtocol.MAX_EXPORT_BYTES) {
            Log.w(TAG, "export stage=begin rejected: expected=" + expected
                    + " limit=" + ExportProtocol.MAX_EXPORT_BYTES);
            respond(reply, outcome(ExportProtocol.TOO_LARGE,
                    "expectedBytes", expected, "limitBytes", ExportProtocol.MAX_EXPORT_BYTES));
            return;
        }
        beginExportSession(filename, mimeType, expected, false, reply);
    }

    void beginStreamExport(String filename, String mimeType, Reply reply) {
        beginExportSession(filename, mimeType, -1, true, reply);
    }

    private void beginExportSession(String filename, String mimeType, long expected, boolean streaming, Reply reply) {
        transferExecutor.execute(() -> {
            expireIdleTransfers();
            // One export at a time: the fallback choice, the picker and the page's pending
            // record each serve a single export.
            if (hasUnfinishedExport()) {
                Log.w(TAG, "export stage=begin rejected: another export is unfinished");
                respond(reply, outcome(ExportProtocol.SAVE_BUSY, "stage", "begin"));
                return;
            }
            try {
                if (!exportsDir.exists() && !exportsDir.mkdirs()) {
                    Log.e(TAG, "export stage=begin cannot create export dir");
                    respond(reply, outcome(ExportProtocol.WRITE_FAILED, "stage", "begin"));
                    return;
                }
                // Early hint only: the temporary file must fit. Writes and copies still handle ENOSPC.
                long required = streaming ? ExportProtocol.CHUNK_BYTES : expected;
                long usable = streaming ? streamUsableSpace() : exportsDir.getUsableSpace();
                if (usable >= 0 && !ExportProtocol.hasRoomForTemp(usable, required)) {
                    Log.w(TAG, "export stage=begin low space expected=" + expected + " usable=" + usable);
                    respond(reply, outcome(ExportProtocol.NO_SPACE, "stage", "begin", "evidence", "precheck",
                            "requiredBytes", required + ExportProtocol.TEMP_SPACE_MARGIN_BYTES,
                            "availableBytes", usable));
                    return;
                }
                String safe = sanitizeFilename(filename);
                String mime = (mimeType == null || mimeType.trim().isEmpty())
                        ? "application/octet-stream"
                        : mimeType.trim();
                String id = "exp_" + UUID.randomUUID().toString().replace("-", "");
                File file = new File(exportsDir, id + ".part");
                ExportSession session = new ExportSession(id, safe, mime, file, new FileOutputStream(file),
                        expected, System.currentTimeMillis());
                if (!(streaming ? journal.markStreamActive(id, safe) : journal.markActive(id, expected, safe))) {
                    // Without a durable record a killed process could not settle this export.
                    closeQuietly(session.takeStream());
                    deleteQuietly(file);
                    respond(reply, outcome(ExportProtocol.WRITE_FAILED, "stage", "begin", "reason", "journal"));
                    return;
                }
                sessions.put(id, session);
                respond(reply, streaming ? outcome(null, "exportId", id, "streamExportVersion", ExportProtocol.STREAM_EXPORT_VERSION)
                        : outcome(null, "exportId", id, "limitBytes", ExportProtocol.MAX_EXPORT_BYTES));
            } catch (Exception e) {
                Log.e(TAG, "export stage=begin failed error=" + e.getClass().getSimpleName(), e);
                respond(reply, outcome(ExportProtocol.isNoSpace(e) ? ExportProtocol.NO_SPACE : ExportProtocol.WRITE_FAILED,
                        "stage", "begin"));
            }
        });
    }

    void appendExportChunk(String exportId, String base64Chunk, Object offset, Reply reply) {
        transferExecutor.execute(() -> respond(reply, toJson(append(exportId, base64Chunk, offset))));
    }

    void finishExport(String exportId, JSONObject fallbackText, Reply reply) {
        finishExportSession(exportId, false, null, fallbackText, reply);
    }

    void finishStreamExport(String exportId, Object finalBytes, JSONObject fallbackText, Reply reply) {
        finishExportSession(exportId, true, finalBytes, fallbackText, reply);
    }

    private void finishExportSession(String exportId, boolean streaming, Object finalBytes,
                                     JSONObject fallbackText, Reply reply) {
        transferExecutor.execute(() -> {
            ExportSession session = sessions.get(exportId);
            FileOutputStream out = session == null ? null : session.transferStream();
            if (out == null) {
                respond(reply, toJson(notTransferring(exportId, session)));
                return;
            }
            // A wrong finish entry point never closes or publishes a session.
            if (session.streaming != streaming) {
                respond(reply, outcome(ExportProtocol.INVALID_REQUEST, "stage", "finish", "reason", "mode"));
                return;
            }
            long finalSize = streaming ? ExportProtocol.parseExpectedBytes(finalBytes) : session.expected;
            if (streaming && !session.canSeal(finalSize, session.file.length())) {
                respond(reply, toJson(finishSession(session, Phase.FAILED, Outcome.of(
                        ExportProtocol.SIZE_MISMATCH, "stage", "transfer", "writtenBytes", session.written()))));
                return;
            }
            try {
                out.flush();
                out.close();
                session.takeStream();
            } catch (IOException e) {
                boolean noSpace = ExportProtocol.isNoSpace(e);
                Log.e(TAG, "export stage=finish id=" + exportId + " close failed noSpace=" + noSpace
                        + " error=" + e.getClass().getSimpleName());
                respond(reply, toJson(finishSession(session, Phase.FAILED, Outcome.of(
                        noSpace ? ExportProtocol.NO_SPACE : ExportProtocol.WRITE_FAILED, "stage", "transfer"))));
                return;
            }
            if (streaming) {
                // Seal only after close, and commit the size before any target can be created.
                if (!session.canSeal(finalSize, session.file.length())) {
                    respond(reply, toJson(finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.SIZE_MISMATCH))));
                    return;
                }
                if (!journal.sealStream(exportId, finalSize)) {
                    respond(reply, toJson(finishSession(session, Phase.FAILED, Outcome.of(
                            ExportProtocol.WRITE_FAILED, "stage", "transfer", "reason", "journal"))));
                    return;
                }
                if (!session.seal(finalSize, session.file.length())) {
                    boolean cancelled = session.isCancelRequested();
                    respond(reply, toJson(finishSession(session, cancelled ? Phase.CANCELLED : Phase.FAILED,
                            Outcome.of(cancelled ? ExportProtocol.CANCELLED : ExportProtocol.SIZE_MISMATCH))));
                    return;
                }
            }
            if (session.written() != session.expected || session.file.length() != session.expected) {
                Log.w(TAG, "export stage=finish id=" + exportId + " size mismatch written=" + session.written()
                        + " expected=" + session.expected);
                respond(reply, toJson(finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.SIZE_MISMATCH,
                        "writtenBytes", session.written(), "expectedBytes", session.expected))));
                return;
            }
            if (!session.moveTo(Phase.SAVING)) {
                respond(reply, status(exportId));
                return;
            }
            if (fallbackText != null) {
                fallbackTexts.put(exportId, fallbackText);
            }
            // The save continues in the background; the page follows it with getExportStatus.
            respond(reply, outcome(null, "state", "active", "phase", "saving"));
            saveExecutor.execute(() -> runSave(session));
        });
    }

    JSONObject getExportStatus(String exportId) {
        return status(exportId);
    }

    void cancelExport(String exportId, Reply reply) {
        transferExecutor.execute(() -> {
            ExportSession session = sessions.get(exportId);
            if (session == null) {
                respond(reply, status(exportId));
                return;
            }
            ExportSession.CancelDecision decision = session.requestCancel();
            Log.i(TAG, "export id=" + exportId + " cancel=" + decision + " phase=" + session.phase());
            if (decision == ExportSession.CancelDecision.NOW) {
                if (session.phase() == Phase.TRANSFERRING) {
                    finishCancelled(session, "transfer");
                } else {
                    // A dialog or the picker is waiting: UI state belongs to the main thread.
                    main.post(() -> {
                        cancelWaiting(session);
                        reply.send(status(exportId));
                    });
                    return;
                }
            }
            // DEFERRED: the save task notices at its next buffer and removes its target.
            respond(reply, status(exportId));
        });
    }

    public void onSaveDocumentResult(int resultCode, Intent data) {
        String id = pickerSessionId;
        pickerSessionId = null;
        Uri uri = resultCode == Activity.RESULT_OK && data != null ? data.getData() : null;
        ExportSession session = id == null ? null : sessions.get(id);
        if (session == null || session.phase() != Phase.AWAITING_PICKER) {
            // A late result for a cancelled or finished export, or one from a previous process.
            // ACTION_CREATE_DOCUMENT always creates a new empty document, so it is ours to remove.
            if (uri != null) {
                Log.w(TAG, "export stage=save discarding late picker result for id=" + id);
                saveExecutor.execute(() -> deleteDocument(uri));
            }
            return;
        }
        if (uri == null) {
            finishCancelled(session, "save");
            return;
        }
        keepDocumentGrant(session, uri, data);
        saveExecutor.execute(() -> copyToDocument(session, uri));
    }

    /**
     * The picker's grant lasts only until the device restarts unless it is made persistent,
     * and a restart is when recovery needs to check this document. Best effort: a provider
     * that does not offer a persistable grant leaves the export working, and recovery then
     * reports an unreadable target as unconfirmed rather than as missing or incomplete.
     */
    private void keepDocumentGrant(ExportSession session, Uri uri, Intent data) {
        documentGrants.put(session.id, uri.toString());
        int flags = data.getFlags()
                & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        try {
            app.getContentResolver().takePersistableUriPermission(uri, flags);
        } catch (Exception e) {
            Log.w(TAG, "export stage=save persistable grant unavailable error=" + e.getClass().getSimpleName());
        }
    }

    /** Frees a persistable grant once no record needs the document; the number of grants is limited. */
    private void releaseDocumentGrant(String location) {
        try {
            ContentResolver resolver = app.getContentResolver();
            for (UriPermission permission : resolver.getPersistedUriPermissions()) {
                if (!permission.getUri().toString().equals(location)) {
                    continue;
                }
                int flags = (permission.isReadPermission() ? Intent.FLAG_GRANT_READ_URI_PERMISSION : 0)
                        | (permission.isWritePermission() ? Intent.FLAG_GRANT_WRITE_URI_PERMISSION : 0);
                resolver.releasePersistableUriPermission(permission.getUri(), flags);
            }
        } catch (Exception e) {
            Log.w(TAG, "export could not release document grant error=" + e.getClass().getSimpleName());
        }
    }

    /**
     * The terminal record is written asynchronously. If it never reached disk the old active
     * record, with its target, is what a new process recovers from, and it needs the grant.
     * So the grant is released only after the records are confirmed on disk, off the calling
     * thread; when that fails it is kept, and the next start settles the record and releases it.
     */
    private void releaseGrantOnceRecorded(String location) {
        saveExecutor.execute(() -> {
            if (journal.flush()) {
                releaseDocumentGrant(location);
            } else {
                Log.w(TAG, "export keeps document grant: journal not on disk");
            }
        });
    }

    /** Releases every grant this app holds that no recorded target points at any more. */
    private void releaseUnusedDocumentGrants() {
        try {
            List<String> inUse = journal.documentTargetLocations();
            for (UriPermission permission : app.getContentResolver().getPersistedUriPermissions()) {
                String location = permission.getUri().toString();
                if (!inUse.contains(location)) {
                    releaseDocumentGrant(location);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "export could not list document grants error=" + e.getClass().getSimpleName());
        }
    }

    // ------------------------------------------------------------------ transfer

    private Outcome append(String exportId, String base64Chunk, Object offsetValue) {
        ExportSession session = sessions.get(exportId);
        FileOutputStream out = session == null ? null : session.transferStream();
        if (out == null) {
            return notTransferring(exportId, session);
        }
        long written = session.written();
        long offset = ExportProtocol.parseExpectedBytes(offsetValue);
        if (!ExportProtocol.isNextChunk(offset, written)) {
            // A repeated or reordered chunk must never be written twice.
            Log.w(TAG, "export stage=append id=" + exportId + " offset=" + offset + " written=" + written);
            return finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.INVALID_CHUNK,
                    "reason", "offset", "writtenBytes", written));
        }
        if (!ExportProtocol.validEncodedChunk(base64Chunk)) {
            return finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.INVALID_CHUNK, "reason", "encoded_size"));
        }
        byte[] chunk;
        try {
            chunk = base64Chunk == null ? new byte[0] : Base64.decode(base64Chunk, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            chunk = new byte[0];
        }
        if (chunk.length == 0 || chunk.length > ExportProtocol.CHUNK_BYTES) {
            Log.w(TAG, "export stage=append id=" + exportId + " invalid chunk written=" + written);
            return finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.INVALID_CHUNK,
                    "writtenBytes", written));
        }
        String limitError = session.streaming ? ExportProtocol.checkStreamAppend(written, chunk.length)
                : ExportProtocol.checkAppend(written, chunk.length, session.expected);
        if (limitError != null) {
            Log.w(TAG, "export stage=append id=" + exportId + " " + limitError + " written=" + written
                    + " chunk=" + chunk.length + " expected=" + session.expected);
            return finishSession(session, Phase.FAILED, ExportProtocol.TOO_LARGE.equals(limitError)
                    ? Outcome.of(limitError, "writtenBytes", written, "limitBytes", ExportProtocol.MAX_EXPORT_BYTES)
                    : Outcome.of(limitError, "writtenBytes", written, "expectedBytes", session.expected));
        }
        long now = SystemClock.elapsedRealtime();
        if (session.streaming && session.needsSpaceCheck(now)) {
            long usable = streamUsableSpace();
            session.recordSpaceCheck(now);
            if (usable >= 0 && !ExportProtocol.hasRoomForTemp(usable, chunk.length)) {
                return finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.NO_SPACE,
                        "stage", "transfer", "evidence", "precheck", "availableBytes", usable,
                        "requiredBytes", chunk.length + ExportProtocol.TEMP_SPACE_MARGIN_BYTES));
            }
        }
        try {
            out.write(chunk);
        } catch (IOException e) {
            boolean noSpace = ExportProtocol.isNoSpace(e);
            Log.e(TAG, "export stage=append id=" + exportId + " write failed written=" + written
                    + " noSpace=" + noSpace + " error=" + e.getClass().getSimpleName());
            return finishSession(session, Phase.FAILED, Outcome.of(
                    noSpace ? ExportProtocol.NO_SPACE : ExportProtocol.WRITE_FAILED,
                    "stage", "transfer", "writtenBytes", written));
        }
        // Count bytes only once they are actually written.
        session.recordWrite(chunk.length, System.currentTimeMillis());
        return Outcome.of(null, "writtenBytes", session.written());
    }

    // Unknown is distinct from a measured zero; actual writes still classify ENOSPC.
    private long streamUsableSpace() {
        try {
            return new StatFs(exportsDir.getAbsolutePath()).getAvailableBytes();
        } catch (RuntimeException e) {
            return -1;
        }
    }

    private boolean hasUnfinishedExport() {
        for (ExportSession session : sessions.values()) {
            if (!session.phase().isTerminal()) {
                return true;
            }
        }
        return false;
    }

    private Outcome notTransferring(String exportId, ExportSession session) {
        if (session != null && session.phase().isTerminal() && session.outcome() != null) {
            return session.outcome();
        }
        return Outcome.of(ExportProtocol.SESSION_MISSING);
    }

    private void expireIdleTransfers() {
        long now = System.currentTimeMillis();
        for (ExportSession session : sessions.values()) {
            if (session.isIdleTransfer(now)) {
                Log.w(TAG, "export id=" + session.id + " transfer expired written=" + session.written());
                finishSession(session, Phase.FAILED,
                        Outcome.of(ExportProtocol.SESSION_MISSING, "reason", "expired"));
            }
        }
    }

    // ------------------------------------------------------------------ save

    private void runSave(ExportSession session) {
        if (session.isCancelRequested()) {
            finishCancelled(session, "save");
            return;
        }
        SaveResult saved;
        try {
            saved = saveToPublicDownloads(session);
        } catch (CancelledException e) {
            finishCancelled(session, "save");
            return;
        } catch (Exception e) {
            Outcome failed = saveFailure("downloads", e);
            Log.w(TAG, "export stage=save id=" + session.id + " target=downloads failed code=" + failed.code
                    + " error=" + e.getClass().getSimpleName());
            if (e instanceof SourceReadException || !session.moveTo(Phase.AWAITING_CHOICE)) {
                if (session.isCancelRequested()) {
                    finishCancelled(session, "save");
                } else {
                    finishSession(session, Phase.FAILED, failed);
                }
                return;
            }
            main.post(() -> offerChoice(session, failed));
            return;
        }
        if (saved == null) {
            // No MediaStore Downloads before Android 10: the picker is the primary target, not a fallback.
            main.post(() -> requestPicker(session, null));
            return;
        }
        complete(session, "downloads", saved.filename);
    }

    /** Returns null before Android 10, where MediaStore Downloads does not exist. */
    private SaveResult saveToPublicDownloads(ExportSession session) throws Exception {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return null;
        }
        // A copy into a volume that cannot hold the file would only fail partway through; a volume
        // shown to be too small goes straight to the choice of another location.
        long usable = sharedStorageUsableSpace();
        if (usable >= 0 && !ExportProtocol.hasRoomForTarget(usable, session.expected)) {
            Log.w(TAG, "export stage=save id=" + session.id + " target=downloads low space expected="
                    + session.expected + " usable=" + usable);
            throw new TargetSpaceException(usable, session.expected);
        }
        String displayName = uniqueExportFilename(session.filename);
        String[] paths = new String[] {
                Environment.DIRECTORY_DOWNLOADS + "/OpenTavern",
                Environment.DIRECTORY_DOWNLOADS
        };
        String primaryMime = session.mimeType.isEmpty() ? "application/json" : session.mimeType;
        String[] mimes = new String[] { primaryMime, "application/octet-stream" };
        ContentResolver resolver = app.getContentResolver();
        Exception last = null;
        for (String relativePath : paths) {
            for (String tryMime : mimes) {
                // Registered before the entry exists, so a process killed right after the insert
                // still leaves recovery a way to find it.
                if (!journal.setTarget(session.id, downloadsTarget(null, displayName, relativePath))) {
                    throw new JournalWriteException();
                }
                Uri item;
                try {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
                    values.put(MediaStore.Downloads.MIME_TYPE, tryMime);
                    values.put(MediaStore.Downloads.IS_PENDING, 1);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, relativePath);
                    item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (item == null) {
                        throw new Exception("MediaStore insert failed");
                    }
                } catch (Exception e) {
                    if (!ExportProtocol.canRetryDownloadTarget(e)) {
                        throw e;
                    }
                    // Only a rejected insert depends on the path or MIME type.
                    last = e;
                    Log.w(TAG, "MediaStore insert failed path=" + relativePath + " mime=" + tryMime + ": " + e.getMessage());
                    continue;
                }
                writeDownload(session, item, displayName, relativePath);
                return new SaveResult(item, displayName);
            }
        }
        throw last != null ? last : new IOException("MediaStore save failed");
    }

    /**
     * Free space on the primary shared volume, which holds Downloads, or -1 when unknown. The
     * app's external files directory sits on that volume and needs no permission to query.
     * A reading of 0 is treated as unknown: File reports 0 for any error as well.
     */
    private long sharedStorageUsableSpace() {
        try {
            File dir = app.getExternalFilesDir(null);
            long usable = dir == null ? 0 : dir.getUsableSpace();
            return usable > 0 ? usable : -1;
        } catch (RuntimeException e) {
            return -1;
        }
    }

    /** Copies into a pending Downloads entry and publishes it; the publish is the commit point. */
    @RequiresApi(Build.VERSION_CODES.Q)
    private void writeDownload(ExportSession session, Uri item, String displayName, String relativePath)
            throws Exception {
        ContentResolver resolver = app.getContentResolver();
        try {
            if (!journal.setTarget(session.id, downloadsTarget(item.toString(), displayName, relativePath))) {
                throw new JournalWriteException();
            }
            try (FileInputStream in = openSource(session.file);
                 OutputStream os = resolver.openOutputStream(item)) {
                if (os == null) {
                    throw new IOException("openOutputStream failed");
                }
                long copied = copyStream(in, os, session);
                if (copied != session.expected) {
                    throw new IOException("copied " + copied + " of " + session.expected + " bytes");
                }
            }
            if (!session.beginCommit()) {
                throw new CancelledException();
            }
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            int rows = resolver.update(item, values, null, null);
            if (rows != 1) {
                throw new IOException("MediaStore publish updated " + rows + " rows");
            }
        } catch (Exception e) {
            if (deleteDownload(item)) {
                journal.clearTarget(session.id);
            } else {
                markResidue(session, "downloads", displayName);
            }
            throw e instanceof SourceReadException || e instanceof CancelledException
                    || e instanceof JournalWriteException ? e : new TargetWriteException(e);
        }
    }

    /**
     * Downloads could not take the file. Explain why and let the user decide whether to
     * pick another location; never switch to the save-as picker silently.
     */
    private void offerChoice(ExportSession session, Outcome failed) {
        if (session.phase() != Phase.AWAITING_CHOICE) {
            return;
        }
        if (pendingChoice != null && pendingChoice.session != session) {
            // Only one export runs at a time, so this should not happen; never replace a choice
            // that another export is still waiting on.
            finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.SAVE_BUSY, "stage", "save"));
            return;
        }
        pendingChoice = new PendingChoice(session, failed);
        showPendingChoice();
    }

    private void showPendingChoice() {
        PendingChoice choice = pendingChoice;
        Activity activity = host == null ? null : host.activity();
        if (choice == null || activity == null || activity.isFinishing() || activity.isDestroyed()) {
            // Shown again when an Activity attaches.
            return;
        }
        if (choiceDialog != null) {
            choiceDialog.dismiss();
        }
        boolean noSpace = ExportProtocol.NO_SPACE.equals(choice.failed.code);
        JSONObject text = fallbackTexts.get(choice.session.id);
        try {
            choiceDialog = new AlertDialog.Builder(activity)
                    .setTitle(uiText(text, "title", "Could not save to Downloads"))
                    .setMessage(noSpace
                            ? uiText(text, "noSpaceMessage",
                                    "There is not enough storage space for Downloads. Choose another location to save the backup, or cancel and free up space.")
                            : uiText(text, "downloadsFailedMessage",
                                    "The backup could not be saved to Downloads. Choose another location to save it, or cancel."))
                    .setPositiveButton(uiText(text, "chooseLabel", "Choose location"), (dialog, which) -> {
                        if (settleChoice(choice)) {
                            requestPicker(choice.session, noSpace ? "no_space" : "downloads_failed");
                        }
                    })
                    .setNegativeButton(uiText(text, "cancelLabel", "Cancel"), (dialog, which) -> declineChoice(choice))
                    .setOnCancelListener(dialog -> declineChoice(choice))
                    .show();
        } catch (Exception e) {
            // No dialog means the user never decided: report the Downloads failure itself.
            Log.e(TAG, "export stage=save fallback dialog failed error=" + e.getClass().getSimpleName());
            if (settleChoice(choice)) {
                finishSession(choice.session, Phase.FAILED, choice.failed);
            }
        }
    }

    private boolean settleChoice(PendingChoice choice) {
        if (pendingChoice != choice) {
            return false;
        }
        pendingChoice = null;
        choiceDialog = null;
        return true;
    }

    // The user saw why Downloads failed and chose not to save elsewhere: that is a cancel.
    private void declineChoice(PendingChoice choice) {
        if (settleChoice(choice)) {
            finishSession(choice.session, Phase.CANCELLED, Outcome.of(ExportProtocol.CANCELLED,
                    "stage", "save", "declinedFallback", choice.failed.code));
        }
    }

    private void requestPicker(ExportSession session, String fallbackReason) {
        if (fallbackReason != null) {
            fallbackReasons.put(session.id, fallbackReason);
        }
        if (!session.moveTo(Phase.AWAITING_PICKER)) {
            if (!session.phase().isTerminal()) {
                finishCancelled(session, "save");
            }
            return;
        }
        if (host == null) {
            pendingPicker = session;
            return;
        }
        launchPicker(session);
    }

    private void launchPicker(ExportSession session) {
        if (session.phase() != Phase.AWAITING_PICKER) {
            return;
        }
        if (pickerSessionId != null) {
            finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.SAVE_BUSY));
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(session.mimeType.isEmpty() ? "application/json" : session.mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, session.filename);
        pickerSessionId = session.id;
        try {
            host.launchSaveAs(intent);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "ACTION_CREATE_DOCUMENT unavailable", e);
            pickerSessionId = null;
            fallbackReasons.put(session.id, "picker_unavailable");
            saveExecutor.execute(() -> saveToAppDir(session));
        } catch (Exception e) {
            Log.e(TAG, "Failed to launch save-as picker", e);
            pickerSessionId = null;
            finishSession(session, Phase.FAILED, Outcome.of(ExportProtocol.SAVE_FAILED,
                    "stage", "save", "target", "saf", "reason", "picker_failed"));
        }
    }

    private void cancelWaiting(ExportSession session) {
        if (pendingChoice != null && pendingChoice.session == session) {
            pendingChoice = null;
            if (choiceDialog != null) {
                choiceDialog.dismiss();
                choiceDialog = null;
            }
        }
        if (pendingPicker == session) {
            pendingPicker = null;
        }
        // An open picker stays open; its late result is discarded in onSaveDocumentResult.
        finishCancelled(session, "save");
    }

    /** The picker created this document for the export; the verified close is the commit point. */
    private void copyToDocument(ExportSession session, Uri uri) {
        if (!session.moveTo(Phase.COPYING)) {
            deleteDocument(uri);
            documentGrants.remove(session.id);
            releaseDocumentGrant(uri.toString());
            if (!session.phase().isTerminal()) {
                finishCancelled(session, "save");
            }
            return;
        }
        boolean verified = false;
        boolean truncated = false;
        try {
            if (!journal.setTarget(session.id, target("saf", uri.toString(), null))) {
                throw new JournalWriteException();
            }
            try (FileInputStream in = openSource(session.file);
                 DocumentOutput out = openForOverwrite(uri)) {
                truncated = out.truncates;
                long copied = copyStream(in, out.stream, session);
                if (copied != session.expected) {
                    throw new IOException("copied " + copied + " of " + session.expected + " bytes");
                }
            }
            // With "wt", success needs every byte written and the stream closed without error;
            // the length read back afterwards is an extra check. A provider that cannot be read
            // back (the restart recovery could not read it either) is a gap in that check, not
            // proof of a bad save: the document stays and the export completes, marked
            // verified=false so the page can tell. With the "w" fallback an old tail is only
            // ruled out by that check, so an unmeasurable document is not reported as saved.
            // Only a length that was read and is wrong counts as incomplete.
            long length = measureDocument(uri);
            verified = length >= 0;
            if (!verified) {
                Log.w(TAG, "export stage=save id=" + session.id + " saved document could not be measured");
            } else if (length != session.expected) {
                throw new IOException("saved document has " + length + " of " + session.expected + " bytes");
            }
            if (!session.beginCommit()) {
                throw new CancelledException();
            }
        } catch (Exception e) {
            Log.e(TAG, "export stage=save id=" + session.id + " target=saf failed error=" + e.getClass().getSimpleName());
            if (deleteDocument(uri)) {
                journal.clearTarget(session.id);
            } else {
                markResidue(session, "saf", session.filename);
            }
            if (e instanceof CancelledException) {
                finishCancelled(session, "save");
            } else {
                finishSession(session, Phase.FAILED, saveFailure("saf", e));
            }
            return;
        }
        if (!verified && !truncated) {
            finishUnconfirmed(session);
            return;
        }
        complete(session, "saf", session.filename, verified);
    }

    /**
     * A document was written but cannot be shown to be complete. It is neither removed (it may
     * be a finished backup) nor reported as saved: its journal target stays, as after a restart
     * check that could not decide, so the next start checks it again, and the grant is kept for
     * that check.
     */
    private void finishUnconfirmed(ExportSession session) {
        Map<String, Object> residue = residues.remove(session.id);
        Outcome outcome = Outcome.of(ExportProtocol.UNCONFIRMED, "stage", "save", "target", "saf",
                "filename", session.filename, "state", "unconfirmed");
        if (residue != null) {
            outcome = outcome.with("residue", residue);
        }
        if (!session.finish(Phase.FAILED, outcome)) {
            return;
        }
        // Recorded before the session is dropped, so a status query never sees it as active.
        journal.markUnconfirmed(session.id, toJson(outcome));
        closeQuietly(session.takeStream());
        deleteQuietly(session.file);
        sessions.remove(session.id, session);
        fallbackTexts.remove(session.id);
        fallbackReasons.remove(session.id);
        documentGrants.remove(session.id);
        Log.i(TAG, "export id=" + session.id + " finished unconfirmed target=saf");
    }

    /** Writes a ".partial" file and renames it; the rename is the commit point. */
    private void saveToAppDir(ExportSession session) {
        if (!session.moveTo(Phase.COPYING)) {
            if (!session.phase().isTerminal()) {
                finishCancelled(session, "save");
            }
            return;
        }
        File partial = null;
        File dest = null;
        boolean renamed = false;
        try {
            File dir = app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) {
                dir = new File(app.getFilesDir(), "downloads");
            }
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("Cannot create app downloads dir");
            }
            dest = unusedFile(dir, uniqueExportFilename(session.filename));
            partial = new File(dir, dest.getName() + ".partial");
            if (!journal.setTarget(session.id, target("app", partial.getPath(), dest.getPath()))) {
                throw new JournalWriteException();
            }
            try (FileInputStream in = openSource(session.file);
                 FileOutputStream out = new FileOutputStream(partial)) {
                long copied = copyStream(in, out, session);
                if (copied != session.expected) {
                    throw new IOException("copied " + copied + " of " + session.expected + " bytes");
                }
            }
            if (partial.length() != session.expected) {
                throw new IOException("partial file has " + partial.length() + " bytes");
            }
            if (!session.beginCommit()) {
                throw new CancelledException();
            }
            // Never replace an existing file.
            if (dest.exists() || !partial.renameTo(dest)) {
                throw new IOException("rename failed");
            }
            renamed = true;
            if (dest.length() != session.expected) {
                throw new IOException("saved file has " + dest.length() + " bytes");
            }
        } catch (Exception e) {
            Log.e(TAG, "App-dir export failed", e);
            boolean cleaned = deleteIfExists(partial) && (!renamed || deleteIfExists(dest));
            if (cleaned) {
                journal.clearTarget(session.id);
            } else {
                markResidue(session, "app", dest != null ? dest.getName() : session.filename);
            }
            if (e instanceof CancelledException) {
                finishCancelled(session, "save");
            } else {
                finishSession(session, Phase.FAILED, saveFailure("app", e));
            }
            return;
        }
        complete(session, "app", dest.getName());
    }

    private void complete(ExportSession session, String where, String filename) {
        complete(session, where, filename, true);
    }

    private void complete(ExportSession session, String where, String filename, boolean verified) {
        Outcome result = Outcome.of(null,
                "where", where, "filename", filename, "fallbackReason", fallbackReasons.get(session.id));
        Outcome done = finishSession(session, Phase.COMPLETED, verified ? result : result.with("verified", false));
        if (done.isSuccess()) {
            main.post(() -> Toast.makeText(app, "Saved: " + filename, Toast.LENGTH_LONG).show());
        }
    }

    private void finishCancelled(ExportSession session, String stage) {
        finishSession(session, Phase.CANCELLED, Outcome.of(ExportProtocol.CANCELLED, "stage", stage));
    }

    /**
     * Records the single terminal state, removes the temporary file and journals the
     * result. Returns the outcome the session actually ended with.
     */
    private Outcome finishSession(ExportSession session, Phase terminal, Outcome result) {
        Map<String, Object> residue = residues.remove(session.id);
        Outcome outcome = residue == null ? result : result.with("residue", residue);
        if (!session.finish(terminal, outcome)) {
            return session.outcome() != null ? session.outcome() : outcome;
        }
        closeQuietly(session.takeStream());
        deleteQuietly(session.file);
        sessions.remove(session.id, session);
        fallbackTexts.remove(session.id);
        fallbackReasons.remove(session.id);
        String documentLocation = documentGrants.remove(session.id);
        journal.markTerminal(session.id, journalState(terminal), toJson(outcome));
        if (documentLocation != null) {
            releaseGrantOnceRecorded(documentLocation);
        }
        Log.i(TAG, "export id=" + session.id + " finished state=" + terminal
                + (outcome.code != null ? " code=" + outcome.code : ""));
        return outcome;
    }

    private void markResidue(ExportSession session, String target, String filename) {
        residues.put(session.id, residue(target, filename));
    }

    // ------------------------------------------------------------------ restart recovery

    private static final class Probe {
        final TargetState state;
        final Uri uri;
        final String filename;

        Probe(TargetState state, Uri uri, String filename) {
            this.state = state;
            this.uri = uri;
            this.filename = filename;
        }

        static Probe of(TargetState state) {
            return new Probe(state, null, null);
        }
    }

    private void recoverAfterRestart() {
        for (JSONObject record : journal.recordsToRecover()) {
            String id = record.optString("id");
            JSONObject target = record.optJSONObject("target");
            String filename = record.optString("filename");
            String kind = target == null ? "" : target.optString("kind");
            long expected = ExportJournal.expectedForRecovery(record);
            // Unsealed streams never have a target. If a malformed/future record does,
            // preserve it rather than interpreting an unknown size as incomplete.
            Probe probe = target == null ? Probe.of(TargetState.GONE)
                    : expected < 0 ? Probe.of(TargetState.UNKNOWN) : probeTarget(target, expected);
            Outcome interrupted = Outcome.of(ExportProtocol.INTERRUPTED);
            switch (probe.state) {
                case SAVED:
                    journal.markTerminal(id, ExportJournal.COMPLETED, toJson(Outcome.of(null, "where", kind,
                            "filename", probe.filename != null ? probe.filename : filename, "recovered", true)));
                    break;
                case INCOMPLETE:
                    journal.markTerminal(id, ExportJournal.FAILED, toJson(removeTarget(target, probe)
                            ? interrupted : interrupted.with("residue", residue(kind, filename))));
                    break;
                case GONE:
                    journal.markTerminal(id, ExportJournal.FAILED, toJson(interrupted));
                    break;
                default:
                    // Never remove what could not be checked: it may be a finished backup.
                    journal.markUnconfirmed(id, toJson(Outcome.of(ExportProtocol.UNCONFIRMED,
                            "target", kind, "filename", filename)));
                    break;
            }
            Log.i(TAG, "export id=" + id + " recovered after restart target=" + kind + " state=" + probe.state);
        }
        // Settled records no longer need their documents; unconfirmed ones keep their grants.
        // Nothing is released unless the settled records are on disk.
        if (journal.flush()) {
            releaseUnusedDocumentGrants();
        } else {
            Log.w(TAG, "export keeps document grants: journal not on disk");
        }
        // No session of this process exists yet, so every temporary file is left over.
        deleteChildren(exportsDir);
        deleteChildren(new File(app.getCacheDir(), "exports"));
    }

    /** Checks a target without changing it; any failure of the check itself is UNKNOWN. */
    private Probe probeTarget(JSONObject target, long expected) {
        String kind = target.optString("kind");
        try {
            if ("downloads".equals(kind)) {
                return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? probeDownload(target, expected)
                        : Probe.of(TargetState.UNKNOWN);
            }
            if ("saf".equals(kind)) {
                Uri uri = Uri.parse(target.optString("location"));
                long length = measureDocument(uri);
                boolean missing = length < 0 && documentConfirmedMissing(uri);
                return new Probe(ExportRecovery.documentProbeState(length, expected, missing), uri, null);
            }
            if ("app".equals(kind)) {
                File partial = new File(target.optString("location"));
                File dest = new File(target.optString("finalPath"));
                return new Probe(ExportRecovery.appDirState(dest.exists(), dest.length(), partial.exists(), expected),
                        null, dest.getName());
            }
        } catch (Exception e) {
            Log.w(TAG, "export recovery check failed target=" + kind + " error=" + e.getClass().getSimpleName());
        }
        return Probe.of(TargetState.UNKNOWN);
    }

    /**
     * Looks the entry up by its recorded URI. When the process died before the URI was
     * recorded, only the export's own empty insert may be found by name; see
     * {@link ExportRecovery#unwrittenInsert}.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    private Probe probeDownload(JSONObject target, long expected) {
        String location = target.optString("location", "");
        if (location.isEmpty()) {
            return probeUnwrittenDownload(target);
        }
        Uri uri = Uri.parse(location);
        Cursor cursor = queryDownloads(uri, null, null);
        if (cursor == null) {
            // A null cursor is a provider failure, not "no such entry".
            return Probe.of(ExportRecovery.downloadState(false, false, false, 0, expected));
        }
        try {
            if (!cursor.moveToFirst()) {
                return Probe.of(ExportRecovery.downloadState(true, false, false, 0, expected));
            }
            return new Probe(ExportRecovery.downloadState(true, true, cursor.getInt(1) != 0, cursor.getLong(2), expected),
                    uri, cursor.getString(3));
        } finally {
            cursor.close();
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private Probe probeUnwrittenDownload(JSONObject target) {
        String displayName = target.optString("displayName", "");
        long registeredAt = target.optLong("registeredAt", -1);
        if (displayName.isEmpty() || registeredAt < 0) {
            return Probe.of(TargetState.UNKNOWN);
        }
        Cursor cursor = queryDownloads(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.OWNER_PACKAGE_NAME + "=?",
                new String[] { displayName, app.getPackageName() });
        if (cursor == null) {
            return Probe.of(TargetState.UNKNOWN);
        }
        List<Long> ids = new ArrayList<>();
        List<ExportRecovery.NamedEntry> entries = new ArrayList<>();
        try {
            while (cursor.moveToNext()) {
                ids.add(cursor.getLong(0));
                entries.add(new ExportRecovery.NamedEntry(cursor.getInt(1) != 0, cursor.getLong(2),
                        cursor.getLong(4), cursor.getString(5)));
            }
        } finally {
            cursor.close();
        }
        ExportRecovery.Match match = ExportRecovery.unwrittenInsert(entries,
                target.optString("relativePath", ""), registeredAt);
        Uri uri = match.index >= 0
                ? ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ids.get(match.index))
                : null;
        return new Probe(match.state, uri, displayName);
    }

    /** Includes pending entries; returns null when the provider fails. */
    @RequiresApi(Build.VERSION_CODES.Q)
    private Cursor queryDownloads(Uri uri, String selection, String[] selectionArgs) {
        String[] projection = new String[] {
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.IS_PENDING,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.MediaColumns.RELATIVE_PATH
        };
        ContentResolver resolver = app.getContentResolver();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Bundle query = new Bundle();
            query.putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_INCLUDE);
            if (selection != null) {
                query.putString(ContentResolver.QUERY_ARG_SQL_SELECTION, selection);
                query.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, selectionArgs);
            }
            return resolver.query(uri, projection, query, null);
        }
        //noinspection deprecation
        return resolver.query(MediaStore.setIncludePending(uri), projection, selection, selectionArgs, null);
    }

    private boolean removeTarget(JSONObject target, Probe probe) {
        String kind = target.optString("kind");
        if ("downloads".equals(kind)) {
            return probe.uri != null && deleteDownload(probe.uri);
        }
        if ("saf".equals(kind)) {
            return probe.uri != null && deleteDocument(probe.uri);
        }
        return "app".equals(kind) && deleteIfExists(new File(target.optString("location")));
    }

    private static Map<String, Object> residue(String target, String filename) {
        Map<String, Object> residue = new LinkedHashMap<>();
        residue.put("target", target);
        residue.put("filename", filename);
        return residue;
    }

    // ------------------------------------------------------------------ status

    private JSONObject status(String exportId) {
        ExportSession session = sessions.get(exportId);
        if (session != null) {
            Phase phase = session.phase();
            if (!phase.isTerminal()) {
                return json("state", "active", "phase", phase.name().toLowerCase(Locale.US));
            }
            return json("state", journalState(phase), "result", toJson(session.outcome()));
        }
        JSONObject record = journal.find(exportId);
        if (record == null) {
            return json("state", "unknown");
        }
        String state = record.optString("state");
        if (ExportJournal.ACTIVE.equals(state)) {
            // Left by a previous process; settled by recoverAfterRestart shortly.
            return json("state", "active", "phase", "recovering");
        }
        return json("state", state, "result", record.optJSONObject("result"));
    }

    private static String journalState(Phase terminal) {
        if (terminal == Phase.COMPLETED) {
            return ExportJournal.COMPLETED;
        }
        return terminal == Phase.CANCELLED ? ExportJournal.CANCELLED : ExportJournal.FAILED;
    }

    // ------------------------------------------------------------------ helpers

    private void respond(Reply reply, JSONObject result) {
        main.post(() -> reply.send(result));
    }

    private static Outcome saveFailure(String target, Exception e) {
        if (e instanceof SourceReadException) {
            return Outcome.of(ExportProtocol.SAVE_FAILED, "stage", "save", "target", target, "reason", "source");
        }
        if (e instanceof JournalWriteException) {
            return Outcome.of(ExportProtocol.SAVE_FAILED, "stage", "save", "target", target, "reason", "journal");
        }
        if (e instanceof TargetSpaceException) {
            TargetSpaceException space = (TargetSpaceException) e;
            return Outcome.of(ExportProtocol.NO_SPACE, "stage", "save", "target", target, "evidence", "precheck",
                    "requiredBytes", space.requiredBytes, "availableBytes", space.availableBytes);
        }
        return Outcome.of(ExportProtocol.isNoSpace(e) ? ExportProtocol.NO_SPACE : ExportProtocol.SAVE_FAILED,
                "stage", "save", "target", target);
    }

    private static JSONObject outcome(String errorCode, Object... fields) {
        return toJson(Outcome.of(errorCode, fields));
    }

    private static JSONObject toJson(Outcome outcome) {
        JSONObject result = new JSONObject();
        try {
            result.put("success", outcome.isSuccess());
            if (outcome.code != null) {
                result.put("code", outcome.code);
            }
            for (Map.Entry<String, Object> field : outcome.fields.entrySet()) {
                result.put(field.getKey(), toJsonValue(field.getValue()));
            }
        } catch (JSONException e) {
            // Keys are literals and values are strings, integers, booleans, maps or arrays.
            Log.e(TAG, "Failed to build export result", e);
        }
        return result;
    }

    private static Object toJsonValue(Object value) throws JSONException {
        if (!(value instanceof Map)) {
            return value;
        }
        JSONObject object = new JSONObject();
        for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
            object.put(String.valueOf(entry.getKey()), toJsonValue(entry.getValue()));
        }
        return object;
    }

    private static JSONObject json(Object... keyValues) {
        JSONObject object = new JSONObject();
        try {
            for (int i = 0; i + 1 < keyValues.length; i += 2) {
                object.put((String) keyValues[i], keyValues[i + 1]);
            }
        } catch (JSONException e) {
            Log.e(TAG, "Failed to build export status", e);
        }
        return object;
    }

    private static JSONObject target(String kind, String location, String finalPath) {
        return json("kind", kind, "location", location, "finalPath", finalPath);
    }

    private static JSONObject downloadsTarget(String location, String displayName, String relativePath) {
        // registeredAt lets recovery tell this export's insert from an older same-named entry.
        return json("kind", "downloads", "location", location, "displayName", displayName,
                "relativePath", relativePath, "registeredAt", System.currentTimeMillis());
    }

    private static String uiText(JSONObject text, String key, String fallback) {
        String value = text == null ? "" : text.optString(key, "").trim();
        return value.isEmpty() ? fallback : value;
    }

    /** A picked document opened for writing, and whether the provider truncates old content. */
    private static final class DocumentOutput implements AutoCloseable {
        final OutputStream stream;
        final boolean truncates;

        DocumentOutput(OutputStream stream, boolean truncates) {
            this.stream = stream;
            this.truncates = truncates;
        }

        @Override
        public void close() throws IOException {
            stream.close();
        }
    }

    private DocumentOutput openForOverwrite(Uri uri) throws IOException {
        ContentResolver resolver = app.getContentResolver();
        OutputStream os;
        boolean truncates = true;
        try {
            os = resolver.openOutputStream(uri, "wt");
        } catch (IllegalArgumentException | UnsupportedOperationException | FileNotFoundException e) {
            // Some providers reject "wt". Whether plain "w" truncates is up to the provider, so
            // an old tail can only be ruled out by the length check after closing.
            Log.w(TAG, "export stage=save provider rejected \"wt\" error=" + e.getClass().getSimpleName());
            os = resolver.openOutputStream(uri, "w");
            truncates = false;
        }
        if (os == null) {
            throw new IOException("openOutputStream failed");
        }
        return new DocumentOutput(os, truncates);
    }

    /**
     * Length of a document after it was closed, or -1 when no way of reading it worked. Each
     * way is tried in turn, and a failure of one (including FileNotFoundException, which
     * providers also throw for an access mode they do not support) is not an answer.
     */
    private long measureDocument(Uri uri) {
        ContentResolver resolver = app.getContentResolver();
        try (ParcelFileDescriptor descriptor = resolver.openFileDescriptor(uri, "r")) {
            long size = descriptor == null ? -1 : descriptor.getStatSize();
            if (size >= 0) {
                return size;
            }
        } catch (Exception e) {
            Log.w(TAG, "export document stat unavailable error=" + e.getClass().getSimpleName());
        }
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in != null) {
                byte[] buf = new byte[64 * 1024];
                long total = 0;
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                }
                return total;
            }
        } catch (Exception e) {
            Log.w(TAG, "export document read unavailable error=" + e.getClass().getSimpleName());
        }
        return -1;
    }

    /** True only when the provider answered a metadata query with no row for the document. */
    private boolean documentConfirmedMissing(Uri uri) {
        try (Cursor cursor = app.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME },
                null, null, null)) {
            return cursor != null && !cursor.moveToFirst();
        } catch (Exception e) {
            return false;
        }
    }

    private boolean deleteDocument(Uri uri) {
        try {
            return DocumentsContract.deleteDocument(app.getContentResolver(), uri);
        } catch (FileNotFoundException gone) {
            return true;
        } catch (Exception e) {
            Log.w(TAG, "export could not delete document error=" + e.getClass().getSimpleName());
            return false;
        }
    }

    private boolean deleteDownload(Uri uri) {
        try {
            app.getContentResolver().delete(uri, null, null);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "export could not delete Downloads entry error=" + e.getClass().getSimpleName());
            return false;
        }
    }

    private static FileInputStream openSource(File source) throws SourceReadException {
        try {
            return new FileInputStream(source);
        } catch (FileNotFoundException e) {
            throw new SourceReadException(e);
        }
    }

    /** Copies until EOF, stopping between buffers once the session is cancelled. */
    private static long copyStream(InputStream in, OutputStream os, ExportSession session) throws IOException {
        byte[] buf = new byte[64 * 1024];
        long total = 0;
        while (true) {
            if (session.isCancelRequested() || Thread.currentThread().isInterrupted()) {
                throw new CancelledException();
            }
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
            total += n;
        }
        os.flush();
        return total;
    }

    private static ExecutorService newSerialExecutor(String name) {
        return Executors.newSingleThreadExecutor(r -> {
            Thread thread = new Thread(r, name);
            thread.setDaemon(true);
            return thread;
        });
    }

    private static void closeQuietly(OutputStream stream) {
        if (stream == null) {
            return;
        }
        try {
            stream.close();
        } catch (Exception ignored) {
        }
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private static boolean deleteIfExists(File file) {
        return file == null || !file.exists() || file.delete();
    }

    private static void deleteChildren(File dir) {
        File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        for (File child : children) {
            deleteQuietly(child);
        }
    }

    private static File unusedFile(File dir, String name) {
        File file = new File(dir, name);
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; file.exists(); i++) {
            file = new File(dir, base + "_" + i + ext);
        }
        return file;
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

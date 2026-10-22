package com.hajimides.opentavern;

import java.io.File;
import java.io.FileOutputStream;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * One native export, from its first chunk until exactly one terminal state.
 *
 * The bridge, transfer and save threads all touch a session, so every state change is
 * synchronized here. Kept free of Android APIs so the lifecycle rules (cancel before or
 * after the commit point, one terminal state, idle transfers) are covered by JVM tests.
 */
final class ExportSession {
    enum Phase {
        TRANSFERRING,
        SAVING,
        AWAITING_CHOICE,
        AWAITING_PICKER,
        COPYING,
        COMMITTING,
        COMPLETED,
        CANCELLED,
        FAILED;

        boolean isTerminal() {
            return this == COMPLETED || this == CANCELLED || this == FAILED;
        }
    }

    enum CancelDecision {
        /** The session already finished; report its recorded outcome. */
        ALREADY_FINISHED,
        /** Nothing is running for the session; the caller cleans up and finishes it now. */
        NOW,
        /** A save task owns the files; it stops at its next check and cleans up. */
        DEFERRED,
        /** The target is being committed; the save completes and cannot be undone. */
        TOO_LATE
    }

    /** Business result: {success:true, ...fields} or {success:false, code, ...fields}. */
    static final class Outcome {
        final String code;
        final Map<String, Object> fields;

        private Outcome(String code, Map<String, Object> fields) {
            this.code = code;
            this.fields = Collections.unmodifiableMap(fields);
        }

        boolean isSuccess() {
            return code == null;
        }

        /** Null values are left out, so optional fields can be passed unconditionally. */
        static Outcome of(String code, Object... keyValues) {
            Map<String, Object> fields = new LinkedHashMap<>();
            for (int i = 0; i + 1 < keyValues.length; i += 2) {
                if (keyValues[i + 1] != null) {
                    fields.put((String) keyValues[i], keyValues[i + 1]);
                }
            }
            return new Outcome(code, fields);
        }

        Outcome with(String key, Object value) {
            Map<String, Object> next = new LinkedHashMap<>(fields);
            if (value != null) {
                next.put(key, value);
            }
            return new Outcome(code, next);
        }
    }

    final String id;
    final String filename;
    final String mimeType;
    final File file;
    // -1 is used only by the new stream constructor path, never by the legacy bridge.
    final boolean streaming;
    volatile long expected;
    private boolean sealed;
    private long spaceCheckWritten = -1;
    private long spaceCheckAt;

    private FileOutputStream out;
    private Phase phase = Phase.TRANSFERRING;
    private long written;
    private long lastActivityMillis;
    private boolean cancelRequested;
    private Outcome outcome;

    ExportSession(String id, String filename, String mimeType, File file, FileOutputStream out,
                  long expected, long nowMillis) {
        this.id = id;
        this.filename = filename;
        this.mimeType = mimeType;
        this.file = file;
        this.out = out;
        this.expected = expected;
        this.streaming = expected == -1;
        this.lastActivityMillis = nowMillis;
    }

    synchronized Phase phase() {
        return phase;
    }

    synchronized long written() {
        return written;
    }

    /** The open temporary file while transferring, otherwise null. */
    synchronized FileOutputStream transferStream() {
        return phase == Phase.TRANSFERRING && !cancelRequested && !sealed ? out : null;
    }

    synchronized boolean canSeal(long finalBytes, long fileBytes) {
        return streaming && !sealed && phase == Phase.TRANSFERRING && !cancelRequested
                && finalBytes > 0 && finalBytes <= ExportProtocol.MAX_SAFE_BYTES
                && finalBytes == written && finalBytes == fileBytes;
    }

    // Call only after the final size has been committed to the journal.
    synchronized boolean seal(long finalBytes, long fileBytes) {
        if (!canSeal(finalBytes, fileBytes)) return false;
        expected = finalBytes;
        sealed = true;
        return true;
    }

    synchronized boolean needsSpaceCheck(long now) {
        return spaceCheckWritten < 0 || written - spaceCheckWritten >= ExportProtocol.SPACE_CHECK_BYTES
                || now - spaceCheckAt >= ExportProtocol.SPACE_CHECK_MILLIS;
    }

    synchronized void recordSpaceCheck(long now) {
        spaceCheckWritten = written;
        spaceCheckAt = now;
    }

    synchronized void recordWrite(long bytes, long nowMillis) {
        written += bytes;
        lastActivityMillis = nowMillis;
    }

    synchronized boolean isIdleTransfer(long nowMillis) {
        return phase == Phase.TRANSFERRING
                && nowMillis - lastActivityMillis >= ExportProtocol.IDLE_TRANSFER_MILLIS;
    }

    /** Detaches the temporary file stream so it is closed exactly once. */
    synchronized FileOutputStream takeStream() {
        FileOutputStream stream = out;
        out = null;
        return stream;
    }

    /**
     * Moves to a non-terminal phase. Refused once the session finished, while it is
     * committing, or after a cancel request, so a late callback cannot restart a save.
     */
    synchronized boolean moveTo(Phase next) {
        if (next.isTerminal() || next == Phase.COMMITTING
                || phase.isTerminal() || phase == Phase.COMMITTING || cancelRequested
                || (streaming && !sealed && next != Phase.TRANSFERRING)) {
            return false;
        }
        phase = next;
        return true;
    }

    /**
     * Passes the commit point. After this, a cancel request can no longer undo the save;
     * before it, a pending cancel wins and the caller must clean up instead.
     */
    synchronized boolean beginCommit() {
        if (phase.isTerminal() || phase == Phase.COMMITTING || cancelRequested || (streaming && !sealed)) {
            return false;
        }
        phase = Phase.COMMITTING;
        return true;
    }

    synchronized CancelDecision requestCancel() {
        if (phase.isTerminal()) {
            return CancelDecision.ALREADY_FINISHED;
        }
        if (phase == Phase.COMMITTING) {
            return CancelDecision.TOO_LATE;
        }
        cancelRequested = true;
        return phase == Phase.SAVING || phase == Phase.COPYING
                ? CancelDecision.DEFERRED
                : CancelDecision.NOW;
    }

    synchronized boolean isCancelRequested() {
        return cancelRequested;
    }

    /** Records the single terminal state; later attempts are ignored and return false. */
    synchronized boolean finish(Phase terminal, Outcome result) {
        if (!terminal.isTerminal() || phase.isTerminal()) {
            return false;
        }
        phase = terminal;
        outcome = result;
        return true;
    }

    synchronized Outcome outcome() {
        return outcome;
    }
}

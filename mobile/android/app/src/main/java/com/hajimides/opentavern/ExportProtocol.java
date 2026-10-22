package com.hajimides.opentavern;

import java.io.IOException;

/**
 * Export bridge protocol constants and checks.
 *
 * Kept free of Android APIs so the limits and error classification can be covered
 * by plain JVM unit tests. The WebView front end reads these values through
 * {@code getExportCapabilities}; it must not keep its own copy of the limit.
 */
final class ExportProtocol {
    // 3: appends carry their byte offset; finishExport returns at once and the save is
    // followed through getExportStatus.
    // 4: separate unknown-length stream entry points; legacy calls retain their cap.
    static final int PROTOCOL_VERSION = 4;
    static final int STREAM_EXPORT_VERSION = 1;
    static final long MAX_SAFE_BYTES = 9007199254740991L;
    static final int ERROR_PROTOCOL_VERSION = 1;
    // The largest single export file. The transfer is chunked and written to disk, so this bounds
    // disk use (temporary file plus target), not memory. 512 MiB is the candidate from
    // docs/android-large-backup-revised-plan.md §4.1; the released value follows the device
    // measurements of §3.4. Front ends that cannot read the capabilities keep 200 MiB.
    static final long MAX_EXPORT_BYTES = 512L * 1024L * 1024L;
    // ~240 KiB raw becomes ~320 KiB base64 per bridge message.
    static final int CHUNK_BYTES = 240 * 1024;
    static final int MAX_BASE64_CHARS = ((CHUNK_BYTES + 2) / 3) * 4;
    static final long SPACE_CHECK_BYTES = 4L * 1024L * 1024L;
    static final long SPACE_CHECK_MILLIS = 1000L;
    // Room kept free beyond the temporary file itself when checking the export volume.
    static final long TEMP_SPACE_MARGIN_BYTES = 8L * 1024L * 1024L;
    // A transfer with no chunk for this long belongs to a page that went away.
    static final long IDLE_TRANSFER_MILLIS = 2L * 60L * 1000L;
    // Finished exports stay queryable for this long (and at most MAX_RECORDS of them).
    static final long RECORD_RETENTION_MILLIS = 24L * 60L * 60L * 1000L;
    static final int MAX_RECORDS = 20;

    static final String TOO_LARGE = "EXPORT_TOO_LARGE";
    static final String INVALID_REQUEST = "EXPORT_INVALID_REQUEST";
    static final String SESSION_MISSING = "EXPORT_SESSION_MISSING";
    static final String INVALID_CHUNK = "EXPORT_INVALID_CHUNK";
    static final String SIZE_MISMATCH = "EXPORT_SIZE_MISMATCH";
    static final String WRITE_FAILED = "EXPORT_WRITE_FAILED";
    static final String NO_SPACE = "EXPORT_NO_SPACE";
    static final String CANCELLED = "EXPORT_CANCELLED";
    static final String SAVE_FAILED = "EXPORT_SAVE_FAILED";
    static final String SAVE_BUSY = "EXPORT_SAVE_BUSY";
    static final String INTERRUPTED = "EXPORT_INTERRUPTED";
    // Recovery could not tell whether a target was saved; it is kept and checked again later.
    static final String UNCONFIRMED = "EXPORT_SAVE_UNCONFIRMED";

    /** Reading the cached export failed; switching save targets cannot help. */
    static final class SourceReadException extends IOException {
        SourceReadException(IOException cause) {
            super("Export cache read failed", cause);
        }
    }

    /** A save target accepted the file but writing, closing or publishing it failed. */
    static final class TargetWriteException extends IOException {
        TargetWriteException(Exception cause) {
            super("Export target write failed", cause);
        }
    }

    /** The export journal could not record a target, so the target must not be written. */
    static final class JournalWriteException extends IOException {
        JournalWriteException() {
            super("Export journal write failed");
        }
    }

    /** The save target's volume was shown to be too small before anything was written to it. */
    static final class TargetSpaceException extends IOException {
        final long availableBytes;
        final long requiredBytes;

        TargetSpaceException(long availableBytes, long requiredBytes) {
            super("Export target has " + availableBytes + " of " + requiredBytes + " bytes free");
            this.availableBytes = availableBytes;
            this.requiredBytes = requiredBytes;
        }
    }

    /** The session was cancelled while its file was being copied. */
    static final class CancelledException extends IOException {
        CancelledException() {
            super("Export cancelled");
        }
    }

    private ExportProtocol() {
    }

    /**
     * Only a rejected insert (path or MIME type not accepted) may be retried with another
     * Downloads path or MIME type. Write, close and publish failures and unreadable sources
     * would just copy the whole file again on the same volume.
     */
    static boolean canRetryDownloadTarget(Throwable error) {
        return !(error instanceof SourceReadException)
                && !(error instanceof TargetWriteException)
                && !(error instanceof CancelledException)
                && !(error instanceof JournalWriteException)
                && !isNoSpace(error);
    }

    /**
     * Returns the declared export size in bytes, or -1 when the value is missing,
     * negative, fractional or not a number.
     */
    static long parseExpectedBytes(Object value) {
        if (!(value instanceof Number)) {
            return -1;
        }
        Number number = (Number) value;
        long whole = number.longValue();
        return whole >= 0 && whole <= MAX_SAFE_BYTES && whole == number.doubleValue() ? whole : -1;
    }

    /**
     * Returns the error code for appending {@code chunkBytes} to an export that has
     * already written {@code written} bytes, or null when the chunk fits.
     */
    static String checkAppend(long written, long chunkBytes, long expected) {
        if (written < 0 || chunkBytes <= 0 || written > MAX_SAFE_BYTES
                || chunkBytes > MAX_SAFE_BYTES - written) return INVALID_CHUNK;
        long next = written + chunkBytes;
        if (next > MAX_EXPORT_BYTES) {
            return TOO_LARGE;
        }
        if (next > expected) {
            return SIZE_MISMATCH;
        }
        return null;
    }

    static String checkStreamAppend(long written, long chunkBytes) {
        if (written < 0 || written > MAX_SAFE_BYTES || chunkBytes <= 0 || chunkBytes > CHUNK_BYTES
                || chunkBytes > MAX_SAFE_BYTES - written) return INVALID_CHUNK;
        return null;
    }

    static boolean validEncodedChunk(String chunk) {
        return chunk != null && !chunk.isEmpty() && chunk.length() <= MAX_BASE64_CHARS;
    }

    /**
     * A chunk must start exactly where the previous one ended, so a repeated or
     * reordered chunk is rejected instead of being written twice.
     */
    static boolean isNextChunk(long offset, long written) {
        return offset >= 0 && offset == written;
    }

    /** The export volume must hold the whole temporary file plus a safety margin. */
    static boolean hasRoomForTemp(long usableBytes, long expectedBytes) {
        return expectedBytes >= 0 && usableBytes >= TEMP_SPACE_MARGIN_BYTES
                && expectedBytes <= usableBytes - TEMP_SPACE_MARGIN_BYTES;
    }

    /**
     * The target volume must hold the file itself. No margin: this check only stops a copy that
     * is certain to fail, and a write that runs out of space is still reported as such.
     */
    static boolean hasRoomForTarget(long usableBytes, long expectedBytes) {
        return usableBytes >= expectedBytes;
    }

    /**
     * True only when the failure carries evidence of a full volume (ENOSPC/EDQUOT), or the
     * target was shown to be too small before writing.
     * Other I/O errors must not be reported to the user as "out of space".
     */
    static boolean isNoSpace(Throwable error) {
        Throwable current = error;
        for (int depth = 0; current != null && depth < 8; depth++) {
            if (current instanceof TargetSpaceException) {
                return true;
            }
            String message = current.getMessage();
            if (message != null && (message.contains("ENOSPC")
                    || message.contains("EDQUOT")
                    || message.contains("No space left on device"))) {
                return true;
            }
            current = current.getCause();
        }
        return false;
    }
}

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
    static final int PROTOCOL_VERSION = 2;
    static final int ERROR_PROTOCOL_VERSION = 1;
    static final long MAX_EXPORT_BYTES = 200L * 1024L * 1024L; // 200 MiB safety cap
    // ~240 KiB raw becomes ~320 KiB base64 per bridge message.
    static final int CHUNK_BYTES = 240 * 1024;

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
        return whole >= 0 && whole == number.doubleValue() ? whole : -1;
    }

    /**
     * Returns the error code for appending {@code chunkBytes} to an export that has
     * already written {@code written} bytes, or null when the chunk fits.
     */
    static String checkAppend(long written, long chunkBytes, long expected) {
        long next = written + chunkBytes;
        if (next > MAX_EXPORT_BYTES) {
            return TOO_LARGE;
        }
        if (next > expected) {
            return SIZE_MISMATCH;
        }
        return null;
    }

    /**
     * True only when the failure carries evidence of a full volume (ENOSPC/EDQUOT).
     * Other I/O errors must not be reported to the user as "out of space".
     */
    static boolean isNoSpace(Throwable error) {
        Throwable current = error;
        for (int depth = 0; current != null && depth < 8; depth++) {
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

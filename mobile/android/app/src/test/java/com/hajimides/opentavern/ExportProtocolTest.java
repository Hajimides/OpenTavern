package com.hajimides.opentavern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.IOException;

import org.junit.Test;

public class ExportProtocolTest {
    private static final long MAX = ExportProtocol.MAX_EXPORT_BYTES;

    @Test
    public void streamAppendsCrossTheLegacyLimitButStayWithinSafeIntegers() {
        assertNull(ExportProtocol.checkStreamAppend(MAX, 1));
        assertNull(ExportProtocol.checkStreamAppend(2L * 1024 * 1024 * 1024, ExportProtocol.CHUNK_BYTES));
        assertNull(ExportProtocol.checkStreamAppend(ExportProtocol.MAX_SAFE_BYTES - 1, 1));
        for (long written : new long[] {-1, ExportProtocol.MAX_SAFE_BYTES, Long.MAX_VALUE}) {
            assertEquals(ExportProtocol.INVALID_CHUNK, ExportProtocol.checkStreamAppend(written, 1));
        }
        for (long chunk : new long[] {-1, 0, ExportProtocol.CHUNK_BYTES + 1, Long.MAX_VALUE}) {
            assertEquals(ExportProtocol.INVALID_CHUNK, ExportProtocol.checkStreamAppend(0, chunk));
        }
        assertEquals(ExportProtocol.INVALID_CHUNK, ExportProtocol.checkAppend(Long.MAX_VALUE, 1, Long.MAX_VALUE));
        assertEquals(-1, ExportProtocol.parseExpectedBytes(ExportProtocol.MAX_SAFE_BYTES + 1));
        assertEquals(-1, ExportProtocol.parseExpectedBytes(Long.MAX_VALUE));
        assertEquals(ExportProtocol.MAX_SAFE_BYTES, ExportProtocol.parseExpectedBytes((double) ExportProtocol.MAX_SAFE_BYTES));
    }

    @Test
    public void encodedChunksAndSpaceChecksCannotOverflow() {
        assertFalse(ExportProtocol.validEncodedChunk(null));
        assertFalse(ExportProtocol.validEncodedChunk(""));
        assertTrue(ExportProtocol.validEncodedChunk("A".repeat(ExportProtocol.MAX_BASE64_CHARS)));
        assertFalse(ExportProtocol.validEncodedChunk("A".repeat(ExportProtocol.MAX_BASE64_CHARS + 1)));
        assertFalse(ExportProtocol.hasRoomForTemp(Long.MAX_VALUE, Long.MAX_VALUE));
        assertFalse(ExportProtocol.hasRoomForTemp(0, -1));
        assertTrue(ExportProtocol.hasRoomForTemp(ExportProtocol.TEMP_SPACE_MARGIN_BYTES + ExportProtocol.CHUNK_BYTES,
                ExportProtocol.CHUNK_BYTES));
    }

    @Test
    public void maxExportBytesIs512MiB() {
        assertEquals(512L * 1024L * 1024L, MAX);
    }

    @Test
    public void checkAppendStopsExactlyAtTheCap() {
        assertNull(ExportProtocol.checkAppend(MAX - 1, 1, MAX));
        assertEquals(ExportProtocol.TOO_LARGE, ExportProtocol.checkAppend(MAX, 1, MAX + 1));
        assertEquals(ExportProtocol.TOO_LARGE, ExportProtocol.checkAppend(0, MAX + 1, MAX + 1));
    }

    @Test
    public void backupsOverTheOld200MiBCapFit() {
        long reported = 343360758L; // the backup in the original report
        assertNull(ExportProtocol.checkAppend(0, reported, reported));
        assertNull(ExportProtocol.checkAppend(0, 200L * 1024L * 1024L + 1, 200L * 1024L * 1024L + 1));
    }

    @Test
    public void parseExpectedBytesAcceptsWholeNonNegativeNumbers() {
        assertEquals(0L, ExportProtocol.parseExpectedBytes(0));
        assertEquals(MAX, ExportProtocol.parseExpectedBytes(MAX));
        assertEquals(MAX + 1, ExportProtocol.parseExpectedBytes(MAX + 1));
        assertEquals(12L, ExportProtocol.parseExpectedBytes(12.0d));
    }

    @Test
    public void parseExpectedBytesRejectsInvalidValues() {
        assertEquals(-1L, ExportProtocol.parseExpectedBytes(null));
        assertEquals(-1L, ExportProtocol.parseExpectedBytes("12"));
        assertEquals(-1L, ExportProtocol.parseExpectedBytes(new Object()));
        assertEquals(-1L, ExportProtocol.parseExpectedBytes(-1));
        assertEquals(-1L, ExportProtocol.parseExpectedBytes(1.5d));
        assertEquals(-1L, ExportProtocol.parseExpectedBytes(Double.NaN));
        assertEquals(-1L, ExportProtocol.parseExpectedBytes(Double.POSITIVE_INFINITY));
        assertEquals(-1L, ExportProtocol.parseExpectedBytes(1e20d));
    }

    @Test
    public void checkAppendAllowsChunksUpToTheDeclaredSize() {
        assertNull(ExportProtocol.checkAppend(0, 4, 4));
        assertNull(ExportProtocol.checkAppend(MAX - 2, 2, MAX));
    }

    @Test
    public void checkAppendRejectsBytesBeyondTheDeclaredSize() {
        assertEquals(ExportProtocol.SIZE_MISMATCH, ExportProtocol.checkAppend(0, 5, 4));
        assertEquals(ExportProtocol.SIZE_MISMATCH, ExportProtocol.checkAppend(4, 1, 4));
    }

    @Test
    public void checkAppendKeepsTheCumulativeCapIndependentOfTheClient() {
        // Even a client that declared a larger size cannot pass the native cap.
        assertEquals(ExportProtocol.TOO_LARGE, ExportProtocol.checkAppend(MAX - 1, 2, Long.MAX_VALUE));
        assertEquals(ExportProtocol.TOO_LARGE, ExportProtocol.checkAppend(MAX, 1, MAX + 10));
    }

    @Test
    public void onlyRejectedInsertsMayRetryAnotherDownloadTarget() {
        // Insert rejected for this path/MIME type: another combination may work.
        assertTrue(ExportProtocol.canRetryDownloadTarget(new IllegalArgumentException("Primary directory not allowed")));
        assertTrue(ExportProtocol.canRetryDownloadTarget(new Exception("MediaStore insert failed")));
        // Write, close or publish failures on an existing target would copy the whole file again.
        assertFalse(ExportProtocol.canRetryDownloadTarget(
                new ExportProtocol.TargetWriteException(new IOException("write failed: EIO (I/O error)"))));
        assertFalse(ExportProtocol.canRetryDownloadTarget(
                new ExportProtocol.TargetWriteException(new Exception("openOutputStream failed"))));
        assertFalse(ExportProtocol.canRetryDownloadTarget(
                new ExportProtocol.SourceReadException(new IOException("read failed"))));
        assertFalse(ExportProtocol.canRetryDownloadTarget(
                new IOException("write failed: ENOSPC (No space left on device)")));
        // Another path or MIME type is on the same volume.
        assertFalse(ExportProtocol.canRetryDownloadTarget(new ExportProtocol.TargetSpaceException(10, 20)));
    }

    @Test
    public void cancelledCopiesAreNeverRetried() {
        assertFalse(ExportProtocol.canRetryDownloadTarget(new ExportProtocol.CancelledException()));
    }

    @Test
    public void chunksMustContinueExactlyWhereTheLastEnded() {
        assertTrue(ExportProtocol.isNextChunk(0, 0));
        assertTrue(ExportProtocol.isNextChunk(245760, 245760));
        assertFalse("a repeated chunk", ExportProtocol.isNextChunk(0, 245760));
        assertFalse("a skipped chunk", ExportProtocol.isNextChunk(491520, 245760));
        assertFalse("a missing offset", ExportProtocol.isNextChunk(-1, 0));
    }

    @Test
    public void theTemporaryFileNeedsItsSizePlusAMargin() {
        long margin = ExportProtocol.TEMP_SPACE_MARGIN_BYTES;
        assertTrue(ExportProtocol.hasRoomForTemp(100 + margin, 100));
        assertFalse(ExportProtocol.hasRoomForTemp(100 + margin - 1, 100));
        assertFalse(ExportProtocol.hasRoomForTemp(0, 0));
    }

    @Test
    public void theTargetNeedsExactlyItsSize() {
        assertTrue(ExportProtocol.hasRoomForTarget(100, 100));
        assertTrue(ExportProtocol.hasRoomForTarget(101, 100));
        assertFalse(ExportProtocol.hasRoomForTarget(99, 100));
    }

    @Test
    public void aTargetShownTooSmallCountsAsNoSpace() {
        ExportProtocol.TargetSpaceException e = new ExportProtocol.TargetSpaceException(99, 100);
        assertTrue(ExportProtocol.isNoSpace(e));
        assertTrue(ExportProtocol.isNoSpace(new IOException("wrapper", e)));
        assertEquals(99, e.availableBytes);
        assertEquals(100, e.requiredBytes);
    }

    @Test
    public void wrappedTargetFailuresKeepNoSpaceEvidence() {
        assertTrue(ExportProtocol.isNoSpace(new ExportProtocol.TargetWriteException(
                new IOException("write failed: ENOSPC (No space left on device)"))));
        assertFalse(ExportProtocol.isNoSpace(new ExportProtocol.TargetWriteException(
                new IOException("write failed: EIO (I/O error)"))));
    }

    @Test
    public void isNoSpaceNeedsEvidence() {
        assertTrue(ExportProtocol.isNoSpace(new IOException("write failed: ENOSPC (No space left on device)")));
        assertTrue(ExportProtocol.isNoSpace(new IOException("wrapper", new IOException("No space left on device"))));
        assertTrue(ExportProtocol.isNoSpace(new IOException("write failed: EDQUOT (Quota exceeded)")));
        assertFalse(ExportProtocol.isNoSpace(new IOException("write failed: EIO (I/O error)")));
        assertFalse(ExportProtocol.isNoSpace(new IOException((String) null)));
        assertFalse(ExportProtocol.isNoSpace(null));
    }
}

package com.hajimides.opentavern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import com.hajimides.opentavern.ExportSession.CancelDecision;
import com.hajimides.opentavern.ExportSession.Outcome;
import com.hajimides.opentavern.ExportSession.Phase;

import java.io.File;
import java.util.Map;

import org.junit.Test;

public class ExportSessionTest {
    private static ExportSession stream() {
        return new ExportSession("stream", "backup.json", "application/json", new File("unused"), null, -1, 0);
    }

    @Test
    public void streamCannotSaveUntilItsExactNonEmptySizeIsSealedOnce() {
        ExportSession s = stream();
        assertTrue(s.streaming);
        assertEquals(-1, s.expected);
        assertFalse(s.seal(0, 0));
        assertFalse(s.moveTo(Phase.SAVING));
        assertFalse(s.moveTo(Phase.COPYING));
        assertFalse(s.beginCommit());
        long size = 700L * 1024L * 1024L;
        s.recordWrite(size, 1);
        assertFalse(s.seal(size - 1, size));
        assertFalse(s.seal(size, size - 1));
        assertTrue(s.canSeal(size, size));
        assertTrue(s.seal(size, size));
        assertEquals(size, s.expected);
        assertFalse(s.seal(size, size));
        assertNull(s.transferStream());
        assertTrue(s.moveTo(Phase.SAVING));
        assertFalse(s.isIdleTransfer(Long.MAX_VALUE));
        assertTrue(s.beginCommit());
    }

    @Test
    public void cancelledOrTerminalStreamsCannotSealAndLegacySessionsCannotUseStreamFinish() {
        ExportSession cancelled = stream();
        cancelled.recordWrite(12, 1);
        cancelled.requestCancel();
        assertFalse(cancelled.seal(12, 12));
        ExportSession failed = stream();
        failed.recordWrite(12, 1);
        failed.finish(Phase.FAILED, Outcome.of(ExportProtocol.WRITE_FAILED));
        assertFalse(failed.seal(12, 12));
        ExportSession legacy = session(0);
        legacy.recordWrite(12, 1);
        assertFalse(legacy.seal(12, 12));
    }

    @Test
    public void spaceIsRecheckedByWrittenBytesOrElapsedTime() {
        ExportSession s = stream();
        assertTrue(s.needsSpaceCheck(10));
        s.recordSpaceCheck(10);
        assertFalse(s.needsSpaceCheck(11));
        s.recordWrite(ExportProtocol.SPACE_CHECK_BYTES - 1, 1);
        assertFalse(s.needsSpaceCheck(11));
        s.recordWrite(1, 1);
        assertTrue(s.needsSpaceCheck(11));
        s.recordSpaceCheck(11);
        assertFalse(s.needsSpaceCheck(11 + ExportProtocol.SPACE_CHECK_MILLIS - 1));
        assertTrue(s.needsSpaceCheck(11 + ExportProtocol.SPACE_CHECK_MILLIS));
    }
    private static ExportSession session(long now) {
        return new ExportSession("exp_1", "backup.json", "application/json", new File("unused"), null, 12, now);
    }

    @Test
    public void cancelWhileTransferringOrWaitingIsHandledImmediately() {
        ExportSession transferring = session(0);
        assertEquals(CancelDecision.NOW, transferring.requestCancel());
        assertNull("no more chunks once cancelled", transferring.transferStream());

        ExportSession waiting = session(0);
        assertTrue(waiting.moveTo(Phase.SAVING));
        assertTrue(waiting.moveTo(Phase.AWAITING_PICKER));
        assertEquals(CancelDecision.NOW, waiting.requestCancel());
    }

    @Test
    public void cancelDuringACopyIsLeftToTheCopyingTask() {
        ExportSession saving = session(0);
        assertTrue(saving.moveTo(Phase.SAVING));
        assertEquals(CancelDecision.DEFERRED, saving.requestCancel());
        assertTrue(saving.isCancelRequested());

        ExportSession copying = session(0);
        assertTrue(copying.moveTo(Phase.SAVING));
        assertTrue(copying.moveTo(Phase.AWAITING_PICKER));
        assertTrue(copying.moveTo(Phase.COPYING));
        assertEquals(CancelDecision.DEFERRED, copying.requestCancel());
    }

    @Test
    public void cancelBeforeTheCommitPointWins() {
        ExportSession s = session(0);
        s.moveTo(Phase.SAVING);
        s.requestCancel();
        assertFalse("a pending cancel blocks the commit", s.beginCommit());
        assertTrue(s.finish(Phase.CANCELLED, Outcome.of(ExportProtocol.CANCELLED)));
        assertEquals(Phase.CANCELLED, s.phase());
    }

    @Test
    public void cancelAfterTheCommitPointCannotUndoTheSave() {
        ExportSession s = session(0);
        s.moveTo(Phase.SAVING);
        assertTrue(s.beginCommit());
        assertEquals(CancelDecision.TOO_LATE, s.requestCancel());
        assertFalse(s.isCancelRequested());
        assertTrue(s.finish(Phase.COMPLETED, Outcome.of(null, "where", "downloads")));
        assertEquals(CancelDecision.ALREADY_FINISHED, s.requestCancel());
        assertTrue(s.outcome().isSuccess());
    }

    @Test
    public void aSessionEndsInExactlyOneTerminalState() {
        ExportSession s = session(0);
        Outcome failed = Outcome.of(ExportProtocol.WRITE_FAILED);
        assertTrue(s.finish(Phase.FAILED, failed));
        assertFalse(s.finish(Phase.COMPLETED, Outcome.of(null)));
        assertFalse(s.finish(Phase.CANCELLED, Outcome.of(ExportProtocol.CANCELLED)));
        assertEquals(Phase.FAILED, s.phase());
        assertSame(failed, s.outcome());
        assertFalse("non-terminal phases cannot be finished into", session(0).finish(Phase.COPYING, failed));
    }

    @Test
    public void aLatePickerResultCannotRestartACancelledOrFinishedSave() {
        ExportSession cancelled = session(0);
        cancelled.moveTo(Phase.SAVING);
        cancelled.moveTo(Phase.AWAITING_PICKER);
        cancelled.requestCancel();
        assertFalse(cancelled.moveTo(Phase.COPYING));

        ExportSession finished = session(0);
        finished.finish(Phase.CANCELLED, Outcome.of(ExportProtocol.CANCELLED));
        assertFalse(finished.moveTo(Phase.COPYING));
        assertFalse(finished.beginCommit());
    }

    @Test
    public void committingIsReachedOnlyThroughBeginCommit() {
        ExportSession s = session(0);
        assertFalse(s.moveTo(Phase.COMMITTING));
        assertFalse(s.moveTo(Phase.COMPLETED));
        s.moveTo(Phase.SAVING);
        assertTrue(s.beginCommit());
        assertFalse("no second commit", s.beginCommit());
        assertFalse("no going back once committing", s.moveTo(Phase.AWAITING_CHOICE));
        assertTrue("a failed publish still ends the session", s.finish(Phase.FAILED, Outcome.of(ExportProtocol.SAVE_FAILED)));
    }

    @Test
    public void onlyAnIdleTransferExpires() {
        ExportSession s = session(1_000);
        s.recordWrite(4, 2_000);
        assertEquals(4, s.written());
        assertFalse(s.isIdleTransfer(2_000 + ExportProtocol.IDLE_TRANSFER_MILLIS - 1));
        assertTrue(s.isIdleTransfer(2_000 + ExportProtocol.IDLE_TRANSFER_MILLIS));
        s.moveTo(Phase.SAVING);
        assertFalse("a save that waits for the user never expires", s.isIdleTransfer(Long.MAX_VALUE));
    }

    @Test
    public void outcomesLeaveOutNullFieldsAndStayImmutable() {
        Outcome outcome = Outcome.of(null, "where", "saf", "fallbackReason", null);
        assertTrue(outcome.isSuccess());
        assertEquals(1, outcome.fields.size());
        Outcome withResidue = Outcome.of(ExportProtocol.SAVE_FAILED).with("residue", Map.of("target", "saf"));
        assertFalse(withResidue.isSuccess());
        assertEquals(ExportProtocol.SAVE_FAILED, withResidue.code);
        assertTrue(withResidue.fields.containsKey("residue"));
        assertFalse(Outcome.of(ExportProtocol.SAVE_FAILED).fields.containsKey("residue"));
    }
}

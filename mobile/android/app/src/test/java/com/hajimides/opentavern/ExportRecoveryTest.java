package com.hajimides.opentavern;

import static org.junit.Assert.assertEquals;

import com.hajimides.opentavern.ExportRecovery.TargetState;

import java.util.Arrays;

import org.junit.Test;

public class ExportRecoveryTest {
    private static final long EXPECTED = 38_806_464L;

    @Test
    public void aFailedDownloadsQueryNeverLooksLikeAMissingOrIncompleteEntry() {
        // A null cursor is a provider failure; the entry may be a published backup.
        assertEquals(TargetState.UNKNOWN, ExportRecovery.downloadState(false, false, false, 0, EXPECTED));
    }

    @Test
    public void downloadsEntriesAreClassifiedFromWhatTheQueryReturned() {
        assertEquals(TargetState.GONE, ExportRecovery.downloadState(true, false, false, 0, EXPECTED));
        assertEquals(TargetState.SAVED, ExportRecovery.downloadState(true, true, false, EXPECTED, EXPECTED));
        assertEquals(TargetState.INCOMPLETE, ExportRecovery.downloadState(true, true, true, EXPECTED, EXPECTED));
        assertEquals(TargetState.INCOMPLETE, ExportRecovery.downloadState(true, true, false, EXPECTED - 1, EXPECTED));
    }

    @Test
    public void aPickedDocumentThatCouldNotBeReadIsNeverTakenAsMissingOrIncomplete() {
        // Providers throw FileNotFoundException for unsupported access modes too, and permissions
        // can be gone after a device restart: only a metadata query with no row says "missing".
        assertEquals(TargetState.UNKNOWN, ExportRecovery.documentProbeState(-1, EXPECTED, false));
        assertEquals(TargetState.GONE, ExportRecovery.documentProbeState(-1, EXPECTED, true));
    }

    @Test
    public void aPickedDocumentThatWasReadIsClassifiedByItsLength() {
        assertEquals(TargetState.SAVED, ExportRecovery.documentProbeState(EXPECTED, EXPECTED, false));
        assertEquals(TargetState.INCOMPLETE, ExportRecovery.documentProbeState(EXPECTED - 1, EXPECTED, false));
        assertEquals(TargetState.INCOMPLETE, ExportRecovery.documentProbeState(0, EXPECTED, false));
    }

    private static final long REGISTERED_AT = 1_790_000_000_500L; // ms, just before the insert
    private static final long REGISTERED_SECOND = REGISTERED_AT / 1000;
    private static final String FOLDER = "Download/OpenTavern";

    private static ExportRecovery.Match unwritten(ExportRecovery.NamedEntry... entries) {
        return ExportRecovery.unwrittenInsert(Arrays.asList(entries), FOLDER, REGISTERED_AT);
    }

    @Test
    public void anOlderSameNamedExportIsNeverDeletedOrTakenAsThisSave() {
        // Published by an earlier export with the same name: different size, and same size.
        ExportRecovery.Match differentSize = unwritten(
                new ExportRecovery.NamedEntry(false, 4994, REGISTERED_SECOND - 86400, "Download/OpenTavern/"));
        assertEquals(TargetState.GONE, differentSize.state);
        assertEquals(-1, differentSize.index);
        ExportRecovery.Match sameSize = unwritten(
                new ExportRecovery.NamedEntry(false, EXPECTED, REGISTERED_SECOND, "Download/OpenTavern/"));
        assertEquals("nothing was written, so this export is never reported as saved", TargetState.GONE, sameSize.state);
    }

    @Test
    public void onlyAnEmptyPendingInsertFromThisExportIsRemoved() {
        ExportRecovery.Match ours = unwritten(
                new ExportRecovery.NamedEntry(false, 4994, REGISTERED_SECOND - 60, "Download/OpenTavern/"),
                new ExportRecovery.NamedEntry(true, 0, REGISTERED_SECOND, "Download/OpenTavern/"));
        assertEquals(TargetState.INCOMPLETE, ours.state);
        assertEquals(1, ours.index);
    }

    @Test
    public void pendingEntriesThatCannotBeThisExportsInsertAreLeftAlone() {
        assertEquals("created before the registration", TargetState.GONE,
                unwritten(new ExportRecovery.NamedEntry(true, 0, REGISTERED_SECOND - 1, FOLDER)).state);
        assertEquals("already holds data", TargetState.GONE,
                unwritten(new ExportRecovery.NamedEntry(true, 10, REGISTERED_SECOND, FOLDER)).state);
        assertEquals("another folder", TargetState.GONE,
                unwritten(new ExportRecovery.NamedEntry(true, 0, REGISTERED_SECOND, "Download/")).state);
        assertEquals(TargetState.GONE, unwritten().state);
    }

    @Test
    public void twoPossibleInsertsAreKeptBecauseOwnershipIsUnclear() {
        ExportRecovery.Match ambiguous = unwritten(
                new ExportRecovery.NamedEntry(true, 0, REGISTERED_SECOND, FOLDER),
                new ExportRecovery.NamedEntry(true, 0, REGISTERED_SECOND + 1, FOLDER + "/"));
        assertEquals(TargetState.UNKNOWN, ambiguous.state);
        assertEquals(-1, ambiguous.index);
    }

    @Test
    public void documentsAreSavedOnlyAtTheExpectedLength() {
        assertEquals(TargetState.SAVED, ExportRecovery.documentState(EXPECTED, EXPECTED));
        assertEquals(TargetState.INCOMPLETE, ExportRecovery.documentState(0, EXPECTED));
    }

    @Test
    public void anAppDirectoryFileThatIsNotProvablyOursIsKept() {
        assertEquals(TargetState.SAVED, ExportRecovery.appDirState(true, EXPECTED, false, EXPECTED));
        assertEquals(TargetState.UNKNOWN, ExportRecovery.appDirState(true, 12, false, EXPECTED));
        assertEquals(TargetState.UNKNOWN, ExportRecovery.appDirState(true, EXPECTED, true, EXPECTED));
        assertEquals(TargetState.INCOMPLETE, ExportRecovery.appDirState(false, 0, true, EXPECTED));
        assertEquals(TargetState.GONE, ExportRecovery.appDirState(false, 0, false, EXPECTED));
    }
}

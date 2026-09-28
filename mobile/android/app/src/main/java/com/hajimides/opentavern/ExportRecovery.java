package com.hajimides.opentavern;

/**
 * Decides what a new process may do with a save target a killed process left behind.
 *
 * Kept free of Android APIs so the rule that matters most is covered by JVM tests:
 * only a target positively seen as incomplete is removed. A check that fails, or a file
 * that is not provably ours, is UNKNOWN and is kept, because it may be a finished backup.
 */
final class ExportRecovery {
    enum TargetState {
        /** Fully saved: report the export as completed. */
        SAVED,
        /** Present but not fully saved: ours to remove. */
        INCOMPLETE,
        /** Not there: never created, or already removed. */
        GONE,
        /** The check itself failed or was inconclusive: keep the target and check again later. */
        UNKNOWN
    }

    private ExportRecovery() {
    }

    /**
     * A MediaStore query: a null cursor is a provider failure (UNKNOWN), an empty one means
     * the entry does not exist (GONE).
     */
    static TargetState downloadState(boolean cursorAvailable, boolean hasRow, boolean pending,
                                     long size, long expected) {
        if (!cursorAvailable) {
            return TargetState.UNKNOWN;
        }
        if (!hasRow) {
            return TargetState.GONE;
        }
        return !pending && size == expected ? TargetState.SAVED : TargetState.INCOMPLETE;
    }

    /** A document the picker created; its length is known once it can be opened. */
    static TargetState documentState(long length, long expected) {
        return length == expected ? TargetState.SAVED : TargetState.INCOMPLETE;
    }

    /**
     * The app directory: the final file appears only through a finished rename, so a final
     * file next to a leftover partial, or of the wrong size, is not provably ours.
     */
    static TargetState appDirState(boolean finalExists, long finalLength, boolean partialExists, long expected) {
        if (finalExists) {
            return !partialExists && finalLength == expected ? TargetState.SAVED : TargetState.UNKNOWN;
        }
        return partialExists ? TargetState.INCOMPLETE : TargetState.GONE;
    }
}

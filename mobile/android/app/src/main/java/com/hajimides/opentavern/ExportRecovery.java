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

    /** One Downloads entry found by name while its export had not recorded a URI yet. */
    static final class NamedEntry {
        final boolean pending;
        final long size;
        final long dateAddedSeconds;
        final String relativePath;

        NamedEntry(boolean pending, long size, long dateAddedSeconds, String relativePath) {
            this.pending = pending;
            this.size = size;
            this.dateAddedSeconds = dateAddedSeconds;
            this.relativePath = relativePath;
        }
    }

    /** Which entry, if any, is the export's own unwritten insert; see {@link #unwrittenInsert}. */
    static final class Match {
        final TargetState state;
        final int index;

        Match(TargetState state, int index) {
            this.state = state;
            this.index = index;
        }
    }

    private ExportRecovery() {
    }

    /**
     * An export records the entry's URI before writing anything into it. So when only the
     * name was recorded, the export's own entry can at most be an empty pending insert in
     * the registered folder, created no earlier than the registration. A same-named entry
     * that is published, has data, sits elsewhere or is older belongs to another export and
     * is not touched. Such an export is never reported as saved: nothing was written.
     */
    static Match unwrittenInsert(java.util.List<NamedEntry> entries, String registeredPath, long registeredAtMillis) {
        String folder = trimSlashes(registeredPath);
        long registeredAtSeconds = registeredAtMillis / 1000;
        int found = -1;
        for (int i = 0; i < entries.size(); i++) {
            NamedEntry entry = entries.get(i);
            boolean ours = entry.pending
                    && entry.size == 0
                    && entry.dateAddedSeconds >= registeredAtSeconds
                    && folder.equals(trimSlashes(entry.relativePath));
            if (!ours) {
                continue;
            }
            if (found >= 0) {
                // Two candidates: cannot tell which one this export created.
                return new Match(TargetState.UNKNOWN, -1);
            }
            found = i;
        }
        return found >= 0 ? new Match(TargetState.INCOMPLETE, found) : new Match(TargetState.GONE, -1);
    }

    private static String trimSlashes(String path) {
        String value = path == null ? "" : path;
        while (value.endsWith("/")) {
            value = value.substring(0, value.length() - 1);
        }
        return value;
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
     * A picked document checked after a restart. {@code length} is negative when no way of
     * reading it worked. That alone proves nothing: a provider may not support a particular
     * access mode, or the permission may be gone. Only a metadata query that answered with
     * no row ({@code confirmedMissing}) says the document is not there; anything else that
     * could not be measured is UNKNOWN, and the document and its record are kept.
     */
    static TargetState documentProbeState(long length, long expected, boolean confirmedMissing) {
        if (length >= 0) {
            return documentState(length, expected);
        }
        return confirmedMissing ? TargetState.GONE : TargetState.UNKNOWN;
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

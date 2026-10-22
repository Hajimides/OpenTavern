package com.hajimides.opentavern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.SharedPreferences;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.json.JSONObject;
import org.junit.Test;

public class ExportJournalTest {
    @Test
    public void unsealedStreamHasNoExpectedSizeAndCannotRegisterATarget() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        assertTrue(journal.markStreamActive("s", "backup.json"));
        JSONObject record = new ExportJournal(prefs.restart()).find("s");
        assertFalse(record.has("expected"));
        assertEquals(-1, ExportJournal.expectedForRecovery(record));
        assertFalse(journal.setTarget("s", target("content://doc/s")));
        assertFalse(journal.sealStream("s", 0));
        assertFalse(journal.sealStream("s", ExportProtocol.MAX_SAFE_BYTES + 1));
    }

    @Test
    public void sealedSizeSurvivesRestartBeforeTargetAndAfterLostTerminal() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        long size = 700L * 1024L * 1024L;
        assertTrue(journal.markStreamActive("s", "backup.json"));
        assertTrue(journal.sealStream("s", size));
        assertFalse(journal.sealStream("s", size));
        JSONObject sealed = new ExportJournal(prefs.restart()).find("s");
        assertEquals(size, ExportJournal.expectedForRecovery(sealed));
        assertFalse(sealed.has("target"));
        assertTrue(journal.setTarget("s", target("content://doc/s")));
        journal.markTerminal("s", ExportJournal.COMPLETED, new JSONObject().put("success", true));
        JSONObject recovered = new ExportJournal(prefs.restart()).recordsToRecover().get(0);
        assertEquals(size, ExportJournal.expectedForRecovery(recovered));
        assertNotNull(recovered.optJSONObject("target"));
        assertEquals(ExportRecovery.TargetState.SAVED, ExportRecovery.documentProbeState(size, size, false));
    }

    @Test
    public void failedSealCannotAuthorizeATargetEvenIfLaterCommitsWork() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        journal.markStreamActive("s", "backup.json");
        prefs.failCommits = true;
        assertFalse(journal.sealStream("s", 12));
        assertEquals(-1, ExportJournal.expectedForRecovery(journal.find("s")));
        assertEquals(-1, ExportJournal.expectedForRecovery(new ExportJournal(prefs.restart()).find("s")));
        prefs.failCommits = false;
        assertFalse(journal.setTarget("s", target("content://doc/s")));
    }

    @Test
    public void legacyRecoveryWorksAndMalformedStreamSizesStayUnknown() throws Exception {
        assertEquals(12, ExportJournal.expectedForRecovery(new JSONObject().put("expected", 12)));
        assertEquals(-1, ExportJournal.expectedForRecovery(new JSONObject().put("expected", -1)));
        assertEquals(-1, ExportJournal.expectedForRecovery(new JSONObject().put("expected", "12")));
        JSONObject stream = new JSONObject().put("streamVersion", 1).put("expected", 12);
        assertEquals(-1, ExportJournal.expectedForRecovery(stream));
        stream.put("sealed", true);
        assertEquals(12, ExportJournal.expectedForRecovery(stream));
        stream.put("streamVersion", 2);
        assertEquals(-1, ExportJournal.expectedForRecovery(stream));
        stream.put("streamVersion", 1.5);
        assertEquals(-1, ExportJournal.expectedForRecovery(stream));
        stream.put("streamVersion", "1");
        assertEquals(-1, ExportJournal.expectedForRecovery(stream));
    }
    /**
     * SharedPreferences whose disk is a separate map: commit() writes it (or fails),
     * apply() only reaches memory until flush(). A "restart" reads the disk alone.
     */
    private static final class FakePrefs implements SharedPreferences {
        final Map<String, String> disk;
        final Map<String, String> memory = new HashMap<>();
        boolean failCommits;

        FakePrefs(Map<String, String> disk) {
            this.disk = disk;
            memory.putAll(disk);
        }

        FakePrefs restart() {
            return new FakePrefs(disk);
        }

        @Override
        public String getString(String key, String defValue) {
            return memory.containsKey(key) ? memory.get(key) : defValue;
        }

        @Override
        public Editor edit() {
            Map<String, String> changes = new HashMap<>();
            return new Editor() {
                @Override
                public Editor putString(String key, String value) {
                    changes.put(key, value);
                    return this;
                }

                @Override
                public boolean commit() {
                    if (failCommits) {
                        return false;
                    }
                    memory.putAll(changes);
                    disk.putAll(changes);
                    return true;
                }

                @Override
                public void apply() {
                    // Reaches memory now and disk "later" — here: never, like a process killed first.
                    memory.putAll(changes);
                }

                @Override public Editor putStringSet(String key, Set<String> values) { throw new UnsupportedOperationException(); }
                @Override public Editor putInt(String key, int value) { throw new UnsupportedOperationException(); }
                @Override public Editor putLong(String key, long value) { throw new UnsupportedOperationException(); }
                @Override public Editor putFloat(String key, float value) { throw new UnsupportedOperationException(); }
                @Override public Editor putBoolean(String key, boolean value) { throw new UnsupportedOperationException(); }
                @Override public Editor remove(String key) { throw new UnsupportedOperationException(); }
                @Override public Editor clear() { throw new UnsupportedOperationException(); }
            };
        }

        @Override public Map<String, ?> getAll() { return memory; }
        @Override public Set<String> getStringSet(String key, Set<String> defValues) { return defValues; }
        @Override public int getInt(String key, int defValue) { return defValue; }
        @Override public long getLong(String key, long defValue) { return defValue; }
        @Override public float getFloat(String key, float defValue) { return defValue; }
        @Override public boolean getBoolean(String key, boolean defValue) { return defValue; }
        @Override public boolean contains(String key) { return memory.containsKey(key); }
        @Override public void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener l) { }
        @Override public void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener l) { }
    }

    private static JSONObject target(String location) throws Exception {
        return new JSONObject().put("kind", "saf").put("location", location);
    }

    @Test
    public void onlyRecordsThatStillHaveATargetKeepTheirDocumentGrant() throws Exception {
        ExportJournal journal = new ExportJournal(new FakePrefs(new HashMap<>()));
        journal.markActive("exp_1", 12, "a.json");
        journal.setTarget("exp_1", target("content://doc/1"));
        journal.markActive("exp_2", 12, "b.json");
        journal.setTarget("exp_2", target("content://doc/2"));
        journal.markActive("exp_3", 12, "c.json");
        journal.setTarget("exp_3", target("content://doc/3"));
        journal.markTerminal("exp_1", ExportJournal.COMPLETED, new JSONObject().put("success", true));
        journal.markUnconfirmed("exp_3", new JSONObject().put("success", false));

        List<String> locations = journal.documentTargetLocations();
        assertEquals(2, locations.size());
        assertTrue(locations.contains("content://doc/2"));
        assertTrue(locations.contains("content://doc/3"));
    }

    @Test
    public void aTerminalRecordIsOnDiskOnlyOnceFlushSaysSo() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        journal.markActive("exp_1", 12, "a.json");
        journal.setTarget("exp_1", target("content://doc/1"));
        prefs.failCommits = true;
        journal.markTerminal("exp_1", ExportJournal.COMPLETED, new JSONObject().put("success", true));
        // The write did not happen: a new process still recovers from the active record and its target.
        assertFalse(journal.flush());
        List<JSONObject> stale = new ExportJournal(prefs.restart()).recordsToRecover();
        assertEquals(1, stale.size());
        assertNotNull(stale.get(0).optJSONObject("target"));

        prefs.failCommits = false;
        assertTrue(journal.flush());
        assertEquals(0, new ExportJournal(prefs.restart()).recordsToRecover().size());
    }

    @Test
    public void anActiveRecordAndItsTargetAreOnDiskBeforeTheCallReturns() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        assertTrue(journal.markActive("exp_1", 12, "backup.json"));
        assertTrue(journal.setTarget("exp_1", target("content://doc/1")));

        List<JSONObject> recovered = new ExportJournal(prefs.restart()).recordsToRecover();
        assertEquals(1, recovered.size());
        assertEquals("exp_1", recovered.get(0).getString("id"));
        assertEquals("content://doc/1", recovered.get(0).getJSONObject("target").getString("location"));
    }

    @Test
    public void aRecordThatDidNotReachDiskIsReportedSoNoTargetIsWritten() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        assertTrue(journal.markActive("exp_1", 12, "backup.json"));
        prefs.failCommits = true;
        assertFalse(journal.setTarget("exp_1", target("content://doc/1")));
        assertFalse(journal.markActive("exp_2", 12, "other.json"));
    }

    @Test
    public void aLostTerminalRecordLeavesTheTargetForRecoveryToCheckAgain() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        journal.markActive("exp_1", 12, "backup.json");
        journal.setTarget("exp_1", target("content://doc/1"));
        journal.markTerminal("exp_1", ExportJournal.COMPLETED, new JSONObject().put("success", true));
        assertEquals(ExportJournal.COMPLETED, journal.find("exp_1").getString("state"));

        // Killed before the asynchronous write reached disk.
        List<JSONObject> recovered = new ExportJournal(prefs.restart()).recordsToRecover();
        assertEquals(1, recovered.size());
        assertNotNull(recovered.get(0).optJSONObject("target"));
    }

    @Test
    public void anUnconfirmedRecordKeepsItsTargetAndIsCheckedAgain() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        journal.markActive("exp_1", 12, "backup.json");
        journal.setTarget("exp_1", target("content://doc/1"));
        journal.markUnconfirmed("exp_1", new JSONObject().put("success", false).put("code", "EXPORT_SAVE_UNCONFIRMED"));
        long firstCheck = journal.find("exp_1").getLong("at");
        journal.markUnconfirmed("exp_1", new JSONObject().put("success", false));
        assertEquals("expiry counts from the first failed check", firstCheck, journal.find("exp_1").getLong("at"));

        ExportJournal restarted = new ExportJournal(prefs.restart());
        List<JSONObject> recovered = restarted.recordsToRecover();
        assertEquals(1, recovered.size());
        assertEquals(ExportJournal.UNCONFIRMED, recovered.get(0).getString("state"));
        assertEquals("content://doc/1", recovered.get(0).getJSONObject("target").getString("location"));
    }

    @Test
    public void finishedRecordsAreCappedAndActiveOnesAreNeverDropped() throws Exception {
        FakePrefs prefs = new FakePrefs(new HashMap<>());
        ExportJournal journal = new ExportJournal(prefs);
        journal.markActive("exp_live", 12, "live.json");
        for (int i = 0; i < ExportProtocol.MAX_RECORDS + 5; i++) {
            journal.markActive("exp_" + i, 12, "b.json");
            journal.markTerminal("exp_" + i, ExportJournal.FAILED, new JSONObject().put("success", false));
        }
        journal.markActive("exp_next", 12, "next.json");
        assertNotNull(journal.find("exp_live"));
        int kept = 0;
        for (int i = 0; i < ExportProtocol.MAX_RECORDS + 5; i++) {
            if (journal.find("exp_" + i) != null) {
                kept++;
            }
        }
        assertEquals(ExportProtocol.MAX_RECORDS, kept);
        assertNull(journal.find("exp_missing"));
    }
}

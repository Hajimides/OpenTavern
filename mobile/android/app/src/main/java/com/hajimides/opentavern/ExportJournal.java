package com.hajimides.opentavern;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;

/**
 * Small persistent record of native exports.
 *
 * Active entries name the save target an export is writing, so a later process can
 * finish or remove it after the app was killed. They are written with commit() and the
 * caller checks the result before writing any external file: an entry that only reached
 * memory cannot guide recovery. Terminal entries keep each export's result queryable by
 * id after the page reloads or the Activity is recreated; they expire after
 * {@link ExportProtocol#RECORD_RETENTION_MILLIS}. An unconfirmed entry keeps its target
 * because recovery could not tell whether the file was saved; it is checked again on the
 * next start until it expires.
 */
final class ExportJournal {
    private static final String TAG = "OTExportJournal";
    private static final String PREFS = "ot_export_journal";
    private static final String KEY = "records";

    static final String ACTIVE = "active";
    static final String COMPLETED = "completed";
    static final String FAILED = "failed";
    static final String CANCELLED = "cancelled";
    static final String UNCONFIRMED = "unconfirmed";

    private final SharedPreferences prefs;
    private final JSONObject records;

    ExportJournal(Context context) {
        this(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE));
    }

    ExportJournal(SharedPreferences prefs) {
        this.prefs = prefs;
        JSONObject loaded;
        try {
            loaded = new JSONObject(prefs.getString(KEY, "{}"));
        } catch (JSONException e) {
            Log.w(TAG, "Discarding unreadable export journal");
            loaded = new JSONObject();
        }
        records = loaded;
    }

    /** Returns false when the record did not reach disk; the export must not start then. */
    synchronized boolean markActive(String id, long expected, String filename) {
        return markActive(id, expected, filename, false);
    }

    synchronized boolean markStreamActive(String id, String filename) {
        return markActive(id, -1, filename, true);
    }

    private boolean markActive(String id, long expected, String filename, boolean streaming) {
        JSONObject record = new JSONObject();
        put(record, "state", ACTIVE);
        put(record, "at", System.currentTimeMillis());
        if (streaming) {
            put(record, "streamVersion", ExportProtocol.STREAM_EXPORT_VERSION);
            put(record, "sealed", false);
        } else {
            put(record, "expected", expected);
        }
        put(record, "filename", filename);
        put(records, id, record);
        return saveNow();
    }

    synchronized boolean sealStream(String id, long finalBytes) {
        JSONObject record = records.optJSONObject(id);
        if (record == null || !ACTIVE.equals(record.optString("state"))
                || ExportProtocol.parseExpectedBytes(record.opt("streamVersion")) != ExportProtocol.STREAM_EXPORT_VERSION
                || record.optBoolean("sealed") || record.has("target")
                || finalBytes <= 0 || finalBytes > ExportProtocol.MAX_SAFE_BYTES) return false;
        put(record, "expected", finalBytes);
        put(record, "sealed", true);
        if (saveNow()) return true;
        // A failed commit must not leave an in-memory permission to write a target.
        record.remove("expected");
        put(record, "sealed", false);
        return false;
    }

    static long expectedForRecovery(JSONObject record) {
        if (record.has("streamVersion") && (ExportProtocol.parseExpectedBytes(record.opt("streamVersion")) != ExportProtocol.STREAM_EXPORT_VERSION
                || !Boolean.TRUE.equals(record.opt("sealed")))) return -1;
        long expected = ExportProtocol.parseExpectedBytes(record.opt("expected"));
        return record.has("streamVersion") && expected == 0 ? -1 : expected;
    }

    /**
     * Names the target an active export is about to write, so a new process can finish or
     * remove it. Returns false when that did not reach disk; the target must not be written.
     */
    synchronized boolean setTarget(String id, JSONObject target) {
        JSONObject record = records.optJSONObject(id);
        if (record == null || !ACTIVE.equals(record.optString("state")) || expectedForRecovery(record) < 0) {
            return false;
        }
        put(record, "target", target);
        return saveNow();
    }

    synchronized void clearTarget(String id) {
        JSONObject record = records.optJSONObject(id);
        if (record != null && record.remove("target") != null) {
            save();
        }
    }

    /** Recovery could not tell whether the target was saved: keep it for the next start. */
    synchronized void markUnconfirmed(String id, JSONObject result) {
        JSONObject record = records.optJSONObject(id);
        if (record == null) {
            return;
        }
        if (!UNCONFIRMED.equals(record.optString("state"))) {
            // Expiry counts from the first failed check, not from each retry.
            put(record, "at", System.currentTimeMillis());
        }
        put(record, "state", UNCONFIRMED);
        put(record, "result", result);
        saveNow();
    }

    /**
     * Terminal results are written asynchronously: if one is lost, recovery checks the
     * target again and reaches the same result.
     */
    synchronized void markTerminal(String id, String state, JSONObject result) {
        JSONObject record = records.optJSONObject(id);
        if (record == null) {
            record = new JSONObject();
            put(records, id, record);
        }
        record.remove("target");
        put(record, "state", state);
        put(record, "at", System.currentTimeMillis());
        put(record, "result", result);
        save();
    }

    /** Writes every record now; true only when they reached disk (unlike the asynchronous saves). */
    synchronized boolean flush() {
        return saveNow();
    }

    /** Locations of the picked documents that still-recorded targets point at. */
    synchronized List<String> documentTargetLocations() {
        List<String> locations = new ArrayList<>();
        purge(System.currentTimeMillis());
        Iterator<String> keys = records.keys();
        while (keys.hasNext()) {
            JSONObject record = records.optJSONObject(keys.next());
            JSONObject target = record == null ? null : record.optJSONObject("target");
            if (target != null && "saf".equals(target.optString("kind"))) {
                locations.add(target.optString("location"));
            }
        }
        return locations;
    }

    /** A copy of the record for {@code id}, or null. */
    synchronized JSONObject find(String id) {
        JSONObject record = records.optJSONObject(id);
        if (record == null) {
            return null;
        }
        try {
            return new JSONObject(record.toString());
        } catch (JSONException e) {
            return null;
        }
    }

    /** Copies of every record a new process must settle (active or unconfirmed), each with its id under "id". */
    synchronized List<JSONObject> recordsToRecover() {
        List<JSONObject> active = new ArrayList<>();
        Iterator<String> keys = records.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            JSONObject record = find(id);
            String state = record == null ? "" : record.optString("state");
            if (ACTIVE.equals(state) || UNCONFIRMED.equals(state)) {
                put(record, "id", id);
                active.add(record);
            }
        }
        return active;
    }

    private void save() {
        purge(System.currentTimeMillis());
        prefs.edit().putString(KEY, records.toString()).apply();
    }

    private boolean saveNow() {
        purge(System.currentTimeMillis());
        boolean saved = prefs.edit().putString(KEY, records.toString()).commit();
        if (!saved) {
            Log.e(TAG, "Export journal write failed");
        }
        return saved;
    }

    private void purge(long now) {
        List<String> expired = new ArrayList<>();
        List<String> terminal = new ArrayList<>();
        Iterator<String> keys = records.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            JSONObject record = records.optJSONObject(id);
            if (record == null) {
                expired.add(id);
            } else if (!ACTIVE.equals(record.optString("state"))) {
                if (now - record.optLong("at") > ExportProtocol.RECORD_RETENTION_MILLIS) {
                    expired.add(id);
                } else {
                    terminal.add(id);
                }
            }
        }
        for (String id : expired) {
            records.remove(id);
        }
        // Oldest finished records go first once there are too many.
        Collections.sort(terminal, (a, b) -> Long.compare(
                records.optJSONObject(a).optLong("at"), records.optJSONObject(b).optLong("at")));
        for (int i = 0; i < terminal.size() - ExportProtocol.MAX_RECORDS; i++) {
            records.remove(terminal.get(i));
        }
    }

    private static void put(JSONObject target, String key, Object value) {
        try {
            target.put(key, value);
        } catch (JSONException e) {
            // Keys are literals and values are strings, numbers or JSON objects.
            Log.e(TAG, "Failed to update export journal", e);
        }
    }
}

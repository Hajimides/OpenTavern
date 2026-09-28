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
 * finish or remove it after the app was killed. Terminal entries keep each export's
 * result queryable by id after the page reloads or the Activity is recreated; they
 * expire after {@link ExportProtocol#RECORD_RETENTION_MILLIS}.
 */
final class ExportJournal {
    private static final String TAG = "OTExportJournal";
    private static final String PREFS = "ot_export_journal";
    private static final String KEY = "records";

    static final String ACTIVE = "active";
    static final String COMPLETED = "completed";
    static final String FAILED = "failed";
    static final String CANCELLED = "cancelled";

    private final SharedPreferences prefs;
    private final JSONObject records;

    ExportJournal(Context context) {
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONObject loaded;
        try {
            loaded = new JSONObject(prefs.getString(KEY, "{}"));
        } catch (JSONException e) {
            Log.w(TAG, "Discarding unreadable export journal");
            loaded = new JSONObject();
        }
        records = loaded;
    }

    synchronized void markActive(String id, long expected, String filename) {
        JSONObject record = new JSONObject();
        put(record, "state", ACTIVE);
        put(record, "at", System.currentTimeMillis());
        put(record, "expected", expected);
        put(record, "filename", filename);
        put(records, id, record);
        save();
    }

    /** Names the target an active export is writing, so a new process can clean it up. */
    synchronized void setTarget(String id, JSONObject target) {
        JSONObject record = records.optJSONObject(id);
        if (record == null || !ACTIVE.equals(record.optString("state"))) {
            return;
        }
        put(record, "target", target);
        save();
    }

    synchronized void clearTarget(String id) {
        JSONObject record = records.optJSONObject(id);
        if (record != null && record.remove("target") != null) {
            save();
        }
    }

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

    /** Copies of every record still active, each with its id under "id". */
    synchronized List<JSONObject> activeRecords() {
        List<JSONObject> active = new ArrayList<>();
        Iterator<String> keys = records.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            JSONObject record = find(id);
            if (record != null && ACTIVE.equals(record.optString("state"))) {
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

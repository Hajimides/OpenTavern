const fail = (code, message) => Object.assign(new Error(message), { code });
const reserved = new Set(['__proto__', 'prototype', 'constructor']);

function fingerprint(value) {
    const text = JSON.stringify(value === undefined ? null : value);
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ text.charCodeAt(i); }
    return text.length + ':' + (a >>> 0).toString(16) + ':' + (b >>> 0).toString(16);
}

// Saves the small, fully loaded sections of the persisted state (settings,
// character library, world books, orders, ids) as record operations. Plain
// sections are replaced as a whole when they change; map sections compare
// each entry so editing one card or book never rewrites the others. Message
// histories are not part of it: conversations use their own planners.
// The sync only learns a new baseline after the application confirms a save.
// nested sections ({ section, exclude }) hold entries whose fields are compared
// one by one; excluded fields (a conversation's messages, summaries, MVU…)
// are never written here. A new entry is written whole, so a newly created
// conversation includes its first messages.
export function createRecordStateSync({ plain = [], maps = [], nested = [] } = {}) {
    const nestedKeys = Array.isArray(nested) ? nested.map(item => item && item.section) : null;
    if (!Array.isArray(plain) || !Array.isArray(maps) || !nestedKeys || [...plain, ...maps, ...nestedKeys].some(key => typeof key !== 'string' || !key || reserved.has(key)) ||
        new Set([...plain, ...maps, ...nestedKeys]).size !== plain.length + maps.length + nestedKeys.length ||
        nested.some(item => !Array.isArray(item.exclude) || item.exclude.some(key => typeof key !== 'string'))) throw new TypeError('Distinct section names required');
    const excluded = new Map(nested.map(item => [item.section, new Set(item.exclude)]));
    let baseline = null;
    function measureEntry(section, value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return { whole: fingerprint(value), fields: null };
        const fields = new Map(), skip = excluded.get(section);
        for (const field of Object.keys(value)) {
            if (reserved.has(field)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Reserved field in ' + section);
            if (!skip.has(field)) fields.set(field, fingerprint(value[field]));
        }
        return { whole: null, fields };
    }
    function measure(data) {
        const next = { plain: new Map(), maps: new Map(), nested: new Map() };
        for (const section of nestedKeys) {
            const value = data[section];
            if (value === undefined) continue;
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Nested section ' + section + ' must be an object');
            const entries = new Map();
            for (const id of Object.keys(value)) {
                if (reserved.has(id)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Reserved entry key in ' + section);
                entries.set(id, measureEntry(section, value[id]));
            }
            next.nested.set(section, entries);
        }
        for (const key of plain) if (Object.prototype.hasOwnProperty.call(data, key)) next.plain.set(key, fingerprint(data[key]));
        for (const key of maps) {
            const value = data[key];
            if (value === undefined) continue;
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Map section ' + key + ' must be an object');
            const entries = new Map();
            for (const id of Object.keys(value)) {
                if (reserved.has(id)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Reserved entry key in ' + key);
                entries.set(id, fingerprint(value[id]));
            }
            next.maps.set(key, entries);
        }
        return next;
    }
    return Object.freeze({
        // The values the record store currently holds for these sections.
        prime(stored) { baseline = measure(stored || {}); },
        plan(data) {
            if (!baseline) throw new TypeError('Prime the sync with the stored sections first');
            const next = measure(data), operations = [];
            for (const key of plain) {
                const before = baseline.plain.get(key), after = next.plain.get(key);
                if (after === undefined) { if (before !== undefined) operations.push({ op: 'remove', path: [key] }); }
                else if (after !== before) operations.push({ op: 'set', path: [key], value: data[key] });
            }
            for (const key of maps) {
                const before = baseline.maps.get(key), after = next.maps.get(key);
                if (!after) { if (before) operations.push({ op: 'remove', path: [key] }); continue; }
                if (!before) { operations.push({ op: 'set', path: [key], value: data[key] }); continue; }
                for (const id of before.keys()) if (!after.has(id)) operations.push({ op: 'remove', path: [key, id] });
                for (const [id, print] of after) if (before.get(id) !== print) operations.push({ op: 'set', path: [key, id], value: data[key][id] });
            }
            for (const section of nestedKeys) {
                // Never replace or drop the whole section: memory may hold only
                // entry shells without their excluded fields.
                const before = baseline.nested.get(section) || new Map(), after = next.nested.get(section) || new Map();
                for (const id of before.keys()) if (!after.has(id)) operations.push({ op: 'remove', path: [section, id] });
                for (const [id, entry] of after) {
                    const old = before.get(id), value = data[section][id];
                    if (!old || entry.fields === null || old.fields === null) {
                        if (!old || entry.whole !== old.whole || (entry.fields === null) !== (old.fields === null)) operations.push({ op: 'set', path: [section, id], value });
                        continue;
                    }
                    for (const field of old.fields.keys()) if (!entry.fields.has(field)) operations.push({ op: 'remove', path: [section, id, field] });
                    for (const [field, print] of entry.fields) if (old.fields.get(field) !== print) operations.push({ op: 'set', path: [section, id, field], value: value[field] });
                }
            }
            return Object.freeze({ operations, commit() { baseline = next; } });
        },
        // A planner committed this entry directly: adopt its stored fields.
        refresh(section, id, stored) {
            if (!baseline || !excluded.has(section) || typeof id !== 'string' || reserved.has(id)) throw new TypeError('Known nested entry required');
            const entries = baseline.nested.get(section) || new Map();
            if (stored === undefined) entries.delete(id); else entries.set(id, measureEntry(section, stored));
            baseline.nested.set(section, entries);
        }
    });
}

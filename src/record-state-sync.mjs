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
export function createRecordStateSync({ plain = [], maps = [] } = {}) {
    if (!Array.isArray(plain) || !Array.isArray(maps) || [...plain, ...maps].some(key => typeof key !== 'string' || !key || reserved.has(key)) ||
        new Set([...plain, ...maps]).size !== plain.length + maps.length) throw new TypeError('Distinct section names required');
    let baseline = null;
    function measure(data) {
        const next = { plain: new Map(), maps: new Map() };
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
            return Object.freeze({ operations, commit() { baseline = next; } });
        }
    });
}

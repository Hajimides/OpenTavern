// Private, bounded projection cache for one pinned conversation view. Handles
// never cross snapshots; callers receive copies of materialized JSON so changing
// a display projection cannot change a later read or its authorization policy.
export function createRecordDisplayReadCache(snapshot, { maxEntries = 4096, maxBytes = 4 * 1024 * 1024, maxValueBytes = 64 * 1024 } = {}) {
    if ([maxEntries, maxBytes, maxValueBytes].some(value => !Number.isSafeInteger(value) || value < 1)) throw new RangeError('Invalid display cache budget');
    const ids = new WeakMap(), cache = new Map();
    let nextId = 0, retained = 0;
    function key(handle, method, args) {
        if (!handle || typeof handle !== 'object') return null;
        if (!ids.has(handle)) ids.set(handle, ++nextId);
        return JSON.stringify([ids.get(handle), method, args]);
    }
    function put(key, value, bytes) {
        if (key === null || bytes > maxValueBytes || bytes > maxBytes) return;
        const old = cache.get(key); if (old) retained -= old.bytes;
        cache.delete(key);
        while (cache.size && (cache.size >= maxEntries || retained + bytes > maxBytes)) {
            const first = cache.keys().next().value; retained -= cache.get(first).bytes; cache.delete(first);
        }
        cache.set(key, { value, bytes }); retained += bytes;
    }
    const metadata = async (method, handle, args, work, copy = value => value) => {
        const name = key(handle, method, args), saved = cache.get(name);
        if (saved) return copy(saved.value);
        const value = await work();
        put(name, copy(value), 128 + (name?.length || 0) * 2 + (value?.items?.length || 0) * 32);
        return value;
    };
    const reader = Object.freeze({ ...snapshot,
        field: (handle, name) => metadata('field', handle, name, () => snapshot.field(handle, name)),
        arrayLength: handle => metadata('length', handle, null, () => snapshot.arrayLength(handle)),
        arrayPage: (handle, { offset = 0, limit = 50 } = {}) => metadata('page', handle, [offset, limit],
            () => snapshot.arrayPage(handle, { offset, limit }), value => ({ ...value, items: Object.freeze(value.items.slice()) })),
        async readFields(handle, names, options = {}) {
            const { maxBytes: limit = 128 * 1024, maxDepth = 256 } = options;
            if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(maxDepth) || maxDepth < 0 ||
                !Array.isArray(names) || names.length > 200 || names.some(name => typeof name !== 'string')) {
                return snapshot.readFields(handle, names, options);
            }
            const name = key(handle, 'fields', [names, maxDepth]), saved = cache.get(name);
            if (saved) {
                if (saved.value.bytesRead > limit) throw Object.assign(new Error('Display fields exceed read budget'), { code: 'RECORD_READ_BUDGET' });
                const value = structuredClone(saved.value); Object.freeze(value.present); return value;
            }
            const value = await snapshot.readFields(handle, names, options);
            const size = value.bytesRead * 2 + 128 + (name?.length || 0) * 2;
            if (size <= maxValueBytes) put(name, structuredClone(value), size);
            return value;
        }
    });
    return Object.freeze({ reader, clear() { cache.clear(); retained = 0; } });
}

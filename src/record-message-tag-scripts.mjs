const fail = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Message tag script read cancelled', 'AbortError'); };

// Shared bounded traversal for message widgets and runtime script selection.
// Disabled entries participate in deduplication and retain their unique index.
export async function visitRecordCharacterScripts(snapshot, character, {
    maxBytes = 8 * 1024 * 1024, maxFingerprintBytes = 256 * 1024 * 1024, maxScripts = 10000, signal
} = {}, visit) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024 ||
        !Number.isSafeInteger(maxFingerprintBytes) || maxFingerprintBytes < 1 || maxFingerprintBytes > 64 * 1024 ** 3 ||
        !Number.isSafeInteger(maxScripts) || maxScripts < 1 || maxScripts > 100000) throw new RangeError('Invalid message tag script budget');
    check(signal);
    let bytesRead = 0, fingerprintBytes = 0, scanned = 0;
    const seen = new Set(); let uniqueIndex = 0;
    async function field(handle, key) {
        check(signal);
        const value = handle?.kind === 'object' ? await snapshot.field(handle, key) : undefined;
        check(signal); return value;
    }
    async function fields(handle, names) {
        check(signal);
        if (handle?.kind !== 'object') return {};
        if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Message tag script read budget exceeded');
        const result = await snapshot.readFields(handle, names, { maxBytes: maxBytes - bytesRead });
        bytesRead += result.bytesRead; check(signal); return result.data;
    }
    const raw = await field(character, 'rawCard'), data = await field(raw, 'data');
    const bags = [await field(character, 'extensions'), await field(data?.kind === 'object' ? data : raw, 'extensions')];
    for (const bag of bags) {
        const lower = await field(bag, 'tavern_helper');
        const helper = lower?.kind === 'object' ? lower : await field(bag, 'TavernHelper');
        const list = await field(helper, 'scripts');
        if (list?.kind !== 'array') continue;
        const count = await snapshot.arrayLength(list);
        if (count > maxScripts - scanned) throw fail('RECORD_READ_BUDGET', 'Message tag script scan budget exceeded');
        scanned += count;
        for (let offset = 0; offset < count; offset += 200) {
            for (const handle of (await snapshot.arrayPage(list, { offset, limit: 200 })).items) {
                check(signal);
                // JSON arrays are objects to the old deduper, with no named fields.
                if (handle.kind !== 'object' && handle.kind !== 'array') continue;
                const header = await fields(handle, ['id', 'name', 'enabled']);
                let key, loaded;
                if (header.id != null && String(header.id) !== '') key = 'id:' + String(header.id);
                else {
                    const content = await field(handle, 'content');
                    let length = 0, head = '', tail = '';
                    if (content?.kind === 'scalar') {
                        if (fingerprintBytes >= maxFingerprintBytes) throw fail('RECORD_READ_BUDGET', 'Message tag fingerprint budget exceeded');
                        const signature = await snapshot.scalarTextFingerprint(content, {
                            edgeCodeUnits: 80, maxBytes: maxFingerprintBytes - fingerprintBytes, signal
                        });
                        fingerprintBytes += signature.bytesRead;
                        length = signature.codeUnits; head = signature.head; tail = signature.tail;
                    } else if (content) {
                        loaded = await fields(handle, ['content']);
                        const text = String(loaded.content || ''); length = text.length; head = text.slice(0, 80); tail = text.slice(-80);
                    }
                    key = 'body:' + String(header.name || '') + ':' + length + ':' + head + ':' + tail;
                }
                if (seen.has(key)) continue;
                seen.add(key);
                const index = uniqueIndex++;
                await visit({ header, index, handle, field: key => field(handle, key), readFields: names => fields(handle, names),
                    readBody: async () => loaded || await fields(handle, ['content']) });
                check(signal);
            }
        }
    }
    check(signal);
    return Object.freeze({ scanned, bytesRead, fingerprintBytes });
}

export async function readRecordMessageTagScripts(snapshot, character, options = {}) {
    const scripts = [];
    const stats = await visitRecordCharacterScripts(snapshot, character, options, async ({ header, readBody }) => {
        if (header.enabled !== false) scripts.push(Object.freeze({ ...header, ...await readBody() }));
    });
    return Object.freeze({ scripts: Object.freeze(scripts), ...stats });
}

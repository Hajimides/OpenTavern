const fail = (code, message) => Object.assign(new Error(message), { code });
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);

// Revalidate current v2 summaries without loading their text or source bodies.
// Exclusions model an atomic deletion against this same pinned snapshot.
export async function readRecordSummaryCoverage(snapshot, conversation, { excludedIndices = [], maxScan = 10000,
    maxMetadataBytes = 2 * 1024 * 1024, maxSourceBytes = 256 * 1024 * 1024, maxSourceNodes = 100000, signal } = {}) {
    for (const [value, max] of [[maxScan, 1000000], [maxMetadataBytes, 64 * 1024 * 1024], [maxSourceBytes, 64 * 1024 ** 3], [maxSourceNodes, 1000000]]) {
        if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError('Invalid summary coverage budget');
    }
    if (!Array.isArray(excludedIndices) || excludedIndices.length > maxScan || excludedIndices.some(i => !Number.isSafeInteger(i) || i < 0)) throw new TypeError('Invalid summary exclusions');
    const excluded = new Set(excludedIndices), summaries = [], invalid = [], candidates = [], byId = new Map(), positions = new Map(), images = [], headers = [];
    let scanned = 0, metadataBytes = 0, sourceBytes = 0, sourceNodes = 0;
    const check = () => { if (signal?.aborted) throw new DOMException('Summary coverage cancelled', 'AbortError'); };
    function scan() { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Summary coverage scan budget exceeded'); }
    async function field(handle, key) { check(); return handle?.kind === 'object' ? snapshot.field(handle, key) : undefined; }
    async function fields(handle, keys) {
        check(); if (handle?.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Summary metadata requires an object');
        if (metadataBytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Summary metadata budget exceeded');
        const result = await snapshot.readFields(handle, keys, { maxBytes: Math.min(16384, maxMetadataBytes - metadataBytes) });
        metadataBytes += result.bytesRead; check(); return result.data;
    }
    async function inspect(handle, options, text = false) {
        check();
        if (sourceBytes >= maxSourceBytes || sourceNodes >= maxSourceNodes) throw fail('RECORD_READ_BUDGET', 'Summary source budget exceeded');
        const limits = { ...options, maxBytes: maxSourceBytes - sourceBytes, maxNodes: maxSourceNodes - sourceNodes, signal };
        const result = text ? await snapshot.summaryTextPresent(handle, limits) : await snapshot.summaryMessageInfo(handle, limits);
        sourceBytes += result.bytesRead; sourceNodes += result.nodesRead; check(); return result;
    }
    async function* items(list) {
        const count = await snapshot.arrayLength(list);
        for (let offset = 0; offset < count; offset += 200) {
            const page = await snapshot.arrayPage(list, { offset, limit: Math.min(200, count - offset) });
            for (let n = 0; n < page.items.length; n++) { scan(); yield { index: offset + n, handle: page.items[n] }; }
        }
    }
    const finish = valid => {
        const coveredIds = new Set(), selected = [];
        for (const row of [...valid].sort((a, b) => a.first - b.first)) {
            if (row.ids.some(id => coveredIds.has(id))) continue;
            row.ids.forEach(id => coveredIds.add(id)); selected.push(row);
        }
        return Object.freeze({ valid: Object.freeze(valid), selected: Object.freeze(selected), invalid: Object.freeze(invalid),
            coveredIds: Object.freeze([...coveredIds]), scanned, metadataBytes, sourceBytes, sourceNodes });
    };
    check(); const list = await field(conversation, 'summaries');
    if (!list) return finish([]);
    if (list.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Summaries require an array');
    for await (const { index, handle } of items(list)) {
        if (handle.kind !== 'object') continue;
        const header = await fields(handle, ['status', 'summaryVersion']);
        if (header.status !== 'valid') continue;
        const sources = await field(handle, 'sourceMessages'), text = await field(handle, 'text');
        if (header.summaryVersion !== 2 || sources?.kind !== 'array' || !await snapshot.arrayLength(sources) || !text || !(await inspect(text, {}, true)).hasText) {
            invalid.push(index); continue;
        }
        const sourceRows = []; let validSources = true;
        for await (const { handle: source } of items(sources)) {
            if (source.kind !== 'object') { validSources = false; break; }
            sourceRows.push(await fields(source, ['id', 'revision']));
        }
        if (validSources) summaries.push({ index, sources: sourceRows }); else invalid.push(index);
    }
    if (!summaries.length) return finish([]);
    const history = await field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Summary history requires an array');
    let position = 0;
    for await (const { index, handle } of items(history)) {
        if (excluded.has(index)) continue;
        if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Summary message requires normalization');
        const header = await fields(handle, ['id', 'role', 'stage']);
        if (!scalar(header.id)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Summary source identity requires a scalar');
        if (header.id) positions.set(header.id, position);
        headers.push({ header, handle, position }); position++;
    }
    // Only inspect bodies that can affect a surviving summary interval. Keep
    // all identity positions so duplicate-ID behavior remains legacy-compatible.
    const possible = summaries.filter(row => {
        const seen = new Set();
        for (const source of row.sources) {
            if (!scalar(source.id) || typeof source.revision !== 'string' || source.id && !positions.has(source.id) || seen.has(source.id)) {
                invalid.push(row.index); return false;
            }
            seen.add(source.id);
        }
        return true;
    });
    if (!possible.length) return finish([]);
    const sourceIds = new Set(possible.flatMap(row => row.sources.map(source => source.id)));
    const ranges = possible.map(row => [positions.get(row.sources[0].id), positions.get(row.sources.at(-1).id)]);
    const uncertain = ranges.some(([first, last]) => first === undefined || last === undefined);
    const inside = position => uncertain || ranges.some(([first, last]) => position >= first && position <= last);
    for (const { header, handle, position } of headers) {
        const eligible = ['user', 'assistant'].includes(header.role) && header.stage !== 'second';
        const candidateNeeded = eligible && (sourceIds.has(header.id) || inside(positions.get(header.id)));
        if (!candidateNeeded && !inside(position)) continue;
        const info = await inspect(handle, { includeText: candidateNeeded }); images[position] = info.hasImages;
        if (candidateNeeded && !info.hasImages && info.hasText) {
            const row = { id: header.id, handle }; candidates.push(row); byId.set(row.id, row);
        }
    }
    const valid = [];
    for (const summary of possible) {
        const ids = new Set(), ordered = []; let ok = true;
        for (const source of summary.sources) {
            const message = byId.get(source.id);
            if (!message || ids.has(source.id)) { ok = false; break; }
            if (message.revision === undefined) message.revision = (await inspect(message.handle, { includeText: false, includeImages: false, includeRevision: true })).revision;
            if (message.revision !== source.revision) { ok = false; break; }
            ids.add(source.id); ordered.push(positions.get(source.id));
        }
        for (let i = 1; ok && i < ordered.length; i++) if (ordered[i] <= ordered[i - 1]) ok = false;
        const first = ordered[0], last = ordered.at(-1);
        if (ok && candidates.some(row => positions.get(row.id) > first && positions.get(row.id) < last && !ids.has(row.id))) ok = false;
        if (ok && images.slice(first, last + 1).some(Boolean)) ok = false;
        if (ok) valid.push(Object.freeze({ index: summary.index, ids: Object.freeze([...ids]), first, last })); else invalid.push(summary.index);
    }
    check(); return finish(valid);
}

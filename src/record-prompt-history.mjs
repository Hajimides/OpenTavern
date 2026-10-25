import { readRecordSummaryCoverage } from './record-summary-coverage.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);

// Explicit prompt projection: all selected summaries plus the most recent N
// uncovered eligible messages. This is never a saveable conversation object.
export async function readRecordPromptHistory(snapshot, conversation, { limit = 20, lang,
    maxScan = 10000, maxMetadataBytes = 2 * 1024 * 1024, maxOutputBytes = 8 * 1024 * 1024,
    maxSourceBytes = 256 * 1024 * 1024, maxSourceNodes = 100000, coverage = {}, countAvailable = false, signal } = {}) {
    if (!scalar(limit)) throw new TypeError('Invalid history limit');
    const requested = Number(limit) || 20, keep = Math.max(0, Math.ceil(requested));
    if (!Number.isFinite(requested) || keep > 10000) throw new RangeError('History window exceeds budget');
    for (const [value, max] of [[maxScan, 1000000], [maxMetadataBytes, 64 * 1024 * 1024], [maxOutputBytes, 64 * 1024 * 1024],
        [maxSourceBytes, 64 * 1024 ** 3], [maxSourceNodes, 1000000]]) {
        if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError('Invalid prompt history budget');
    }
    coverage = { ...coverage };
    const check = () => { if (signal?.aborted) throw new DOMException('Prompt history cancelled', 'AbortError'); };
    const limits = { maxScan, maxMetadataBytes, maxSourceBytes, maxSourceNodes };
    for (const name of Object.keys(limits)) if (coverage[name] !== undefined) {
        if (!Number.isSafeInteger(coverage[name]) || coverage[name] < 1) throw new RangeError('Invalid coverage budget');
        limits[name] = Math.min(limits[name], coverage[name]);
    }
    check(); const valid = await readRecordSummaryCoverage(snapshot, conversation, { ...limits, excludedIndices: [], signal });
    let scanned = valid.scanned, metadataBytes = valid.metadataBytes, sourceBytes = valid.sourceBytes, sourceNodes = valid.sourceNodes, outputBytes = 2;
    const selected = [], coveredIds = new Set(valid.coveredIds);
    const starts = new Map(valid.selected.filter(row => Number.isSafeInteger(row.first)).map(row => [row.first, row.index]));
    const summaryPositions = new Map([...starts].map(([position, index]) => [index, position]));
    function scan() { check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Prompt history scan budget exceeded'); }
    async function fields(handle, names) {
        check(); if (metadataBytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Prompt metadata exceeds budget');
        const result = await snapshot.readFields(handle, names, { maxBytes: Math.min(16384, maxMetadataBytes - metadataBytes) });
        metadataBytes += result.bytesRead; check(); return result.data;
    }
    function sourceLimits() {
        check(); if (sourceBytes >= maxSourceBytes || sourceNodes >= maxSourceNodes) throw fail('RECORD_READ_BUDGET', 'Prompt source budget exceeded');
        return { maxBytes: maxSourceBytes - sourceBytes, maxNodes: maxSourceNodes - sourceNodes, signal };
    }
    async function inspect(handle, method, options = {}) {
        const result = await snapshot[method](handle, { ...options, ...sourceLimits() });
        sourceBytes += result.bytesRead; sourceNodes += result.nodesRead; check(); return result;
    }
    async function read(handle, maximum = maxOutputBytes - outputBytes) {
        const remaining = Math.min(maximum, maxOutputBytes - outputBytes, maxSourceBytes - sourceBytes);
        if (remaining < 1) throw fail('RECORD_READ_BUDGET', 'Prompt value exceeds budget');
        const result = await snapshot.readWithStats(handle, { maxBytes: remaining }); sourceBytes += result.bytesRead; check(); return result.value;
    }
    async function append(position, message, summary = false) {
        let size = 1;
        for await (const chunk of createFullBackupByteStream(message, { signal, chunkBytes: 4096 })) {
            size += chunk.byteLength;
            if (size > maxOutputBytes - outputBytes) throw fail('RECORD_READ_BUDGET', 'Prompt output exceeds budget');
        }
        outputBytes += size; selected.push({ position, summary, message }); check();
    }
    async function text(handle, message = false) {
        if (outputBytes >= maxOutputBytes) throw fail('RECORD_READ_BUDGET', 'Prompt text exceeds budget');
        return (await inspect(handle, 'summaryText', { message, maxOutputBytes: maxOutputBytes - outputBytes })).text;
    }
    const header = lang === 'en' ? '[Conversation summary]\n' : lang === 'zh-TW' ? '[先前對話摘要]\n' : '[先前对话摘要]\n';
    const legacyHeader = lang === 'en' ? '[Unverified legacy summary; original messages remain where available]\n'
        : lang === 'zh-TW' ? '[未驗證的舊摘要；現有原文仍會保留]\n' : '[未验证的旧摘要；现有原文仍会保留]\n';
    const summaries = await snapshot.field(conversation, 'summaries');
    if (summaries?.kind === 'array') {
        const count = await snapshot.arrayLength(summaries);
        for (let offset = 0; offset < count; offset += 200) {
            const page = await snapshot.arrayPage(summaries, { offset, limit: Math.min(200, count - offset) });
            for (let i = 0; i < page.items.length; i++) {
                scan(); const handle = page.items[i], index = offset + i; if (handle.kind !== 'object') continue;
                const data = await fields(handle, ['id', 'status', 'summaryVersion']);
                if (!scalar(data.id)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Summary identity requires scalar data');
                const normal = summaryPositions.has(index), legacy = data.summaryVersion !== 2 && (!data.status || data.status === 'unverified');
                if (!normal && !legacy) continue;
                const body = await snapshot.field(handle, 'text');
                if (!body || legacy && !(await inspect(body, 'summaryTextPresent')).hasText) continue;
                await append(normal ? summaryPositions.get(index) : index - count, { role: 'system', content: (normal ? header : legacyHeader) + await text(body), _summaryId: data.id, _otSource: 'summary' }, true);
            }
        }
    }
    async function userImages(message, maximum) {
        const images = []; let imageBytes = 2;
        async function push(image) {
            let size = 1;
            for await (const chunk of createFullBackupByteStream(image, { signal, chunkBytes: 4096 })) {
                size += chunk.byteLength; if (size > maximum - imageBytes) throw fail('RECORD_READ_BUDGET', 'Prompt images exceed budget');
            }
            imageBytes += size; images.push(image);
        }
        async function* items(list) {
            if (list?.kind !== 'array') return;
            const count = await snapshot.arrayLength(list);
            for (let offset = 0; offset < count; offset += 200) for (const handle of (await snapshot.arrayPage(list, { offset, limit: Math.min(200, count - offset) })).items) { scan(); yield handle; }
        }
        for await (const attachment of items(await snapshot.field(message, 'attachments'))) {
            if (attachment.kind !== 'object' || (await fields(attachment, ['type'])).type !== 'image') continue;
            const dataUrl = await snapshot.field(attachment, 'dataUrl'), url = await snapshot.field(attachment, 'url');
            if (dataUrl && (await inspect(dataUrl, 'valueInfo')).truthy || url && (await inspect(url, 'valueInfo')).truthy) await push(await read(attachment, maximum - imageBytes));
        }
        for await (const part of items(await snapshot.field(message, 'content'))) {
            if (part.kind !== 'object' || (await fields(part, ['type'])).type !== 'image_url') continue;
            const image = await snapshot.field(part, 'image_url'); if (!image) continue;
            const url = image.kind === 'object' ? await snapshot.field(image, 'url')
                : image.kind === 'scalar' && (await inspect(image, 'valueInfo')).type === 'string' ? image : undefined;
            if (url && (await inspect(url, 'valueInfo')).truthy) await push({ type: 'image', source: 'user', url: await read(url, maximum - imageBytes) });
        }
        return images;
    }
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Prompt history requires an array');
    // countAvailable keeps scanning metadata after the window is full: the
    // number of eligible history rows is the prompt viewer's historyAvailable.
    const total = await snapshot.arrayLength(history); let remaining = keep, available = 0;
    for (let before = total; before > 0 && (remaining > 0 || countAvailable);) {
        const offset = Math.max(0, before - 200), page = await snapshot.arrayPage(history, { offset, limit: before - offset });
        for (let i = page.items.length - 1; i >= 0 && (remaining > 0 || countAvailable); i--) {
            scan(); const handle = page.items[i];
            if (handle.kind === 'scalar') {
                if (!await read(handle)) continue;
                throw fail('RECORD_NORMALIZATION_REQUIRED', 'Prompt message requires normalization');
            }
            if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Prompt message requires an object');
            const data = await fields(handle, ['id', 'role', 'stage']);
            if (!scalar(data.id)) throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message identity requires scalar data');
            if (data.role === 'system' || data.stage === 'second' || coveredIds.has(data.id)) continue;
            const info = await inspect(handle, 'summaryMessageInfo'); if (!info.hasText && !info.hasImages) continue;
            available++; if (remaining <= 0) continue;
            const message = { role: data.role, content: await text(handle, true), _otSource: 'history' };
            if (data.role === 'user' && info.hasImages) message._userImages = await userImages(handle, maxOutputBytes - outputBytes - new TextEncoder().encode(message.content).byteLength);
            await append(offset + i, message); remaining--;
        }
        before = offset;
    }
    selected.sort((a, b) => a.position - b.position || Number(b.summary) - Number(a.summary));
    const messages = selected.map(row => Object.freeze(row.message));
    return Object.freeze({ messages: Object.freeze(messages), scanned, metadataBytes, sourceBytes, sourceNodes, outputBytes, coverage: valid,
        available: countAvailable ? available : undefined });
}

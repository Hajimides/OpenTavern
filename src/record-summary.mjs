import { RecordValue as V, recordString, recordStringWindows, recordStringsEqual } from './record-value.mjs';

const field = async (value, key) => value?.get(key);
const truthy = async value => !!value && await value.truthy();
const scalar = async value => value?.kind === 'scalar' ? value.native() : undefined;
const identity = async value => !value ? undefined : value.kind === 'scalar' ? value.native() : value;
const fallback = async (value, other) => await truthy(value) ? value : V.value(other);

export async function recordPlainMessageText(content) {
    if (!content || await content.type() === 'null') return V.value('');
    if (await content.type() === 'string') return content;
    if (content.kind !== 'array') return recordString(content);
    const snapshot = content.clone();
    return V.stringParts(async function* () {
        for (const part of await snapshot.items()) {
            if (await part.type() === 'string') yield* recordStringWindows(part);
            else {
                const text = await part.get('text');
                if (text && await text.type() === 'string') yield* recordStringWindows(text);
            }
        }
    });
}

// JSON.stringify-compatible UTF-16 text without collecting a body or attachment.
// A surrogate pair may straddle windows (or adjacent content parts); hold the last
// high surrogate until the next window so JSON escaping matches native stringify.
export async function* recordJsonText(value, { checkpoint = async () => {} } = {}) {
    await checkpoint();
    if (!value) { yield 'null'; return; }
    if (value.kind === 'scalar') {
        if (await value.type() !== 'string') { yield JSON.stringify(await value.native()) ?? 'null'; return; }
        yield '"';
        let pending = '';
        for await (const part of recordStringWindows(value)) {
            await checkpoint();
            let text = pending + part; pending = '';
            const last = text.charCodeAt(text.length - 1);
            if (last >= 0xd800 && last <= 0xdbff) { pending = text.slice(-1); text = text.slice(0, -1); }
            if (text) yield JSON.stringify(text).slice(1, -1);
        }
        if (pending) yield JSON.stringify(pending).slice(1, -1);
        yield '"'; return;
    }
    const array = value.kind === 'array';
    yield array ? '[' : '{'; let first = true;
    const entries = array ? (await value.items()).map(item => [null, item]) : await value.fields();
    for (const [key, item] of entries) {
        await checkpoint();
        if (!array && await item.type() === 'undefined') continue;
        if (!first) yield ','; first = false;
        if (!array) yield JSON.stringify(key) + ':';
        yield* recordJsonText(item, { checkpoint });
    }
    yield array ? ']' : '}';
}

export async function recordSummaryMessageRevision(message, { checkpoint = async () => {} } = {}) {
    const values = [await field(message, 'role'), await fallback(await field(message, 'stage'), ''),
        await recordPlainMessageText(await field(message, 'content')), await fallback(await field(message, 'speaker'), ''),
        await field(message, 'activeUserVersion'), await field(message, 'activeResponseVersion'), await field(message, 'swipe_id'),
        await fallback(await field(message, 'editedAt'), 0), await fallback(await field(message, 'summaryRevision'), 0),
        await fallback(await field(message, 'attachments'), [])];
    let length = 0, hashA = 2166136261, hashB = 5381;
    for await (const chunk of recordJsonText(V.value(values), { checkpoint })) {
        length += chunk.length;
        for (let i = 0; i < chunk.length; i++) {
            hashA = Math.imul(hashA ^ chunk.charCodeAt(i), 16777619);
            hashB = Math.imul(hashB, 33) ^ chunk.charCodeAt(i);
        }
    }
    return length + ':' + (hashA >>> 0).toString(16) + ':' + (hashB >>> 0).toString(16);
}

export async function recordHasText(value, checkpoint = async () => {}) {
    for await (const chunk of recordStringWindows(await recordString(await fallback(value, '')))) {
        await checkpoint();
        if (chunk.trim()) return true;
    }
    return false;
}
async function exactText(value, text) { return !!value && await value.type() === 'string' && await recordStringsEqual(value, V.value(text)); }

export async function recordSummaryHasImages(message, checkpoint = async () => {}) {
    const attachments = await field(message, 'attachments');
    for (const att of attachments?.kind === 'array' ? await attachments.items() : []) {
        await checkpoint();
        if (await exactText(await att.get('type'), 'image') &&
            (await truthy(await att.get('dataUrl')) || await truthy(await att.get('url')))) return true;
    }
    const content = await field(message, 'content');
    for (const part of content?.kind === 'array' ? await content.items() : []) {
        await checkpoint();
        if (!await exactText(await part.get('type'), 'image_url')) continue;
        const image = await part.get('image_url');
        if (!image) continue;
        const url = await image.type() === 'string' ? image : await image.get('url');
        if (await truthy(url)) return true;
    }
    return false;
}

// Restore-only summary processing, after header + message history. Cache each
// body revision once per pass while preserving the legacy duplicate-ID rules.
export async function normalizeRecordSummaries(conv, {
    makeId = () => crypto.randomUUID(), signal, yieldAfterMs = 8,
    yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0))
} = {}) {
    if (!(conv instanceof V) || conv.kind !== 'object') throw new TypeError('Expected conversation object');
    if (!Number.isFinite(yieldAfterMs) || yieldAfterMs < 0) throw new RangeError('Invalid normalization yield budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Summary normalization cancelled', 'AbortError'); };
    let deadline = performance.now() + yieldAfterMs;
    async function checkpoint() {
        check();
        if (performance.now() >= deadline) { await yieldToHost(); check(); deadline = performance.now() + yieldAfterMs; }
    }
    check();
    const summariesValue = await conv.get('summaries');
    if (summariesValue?.kind !== 'array') return { summaryCoverageRecovered: false };
    const summaries = await summariesValue.items(), seen = new Set();
    if (!summaries.length) return { summaryCoverageRecovered: false };
    const safeId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/i.test(id);
    // IDs are regenerated before status/coverage, including array summaries.
    for (const summary of summaries) {
        await checkpoint();
        if (summary.kind === 'scalar') continue;
        let id = await scalar(await summary.get('id'));
        if (!safeId(id) || seen.has(id)) {
            do { await checkpoint(); id = makeId(); } while (!safeId(id) || seen.has(id));
            await summary.set('id', id);
        }
        seen.add(id);
    }
    for (const summary of summaries) {
        await checkpoint();
        if (await summary.truthy() && !await truthy(await summary.get('status'))) await summary.set('status', 'unverified');
    }
    const messagesValue = await conv.get('messages');
    const messages = messagesValue?.kind === 'array' ? await messagesValue.items() : [];
    const candidates = [], legacyMessages = [], byId = new Map(), positions = new Map(), images = [], revisions = new Map();
    for (let i = 0; i < messages.length; i++) {
        await checkpoint();
        const message = messages[i], id = await identity(await message.get('id')), role = await scalar(await message.get('role'));
        if (await message.truthy() && role !== 'system') legacyMessages.push({ message, id });
        if (await message.truthy() && await truthy(await message.get('id'))) positions.set(id, i);
        const image = await recordSummaryHasImages(message, checkpoint); images.push(image);
        if ((role !== 'user' && role !== 'assistant') || await scalar(await message.get('stage')) === 'second' || image) continue;
        if (!await recordHasText(await recordPlainMessageText(await message.get('content')), checkpoint)) continue;
        candidates.push({ message, id }); byId.set(id, message);
    }
    const eligibleIds = new Set(candidates.map(item => item.id));
    async function revision(message) {
        if (!revisions.has(message)) revisions.set(message, await recordSummaryMessageRevision(message, { checkpoint }));
        return revisions.get(message);
    }
    async function valid(summary) {
        if (await scalar(await summary.get('summaryVersion')) !== 2) return false;
        const sources = await summary.get('sourceMessages');
        if (sources?.kind !== 'array' || !await recordHasText(await summary.get('text'), checkpoint)) return false;
        const list = await sources.items();
        if (!list.length) return false;
        const ids = new Set(), ordered = [];
        for (const source of list) {
            await checkpoint();
            const id = await identity(await source.get('id'));
            const message = await source.truthy() && byId.get(id);
            if (!message || ids.has(id) || await revision(message) !== await scalar(await source.get('revision'))) return false;
            ids.add(id); ordered.push(positions.get(id));
        }
        for (let i = 1; i < ordered.length; i++) if (ordered[i] <= ordered[i - 1]) return false;
        const first = ordered[0], last = ordered[ordered.length - 1];
        for (const item of candidates) {
            await checkpoint();
            const position = positions.get(item.id);
            if (position > first && position < last && !ids.has(item.id)) return false;
        }
        // Array.slice semantics matter for malformed IDs with no position.
        for (const image of images.slice(first, last + 1)) if (image) return false;
        return true;
    }
    const recoverable = [];
    for (let index = 0; index < summaries.length; index++) {
        await checkpoint();
        const summary = summaries[index];
        if (!await summary.truthy() || !await recordHasText(await summary.get('text'), checkpoint)) continue;
        const status = await scalar(await summary.get('status'));
        if (await scalar(await summary.get('summaryVersion')) === 2) {
            if (status !== 'valid' && status !== 'unverified' || !await valid(summary)) continue;
            const ids = [];
            for (const source of await (await summary.get('sourceMessages')).items()) ids.push(await identity(await source.get('id')));
            recoverable.push({ summary, index, ids });
        } else {
            if (await truthy(await summary.get('status')) && status !== 'unverified' && status !== 'valid') continue;
            const start = await scalar(await summary.get('coveredStart')), end = await scalar(await summary.get('coveredEnd'));
            if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end >= legacyMessages.length) continue;
            const covered = legacyMessages.slice(start, end + 1), ids = covered.map(item => item.id);
            if (!covered.length || ids.some(id => !id || !eligibleIds.has(id)) || new Set(ids).size !== ids.length) continue;
            recoverable.push({ summary, index, ids, legacy: covered });
        }
    }
    for (const item of recoverable) {
        const created = await item.summary.get('created');
        item.created = Number(created ? await (created.kind === 'scalar' ? created.native() : (await recordString(created)).native()) : undefined) || 0;
    }
    recoverable.sort((a, b) => b.created - a.created || b.index - a.index);
    const claimed = new Set(); let changed = false;
    for (const item of recoverable) {
        await checkpoint();
        const summary = item.summary;
        if (item.ids.some(id => claimed.has(id))) {
            if (await scalar(await summary.get('status')) !== 'superseded') { await summary.set('status', 'superseded'); changed = true; }
            continue;
        }
        item.ids.forEach(id => claimed.add(id));
        if (item.legacy) {
            const sources = [];
            for (const { message } of item.legacy) {
                await checkpoint();
                sources.push({ id: await message.get('id'), revision: await revision(message) });
            }
            await summary.set('summaryVersion', 2); await summary.set('sourceMessages', sources);
            await summary.set('legacyRecovered', true); changed = true;
        }
        if (await scalar(await summary.get('status')) !== 'valid') { await summary.set('status', 'valid'); changed = true; }
    }
    for (const summary of summaries) {
        await checkpoint();
        if (await scalar(await summary.get('status')) === 'valid' && !await valid(summary)) await summary.set('status', 'invalid');
    }
    check();
    return { summaryCoverageRecovered: changed };
}

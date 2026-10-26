import { createRecordSnapshotPreview } from './record-snapshot-preview.mjs';
import { readRecordSummaryCoverage } from './record-summary-coverage.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const reject = message => fail('RECORD_SUMMARY_REJECTED', message);
const normalize = message => fail('RECORD_NORMALIZATION_REQUIRED', message);
const unsafe = key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key);
const badFinish = ['content_filter', 'tool_calls', 'function_call', 'error', 'failed', 'cancelled', 'abort', 'safety', 'blocked', 'refusal'];

async function open(snapshot, conversationKey) {
    if (unsafe(conversationKey)) throw new TypeError('Invalid conversation');
    const collection = await snapshot.field(snapshot.root, 'conversations'), conv = collection && await snapshot.field(collection, conversationKey);
    if (conv?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
    return { conv, base: ['conversations', conversationKey] };
}

// summaryMessageInfo reads every message's whole text. Opening a chat runs
// autoSummarize, so the same published head is read again and again: its
// per-message results are kept for a few heads (a published head never
// changes) and charged to the source budget as if read.
const infoCache = new Map();
function cachedInfos(snapshot, conversationKey) {
    const head = snapshot.head;
    if (typeof conversationKey !== 'string' || !head?.generationId || !head?.commitId) return null;
    const scope = head.generationId + '\n' + head.commitId + '\n' + conversationKey;
    let infos = infoCache.get(scope);
    if (infos) infoCache.delete(scope);
    else infos = new Map();
    infoCache.set(scope, infos);
    while (infoCache.size > 4) infoCache.delete(infoCache.keys().next().value);
    return infos;
}

// summaryCandidateMessages with revisions; images are recorded for every row
// because a summary range may not contain any image message.
async function readHistory(snapshot, conv, { maxScan, maxSourceBytes, signal, conversationKey }) {
    const history = await snapshot.field(conv, 'messages');
    if (history?.kind !== 'array') throw normalize('History requires normalization');
    const count = await snapshot.arrayLength(history);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Summary scan limit exceeded');
    let sourceBytes = 0;
    const rows = [], infos = cachedInfos(snapshot, conversationKey);
    for (let offset = 0; offset < count; offset += 200) {
        for (const handle of (await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) })).items) {
            if (signal?.aborted) throw new DOMException('Summary preparation cancelled', 'AbortError');
            if (handle.kind !== 'object') throw normalize('Message requires normalization');
            const header = (await snapshot.readFields(handle, ['id', 'role', 'stage', 'speaker'], { maxBytes: 16384 })).data;
            const eligible = (header.role === 'user' || header.role === 'assistant') && header.stage !== 'second';
            if (sourceBytes >= maxSourceBytes) throw fail('RECORD_READ_BUDGET', 'Summary source budget exceeded');
            const known = infos?.get(rows.length);
            let info = known && known.id === header.id && known.eligible === eligible ? known.info : null;
            if (info && info.bytesRead > maxSourceBytes - sourceBytes) throw fail('RECORD_READ_BUDGET', 'Summary source budget exceeded');
            if (!info) {
                info = await snapshot.summaryMessageInfo(handle, { includeText: eligible, includeRevision: eligible, maxBytes: maxSourceBytes - sourceBytes, signal });
                infos?.set(rows.length, { id: header.id, eligible, info: { bytesRead: info.bytesRead, hasImages: info.hasImages, hasText: info.hasText, revision: info.revision } });
            }
            sourceBytes += info.bytesRead;
            rows.push({ index: rows.length, handle, ...header, eligible, images: !!info.hasImages,
                candidate: eligible && !info.hasImages && !!info.hasText, revision: info.revision });
        }
    }
    return rows;
}

// performSummarization's checks before the request, the captured sources and
// the transcript generateSummary sends. alreadyCovered means nothing to do.
export async function prepareRecordSummaryRequest(snapshot, conversation, { indices, userName = 'User', maxScan = 100000,
    maxSourceBytes = 256 * 1024 * 1024, maxTranscriptBytes = 16 * 1024 * 1024, coverage = {}, conversationKey, signal } = {}) {
    if (!Array.isArray(indices) || indices.some(index => !Number.isSafeInteger(index) || index < 0)) throw new TypeError('Summary range required');
    if (indices.length < 2) throw reject('Invalid subset');
    const rows = await readHistory(snapshot, conversation, { maxScan, maxSourceBytes, signal, conversationKey });
    const subset = indices.map(index => rows[index]);
    if (subset.some(row => !row)) throw reject('Invalid subset');
    const latest = rows.filter(row => (row.role === 'user' || row.role === 'assistant') && row.stage !== 'second').at(-1);
    if (latest && latest.role === 'user' && indices.includes(latest.index)) throw reject('The latest user message must remain in the prompt');
    if (subset.some(row => !row.candidate)) throw reject('Summary range contains unsupported messages');
    const first = indices[0], last = indices.at(-1);
    if (last <= first || indices.some((index, i) => i && index <= indices[i - 1])) throw reject('Summary source order changed');
    if (rows.some(row => row.candidate && row.index > first && row.index < last && !indices.includes(row.index))) throw reject('Summary range has a gap');
    if (rows.slice(first, last + 1).some(row => row.images)) throw reject('Select a range on one side of the image message');
    // captureSummarySources: ensureMessageIdentity would assign a missing id.
    if (subset.some(row => !row.id)) throw normalize('Summary sources require identities');
    const sources = subset.map(row => ({ id: row.id, revision: row.revision }));
    const current = await readRecordSummaryCoverage(snapshot, conversation, { ...coverage, signal });
    const list = await snapshot.field(conversation, 'summaries');
    let alreadyCovered = false;
    for (const row of current.selected) {
        const summary = (await snapshot.arrayPage(list, { offset: row.index, limit: 1 })).items[0];
        const previous = (await snapshot.readFields(summary, ['sourceMessages'], { maxBytes: 4 * 1024 * 1024 })).data.sourceMessages;
        if (previous.length === sources.length && previous.every((source, i) => source.id === sources[i].id && source.revision === sources[i].revision)) { alreadyCovered = true; break; }
    }
    const transcript = [];
    let bytes = 0;
    if (!alreadyCovered) for (const row of subset) {
        const text = (await snapshot.summaryText(row.handle, { message: true, maxOutputBytes: Math.max(1, maxTranscriptBytes - bytes), signal })).text;
        bytes += new TextEncoder().encode(text).byteLength;
        if (bytes > maxTranscriptBytes) throw fail('RECORD_READ_BUDGET', 'Summary transcript exceeds budget');
        transcript.push({ role: row.role, label: row.role === 'user' ? userName || 'User' : row.speaker || 'Assistant', text });
    }
    return Object.freeze({ sources: Object.freeze(sources), transcript: Object.freeze(transcript), alreadyCovered });
}

async function supersede(snapshot, conv, base, ids, operations) {
    const list = await snapshot.field(conv, 'summaries');
    if (list?.kind !== 'array') return;
    const total = await snapshot.arrayLength(list);
    for (let offset = 0; offset < total; offset += 200) {
        const page = (await snapshot.arrayPage(list, { offset, limit: Math.min(200, total - offset) })).items;
        for (let i = 0; i < page.length; i++) {
            if (page[i].kind !== 'object') continue;
            const old = (await snapshot.readFields(page[i], ['status', 'sourceMessages'], { maxBytes: 4 * 1024 * 1024 })).data;
            if (old.status === 'valid' && Array.isArray(old.sourceMessages) && old.sourceMessages.some(source => ids.has(source && source.id))) {
                operations.push({ op: 'set', path: [...base, 'summaries', offset + i, 'status'], value: 'superseded' });
            }
        }
    }
}

// validSummaryCoverage({ messages, summaries: [candidate] }).summaries.length.
async function validAlone(snapshot, conversationKey, base, candidate, { coverage = {}, preview = {}, signal }) {
    const view = await createRecordSnapshotPreview(snapshot, [{ op: 'set', path: [...base, 'summaries'], value: [candidate] }], { ...preview, signal });
    const conv = await view.field(await view.field(view.root, 'conversations'), conversationKey);
    return (await readRecordSummaryCoverage(view, conv, { ...coverage, signal })).valid.length > 0;
}

// performSummarization's finish(): source/revision, text, isolated coverage and
// finish-reason checks, then supersede overlapping summaries and append.
export async function planRecordSummaryCommit(snapshot, { conversationKey, sources, text, finishReason = '', generatedWith, summaryId, created, updatedAt,
    maxScan = 100000, maxSourceBytes = 256 * 1024 * 1024, coverage = {}, preview = {}, signal } = {}) {
    if (!Array.isArray(sources) || !sources.length || typeof summaryId !== 'string' || !summaryId || !Number.isFinite(created) || !Number.isFinite(updatedAt)) throw new TypeError('Invalid summary commit');
    const { conv, base } = await open(snapshot, conversationKey);
    const rows = await readHistory(snapshot, conv, { maxScan, maxSourceBytes, signal, conversationKey });
    const current = new Map();
    rows.forEach(row => { if (row.candidate) current.set(row.id, row); });
    if (sources.some(source => { const row = current.get(source.id); return !row || row.revision !== source.revision; })) throw reject('Summary sources changed during request');
    if (!text || !String(text).trim()) throw reject('Empty summary');
    if (!await validAlone(snapshot, conversationKey, base, { text, summaryVersion: 2, status: 'valid', sourceMessages: sources }, { coverage, preview, signal })) {
        throw reject('Summary source order changed during request');
    }
    const reason = finishReason != null ? String(finishReason).trim().toLowerCase() : '';
    if (reason === 'length' || reason === 'max_tokens') throw reject('Summary was truncated');
    if (badFinish.includes(reason)) throw reject('Summary did not finish as text');
    const operations = [], list = await snapshot.field(conv, 'summaries');
    if (list?.kind !== 'array') operations.push({ op: 'set', path: [...base, 'summaries'], value: [] });
    else await supersede(snapshot, conv, base, new Set(sources.map(source => source.id)), operations);
    const index = list?.kind === 'array' ? await snapshot.arrayLength(list) : 0;
    operations.push({ op: 'splice', path: [...base, 'summaries'], index, deleteCount: 0, items: [{ id: summaryId, text: String(text).trim(), summaryVersion: 2,
        status: 'valid', sourceMessages: sources, generatedWith, created }] });
    operations.push({ op: 'set', path: [...base, 'updated'], value: updatedAt }, { op: 'set', path: [...base, '_lastRenderedVisibleCount'], value: 0 },
        { op: 'set', path: [...base, '_wiCache'], value: null });
    const timed = await snapshot.field(conv, '_wiTimedEffects');
    if (timed && (timed.kind !== 'scalar' || (await snapshot.valueInfo(timed)).truthy)) operations.push({ op: 'set', path: [...base, '_wiTimedEffects'], value: {} });
    return { changed: true, operations, effects: { conversationKey, summaryId } };
}

async function findSummary(snapshot, conv, id) {
    const list = await snapshot.field(conv, 'summaries');
    if (list?.kind !== 'array') return null;
    const total = await snapshot.arrayLength(list);
    for (let offset = 0; offset < total; offset += 200) {
        const page = (await snapshot.arrayPage(list, { offset, limit: Math.min(200, total - offset) })).items;
        for (let i = 0; i < page.length; i++) {
            if (page[i].kind === 'object' && (await snapshot.readFields(page[i], ['id'], { maxBytes: 16384 })).data.id === id) return { index: offset + i, handle: page[i], list, total };
        }
    }
    return null;
}

// confirmSummary: an unverified v2 summary that is valid alone becomes valid
// and supersedes overlapping valid summaries. Otherwise nothing changes.
export async function planRecordSummaryConfirm(snapshot, { conversationKey, summaryId, now, coverage = {}, preview = {}, signal } = {}) {
    if (!Number.isFinite(now)) throw new TypeError('Invalid summary confirmation');
    const { conv, base } = await open(snapshot, conversationKey);
    const found = await findSummary(snapshot, conv, summaryId), unchanged = { changed: false, operations: [], effects: { confirmed: false } };
    if (!found) return unchanged;
    const summary = await snapshot.read(found.handle, { maxBytes: 64 * 1024 * 1024 });
    if (summary.status !== 'unverified' || summary.summaryVersion !== 2 || !Array.isArray(summary.sourceMessages) || !summary.sourceMessages.length) return unchanged;
    if (!await validAlone(snapshot, conversationKey, base, { ...summary, status: 'valid' }, { coverage, preview, signal })) return unchanged;
    const operations = [];
    await supersede(snapshot, conv, base, new Set(summary.sourceMessages.map(source => source.id)), operations);
    operations.push({ op: 'set', path: [...base, 'summaries', found.index, 'status'], value: 'valid' },
        { op: 'set', path: [...base, 'updated'], value: now }, { op: 'set', path: [...base, '_wiCache'], value: null });
    return { changed: true, operations, effects: { confirmed: true, summaryId } };
}

// editSummary's save: trimmed text, updated.
export async function planRecordSummaryEdit(snapshot, { conversationKey, summaryId, text, now } = {}) {
    if (typeof text !== 'string' || !Number.isFinite(now)) throw new TypeError('Invalid summary edit');
    const { conv, base } = await open(snapshot, conversationKey);
    const found = await findSummary(snapshot, conv, summaryId);
    if (!found) return { changed: false, operations: [], effects: {} };
    return { changed: true, operations: [{ op: 'set', path: [...base, 'summaries', found.index, 'text'], value: text.trim() },
        { op: 'set', path: [...base, 'updated'], value: now }], effects: { summaryId } };
}

// deleteSummary: every summary with this id is removed, updated.
export async function planRecordSummaryDelete(snapshot, { conversationKey, summaryId, now } = {}) {
    if (!Number.isFinite(now)) throw new TypeError('Invalid summary deletion');
    const { conv, base } = await open(snapshot, conversationKey);
    const list = await snapshot.field(conv, 'summaries');
    if (list?.kind !== 'array') throw normalize('Summaries require an array');
    const total = await snapshot.arrayLength(list), remove = [];
    for (let offset = 0; offset < total; offset += 200) {
        const page = (await snapshot.arrayPage(list, { offset, limit: Math.min(200, total - offset) })).items;
        for (let i = 0; i < page.length; i++) {
            const id = page[i].kind === 'object' ? (await snapshot.readFields(page[i], ['id'], { maxBytes: 16384 })).data.id : undefined;
            if (id === summaryId) remove.push(offset + i);
        }
    }
    const operations = remove.reverse().map(index => ({ op: 'splice', path: [...base, 'summaries'], index, deleteCount: 1, items: [] }));
    operations.push({ op: 'set', path: [...base, 'updated'], value: now });
    return { changed: true, operations, effects: { summaryId, removed: remove.length } };
}

// What the summary manager shows: the candidate rows (getSummaryCandidateMessages
// positions as message indices), every stored summary, the ids the coverage
// selects and, with a threshold, autoSummarize's range. Bodies are only
// inspected for text, images and revisions.
export async function readRecordSummaryOverview(snapshot, conversation, { threshold = null, maxScan = 100000, maxSourceBytes = 256 * 1024 * 1024,
    maxSummaryBytes = 64 * 1024 * 1024, coverage = {}, conversationKey, signal } = {}) {
    if (threshold !== null && (!Number.isSafeInteger(threshold) || threshold < 1)) throw new RangeError('Invalid summary threshold');
    const rows = await readHistory(snapshot, conversation, { maxScan, maxSourceBytes, signal, conversationKey });
    const list = await snapshot.field(conversation, 'summaries');
    if (list && list.kind !== 'array') throw normalize('Summaries require an array');
    const summaries = list ? await snapshot.read(list, { maxBytes: maxSummaryBytes }) : [];
    const current = await readRecordSummaryCoverage(snapshot, conversation, { ...coverage, signal });
    const validIds = current.selected.map(row => summaries[row.index] && summaries[row.index].id);
    let autoIndices = null;
    if (threshold !== null) {
        // autoSummarize: runs of candidates broken by images, covered rows and
        // rows still matching an unverified summary.
        const covered = new Set(current.coveredIds), awaiting = new Set(), revisions = new Map();
        rows.forEach(row => { if (row.id && !revisions.has(row.id)) revisions.set(row.id, row.revision); });
        summaries.forEach(summary => {
            if (!summary || summary.status !== 'unverified' || summary.summaryVersion !== 2 || !Array.isArray(summary.sourceMessages)) return;
            summary.sourceMessages.forEach(source => {
                if (source && revisions.has(source.id) && revisions.get(source.id) !== undefined && revisions.get(source.id) === source.revision) awaiting.add(source.id);
            });
        });
        const targetKeep = Math.max(4, Math.floor(threshold * 0.38));
        let run = [], selected = null;
        const close = () => { if (!selected && run.length >= threshold) selected = run.slice(); run = []; };
        for (const row of rows) {
            if (row.images || (row.id && (covered.has(row.id) || awaiting.has(row.id)))) close();
            else if (row.candidate) run.push(row.index);
        }
        close();
        const chosen = selected ? selected.slice(0, Math.max(0, selected.length - targetKeep)) : [];
        if (chosen.length >= 5) autoIndices = chosen;
    }
    return Object.freeze({ candidates: Object.freeze(rows.filter(row => row.candidate).map(row => Object.freeze({ index: row.index, id: row.id, role: row.role }))),
        summaries, validIds: Object.freeze(validIds.filter(id => id !== undefined)), autoIndices: autoIndices && Object.freeze(autoIndices) });
}

// summaryPreviewExcerpt for message rows: the first 60 code units.
export async function readRecordSummaryExcerpts(snapshot, conversation, indices, { signal } = {}) {
    if (!Array.isArray(indices) || indices.length > 20 || indices.some(index => !Number.isSafeInteger(index) || index < 0)) throw new TypeError('Excerpt rows required');
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw normalize('History requires normalization');
    const result = [];
    for (const index of indices) {
        const handle = (await snapshot.arrayPage(history, { offset: index, limit: 1 })).items[0];
        if (handle?.kind !== 'object') { result.push(''); continue; }
        const content = await snapshot.field(handle, 'content');
        let text = '', truncated = false;
        if (content?.kind === 'scalar') ({ text, truncated } = await snapshot.textPreview(content, { maxCodeUnits: 64, signal }));
        else if (content) text = (await snapshot.summaryText(handle, { message: true, maxOutputBytes: 4 * 1024 * 1024, signal })).text;
        result.push(text.slice(0, 60) + (text.length > 60 || truncated ? '...' : ''));
    }
    return Object.freeze(result);
}

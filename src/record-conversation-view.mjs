import { readRecordPromptHistory } from './record-prompt-history.mjs';
import { readRecordPromptCharacters } from './record-prompt-characters.mjs';
import { readRecordPromptPreset } from './record-prompt-preset.mjs';
import { countRecordUserTurns, readRecordPromptMacros } from './record-prompt-macros.mjs';
import { readRecordScanMessages, readRecordWorldInfoSources } from './record-world-info-activation.mjs';
import { readRecordSecondStageContext } from './record-second-stage.mjs';
import { prepareRecordSummaryRequest, readRecordSummaryOverview, readRecordSummaryExcerpts } from './record-summaries.mjs';
import { readRecordFavoriteEntries } from './record-favorites.mjs';
import { searchRecordConversations } from './record-search.mjs';
import { readRecordSummaryCoverage } from './record-summary-coverage.mjs';
import { createRecordDisplayReader } from './record-display-reader.mjs';
import { createRecordDisplayReadCache } from './record-display-read-cache.mjs';
import { readRecordDisplayMacros } from './record-display-macros.mjs';
import { prepareRecordWorldInfoLookup } from './record-world-info-lookup.mjs';
import { readRecordMvuSnapshots } from './record-mvu-snapshots.mjs';
import { captureFrontendMessageQuery, readRecordFrontendMessages } from './record-frontend-messages.mjs';

import { captureFrontendVariableReference, readRecordFrontendVariables } from './record-frontend-variables.mjs';

import { captureRecordFrontendReadRpc, readRecordFrontendRpc } from './record-frontend-read-rpc.mjs';
import { readRecordFrontendWriteTarget } from './record-frontend-mvu-write.mjs';

const frontendIdentities = new WeakMap();
const fail = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Conversation view cancelled', 'AbortError'); };
const metadataFields = ['id', 'role', 'stage', 'speaker', 'created', 'createdAt', 'timestamp', 'edited', 'editedAt',
    'activeResponseVersion', 'activeUserVersion', 'swipe_id'];
function positive(value, maximum, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid ' + name);
}

// A render-facing view owns one application read lease. Projections carry raw
// positions and revision identity; they never masquerade as whole conversations.
export function createRecordConversationView(lease, { emptyMvuKeys = [] } = {}) {
    if (!lease?.snapshot || !lease.revision || typeof lease.release !== 'function') throw new TypeError('Application read lease required');
    const { snapshot, revision } = lease, messages = new WeakMap(), versions = new WeakMap();
    const displayCache = createRecordDisplayReadCache(snapshot), displaySnapshot = displayCache.reader;
    const display = createRecordDisplayReader(displaySnapshot), preparedEmpty = new Set(emptyMvuKeys);
    const conversations = new Map();
    let depthCache = null;
    const mvuOptions = (key, options) => ({ ...options, allowEmpty: preparedEmpty.has(key) });
    let closed = false, closing, busy = 0;
    const ensure = signal => { check(signal); if (closed || closing) throw fail('RECORD_CLOSED', 'Conversation view is closed'); };
    async function run(signal, work) { ensure(signal); busy++; try { const result = await work(); ensure(signal); return result; } finally { busy--; } }
    async function conversation(key) {
        if (typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new TypeError('Conversation key required');
        if (conversations.has(key)) return conversations.get(key);
        const all = await snapshot.field(snapshot.root, 'conversations');
        const item = all && await snapshot.field(all, key);
        if (item?.kind !== 'object') throw fail('RECORD_MISSING', 'Conversation not found');
        if (conversations.size >= 32) conversations.delete(conversations.keys().next().value);
        conversations.set(key, item);
        return item;
    }
    async function label(value, field, signal) {
        const handle = value && await snapshot.field(value, field);
        if (!handle) return { handle: undefined, text: '', truncated: false };
        if (handle.kind !== 'scalar') throw fail('RECORD_SNAPSHOT_FORMAT', 'Display label requires normalization');
        // Normalized conversation/card labels are strings. The explicit type
        // error preserves malformed data instead of coercing a huge container.
        return { handle, ...await snapshot.textPreview(handle, { maxCodeUnits: 256, signal }) };
    }
    async function directoryRow(key, handle, signal) {
        const header = await snapshot.readFields(handle, ['id', 'created', 'updated', 'autoPlaceholder', 'titleCustom'], { maxBytes: 8192 });
        const character = await snapshot.field(handle, 'character'), group = await snapshot.field(handle, 'group');
        const history = await snapshot.field(handle, 'messages');
        if (history?.kind !== 'array') throw fail('RECORD_SNAPSHOT_FORMAT', 'Conversation history requires normalization');
        return Object.freeze({ key, handle, revision, header, title: await label(handle, 'title', signal),
            characterName: await label(character?.kind === 'object' ? character : null, 'name', signal),
            characterHandle: character, groupHandle: group, messageCount: await snapshot.arrayLength(history) });
    }
    const readPromptHistory = (key, options = {}) => {
        const captured = { ...options, coverage: { ...options.coverage } };
        return run(captured.signal, async () => {
            const settings = await snapshot.field(snapshot.root, 'settings');
            const data = settings?.kind === 'object' ? (await snapshot.readFields(settings, ['lang', 'contextLength'], { maxBytes: 4096 })).data : {};
            return readRecordPromptHistory(snapshot, await conversation(key), { ...captured,
                lang: captured.lang === undefined ? data.lang : captured.lang,
                limit: captured.limit === undefined ? data.contextLength : captured.limit });
        });
    };
    const readPromptCharacters = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => readRecordPromptCharacters(snapshot, await conversation(key), captured));
    };
    const readPromptPreset = (options = {}) => {
        const captured = { ...options };
        return run(captured.signal, () => readRecordPromptPreset(snapshot, captured));
    };
    const readPromptMacros = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => readRecordPromptMacros(snapshot, await conversation(key), captured));
    };
    const countUserTurns = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => countRecordUserTurns(snapshot, await conversation(key), captured));
    };
    // Settings read by preparePromptAssembly diagnostics and capacity checks.
    const readPromptSettings = ({ maxBytes = 4096, signal } = {}) => run(signal, async () => {
        positive(maxBytes, 1024 * 1024, 'prompt settings budget');
        const settings = await snapshot.field(snapshot.root, 'settings');
        if (settings && settings.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Settings require normalization');
        const value = settings ? await snapshot.readFields(settings, ['contextLength', 'promptContextCapacity', 'maxTokens'], { maxBytes }) : { data: {}, bytesRead: 0 };
        if (value.bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Prompt settings exceed budget');
        return Object.freeze({ ...value.data });
    });
    const readSecondStageSettings = ({ maxBytes = 1024 * 1024, signal } = {}) => run(signal, async () => {
        positive(maxBytes, 64 * 1024 * 1024, 'second-stage settings budget');
        const settings = await snapshot.field(snapshot.root, 'settings');
        if (settings && settings.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Settings require normalization');
        const value = settings ? await snapshot.readFields(settings, ['userName', 'twoStageSystemPrompt', 'twoStageIncludeRecentContext',
            'twoStagePostHistoryInstructions'], { maxBytes }) : { data: {}, bytesRead: 0 };
        return Object.freeze({ ...value.data });
    });
    const prepareSummaryRequest = (key, options = {}) => {
        const captured = { ...options, indices: Array.isArray(options.indices) ? options.indices.slice() : options.indices, coverage: { ...options.coverage } };
        return run(captured.signal, async () => prepareRecordSummaryRequest(snapshot, await conversation(key), captured));
    };
    const readSummaryOverview = (key, options = {}) => {
        const captured = { ...options, coverage: { ...options.coverage } };
        return run(captured.signal, async () => readRecordSummaryOverview(snapshot, await conversation(key), captured));
    };
    // Searches several conversations of this pinned snapshot in the given order.
    const searchMessages = (options = {}) => {
        const captured = { ...options, keys: Array.isArray(options.keys) ? options.keys.slice() : options.keys, hidden: { ...options.hidden } };
        return run(captured.signal, async () => searchRecordConversations(snapshot, captured));
    };
    const readFavoriteEntries = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => readRecordFavoriteEntries(snapshot, await conversation(key), captured));
    };
    const readSummaryExcerpts = (key, indices, options = {}) => {
        const captured = { ...options }, rows = Array.isArray(indices) ? indices.slice() : indices;
        return run(captured.signal, async () => readRecordSummaryExcerpts(snapshot, await conversation(key), rows, captured));
    };
    const readSecondStageContext = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => readRecordSecondStageContext(snapshot, await conversation(key), captured));
    };
    const promptRegexContext = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => display.promptContext(await conversation(key), captured));
    };
    const readWorldInfoSources = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => readRecordWorldInfoSources(snapshot, await conversation(key), captured));
    };
    const readScanMessages = (key, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => readRecordScanMessages(snapshot, await conversation(key), captured));
    };
    const prepareConversationWorldInfoLookup = (key, options = {}) => {
        const captured = { ...options, names: Array.isArray(options.names) ? options.names.slice() : options.names };
        return run(captured.signal, async () => prepareRecordWorldInfoLookup(snapshot, await conversation(key), captured));
    };
    const readSummaryCoverage = (key, options = {}) => {
        const captured = { ...options, excludedIndices: options.excludedIndices?.slice() };
        return run(captured.signal, async () => readRecordSummaryCoverage(snapshot, await conversation(key), captured));
    };
    const conversationInfo = (key, { signal } = {}) => run(signal, async () => directoryRow(key, await conversation(key), signal));
    const directoryPage = ({ offset = 0, limit = 50, signal } = {}) => run(signal, async () => {
        const page = await snapshot.collection('conversations', { orderField: 'conversationOrder', offset, limit }), items = [];
        for (const item of page.items) {
            ensure(signal);
            items.push(await directoryRow(item.key, item.handle, signal));
        }
        return Object.freeze({ offset: page.offset, total: page.total, items: Object.freeze(items), revision });
    });
    async function countVersions(handle, name) {
        const value = await snapshot.field(handle, name);
        if (!value) return { handle: undefined, count: 0 };
        if (value.kind !== 'array') throw fail('RECORD_SNAPSHOT_FORMAT', 'Message versions require normalization');
        return Object.freeze({ handle: value, count: await snapshot.arrayLength(value) });
    }
    // Greeting alternatives; switchGreetingSwipe ignores a non-array value.
    async function countSwipes(handle) {
        const value = await snapshot.field(handle, 'swipes');
        return value?.kind === 'array' ? await snapshot.arrayLength(value) : 0;
    }
    async function body(handle, maximum, signal) {
        let bytesRead = 0; const data = {}, present = [], deferred = [], handles = {};
        for (const name of ['content', 'cot']) {
            ensure(signal); const field = await snapshot.field(handle, name);
            if (!field) continue;
            handles[name] = field;
            // Only string/scalar bodies are automatically read. Other legacy
            // shapes stay explicit handles until business normalization runs.
            if (field.kind !== 'scalar' || await snapshot.scalarBytes(field) > maximum - bytesRead) { deferred.push(name); continue; }
            const selected = await snapshot.readFields(handle, [name], { maxBytes: maximum - bytesRead });
            Object.assign(data, selected.data); present.push(name); bytesRead += selected.bytesRead;
        }
        return Object.freeze({ data, present: Object.freeze(present), deferred: Object.freeze(deferred), handles: Object.freeze(handles), bytesRead });
    }
    const messagePage = ({ conversationKey, before, limit = 50, maxBodyBytes = 4 * 1024 * 1024,
        maxMetadataBytes = 256 * 1024, maxScan = 500, hiddenMessageId, signal } = {}) => run(signal, async () => {
        positive(limit, 200, 'message limit'); positive(maxBodyBytes, 64 * 1024 * 1024, 'body budget');
        positive(maxMetadataBytes, 4 * 1024 * 1024, 'metadata budget'); positive(maxScan, 10000, 'scan limit');
        if (hiddenMessageId !== undefined && typeof hiddenMessageId !== 'string') throw new TypeError('Hidden message ID must be a string');
        const conv = await conversation(conversationKey), history = await snapshot.field(conv, 'messages');
        if (history?.kind !== 'array') throw fail('RECORD_SNAPSHOT_FORMAT', 'Conversation history requires normalization');
        const total = await snapshot.arrayLength(history), end = before === undefined ? total : before;
        if (!Number.isSafeInteger(end) || end < 0 || end > total) throw new RangeError('Invalid message cursor');
        let cursor = end, scanned = 0, bodyBytes = 0, metadataBytes = 0;
        const items = [];
        while (cursor > 0 && items.length < limit && scanned < maxScan) {
            ensure(signal);
            const start = Math.max(0, cursor - Math.min(50, maxScan - scanned));
            const block = await snapshot.arrayPage(history, { offset: start, limit: cursor - start });
            let budgetStopped = false;
            for (let i = block.items.length - 1; i >= 0 && items.length < limit; i--) {
                ensure(signal); const handle = block.items[i], index = start + i;
                if (handle.kind !== 'object') throw fail('RECORD_SNAPSHOT_FORMAT', 'Message requires normalization');
                let metadata;
                try {
                    if (metadataBytes === maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Page metadata budget exhausted');
                    metadata = await snapshot.readFields(handle, metadataFields, { maxBytes: Math.min(16384, maxMetadataBytes - metadataBytes) });
                } catch (error) {
                    // Retry this exact raw index on the next page. A page whose
                    // first row cannot fit fails instead of looping forever.
                    if (error.code !== 'RECORD_READ_BUDGET' || !scanned) throw error;
                    budgetStopped = true; break;
                }
                cursor = index; scanned++; metadataBytes += metadata.bytesRead;
                if (metadata.data.role === 'system' || hiddenMessageId && metadata.data.id === hiddenMessageId) continue;
                const projection = await body(handle, maxBodyBytes - bodyBytes, signal); bodyBytes += projection.bytesRead;
                const item = Object.freeze({ index, handle, revision, metadata, body: projection,
                    responseVersions: await countVersions(handle, 'responseVersions'), userVersions: await countVersions(handle, 'userVersions'), swipes: await countSwipes(handle),
                    attachmentsHandle: await snapshot.field(handle, 'attachments'), usageHandle: await snapshot.field(handle, 'usage') });
                messages.set(item, { conversationKey, index, handle }); items.push(item);
            }
            if (budgetStopped) break;
        }
        return Object.freeze({ conversationKey, revision, total, before: end, nextBefore: cursor, hasEarlier: cursor > 0,
            scanned, bodyBytes, metadataBytes, items: Object.freeze(items.reverse()) });
    });
    const versionPage = (message, { kind = 'response', offset = 0, limit = 50, signal } = {}) => run(signal, async () => {
        const entry = messages.get(message);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
        if (!['response', 'user'].includes(kind)) throw new TypeError('Invalid version kind');
        if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid version offset');
        positive(limit, 200, 'version limit');
        const source = kind === 'response' ? message.responseVersions : message.userVersions;
        if (!source.handle) return Object.freeze({ offset, total: 0, items: Object.freeze([]), revision });
        const page = await snapshot.arrayPage(source.handle, { offset, limit }), items = [];
        for (let i = 0; i < page.items.length; i++) {
            ensure(signal); const handle = page.items[i];
            if (handle.kind !== 'object') throw fail('RECORD_SNAPSHOT_FORMAT', 'Version requires normalization');
            const metadata = await snapshot.readFields(handle, ['id', 'created', 'createdAt', 'timestamp'], { maxBytes: 8192 });
            const contentHandle = kind === 'response' ? await snapshot.field(handle, 'message') : handle;
            if (contentHandle?.kind !== 'object') throw fail('RECORD_SNAPSHOT_FORMAT', 'Version message requires normalization');
            const item = Object.freeze({ index: offset + i, handle, contentHandle, metadata, revision });
            versions.set(item, { ...entry, handle: contentHandle }); items.push(item);
        }
        return Object.freeze({ offset, total: page.total, items: Object.freeze(items), revision });
    });
    const readBody = (item, { maxBytes = 8 * 1024 * 1024, fields = ['content', 'cot'], signal } = {}) => run(signal, async () => {
        positive(maxBytes, 256 * 1024 * 1024, 'body budget');
        if (!Array.isArray(fields) || !fields.length || fields.some(field => !['content', 'cot'].includes(field))) throw new TypeError('Invalid body fields');
        const entry = messages.get(item) || versions.get(item);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Row belongs to another view');
        // Explicit full selection fails on overflow; it must not silently give
        // an editor a preview that can overwrite the original full content.
        return snapshot.readFields(entry.handle, fields, { maxBytes });
    });
    const readAttachments = (item, { maxBytes = 8 * 1024 * 1024, maxItems = 200, signal } = {}) => run(signal, async () => {
        positive(maxBytes, 64 * 1024 * 1024, 'attachment budget'); positive(maxItems, 1000, 'attachment count');
        if (!messages.has(item)) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
        const handle = item.attachmentsHandle;
        if (!handle || handle.kind === 'scalar') return Object.freeze({ attachments: Object.freeze([]), bytesRead: 0 });
        if (handle.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Attachments require normalization');
        const total = await snapshot.arrayLength(handle);
        if (total > maxItems) throw fail('RECORD_READ_BUDGET', 'Message attachment count exceeds budget');
        const attachments = []; let bytesRead = 0;
        async function field(target, name) {
            ensure(signal);
            if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Message attachments exceed budget');
            const result = await snapshot.readFields(target, [name], { maxBytes: maxBytes - bytesRead });
            bytesRead += result.bytesRead;
            const value = result.data[name];
            if (value != null && typeof value !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Attachment field requires normalized text');
            return value;
        }
        for (let offset = 0; offset < total; offset += 100) {
            for (const attachment of (await snapshot.arrayPage(handle, { offset, limit: Math.min(100, total - offset) })).items) {
                ensure(signal); if (attachment.kind !== 'object') continue;
                if (await field(attachment, 'type') !== 'image') continue;
                const dataUrl = await field(attachment, 'dataUrl');
                const url = dataUrl ? undefined : await field(attachment, 'url');
                if (!dataUrl && !url) continue;
                const source = await field(attachment, 'source');
                const name = source === 'comfyui' ? undefined : await field(attachment, 'name');
                const promptHandle = await snapshot.field(attachment, 'prompt');
                let prompt = '';
                if (promptHandle) {
                    if (promptHandle.kind !== 'scalar') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Attachment prompt requires normalized text');
                    if (await snapshot.scalarBytes(promptHandle) <= 1024) prompt = (await field(attachment, 'prompt') || '').slice(0, 180);
                    else {
                        const preview = await snapshot.textPreview(promptHandle, { maxCodeUnits: 181, signal });
                        prompt = preview.text.slice(0, 180);
                        bytesRead += new TextEncoder().encode(prompt).byteLength;
                        if (bytesRead > maxBytes) throw fail('RECORD_READ_BUDGET', 'Attachment captions exceed budget');
                    }
                }
                attachments.push(Object.freeze({ type: 'image', dataUrl, url, source, name, prompt }));
            }
        }
        return Object.freeze({ attachments: Object.freeze(attachments), bytesRead });
    });
    const previewBody = (item, { field = 'content', maxCodeUnits = 4096, signal } = {}) => run(signal, async () => {
        if (!['content', 'cot'].includes(field)) throw new TypeError('Invalid body field');
        const entry = messages.get(item) || versions.get(item);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Row belongs to another view');
        const handle = await snapshot.field(entry.handle, field);
        return handle ? { present: true, ...await snapshot.textPreview(handle, { maxCodeUnits, signal }) } : { present: false };
    });
    const displayContext = (item, options = {}) => run(options.signal, async () => {
        const entry = messages.get(item) || versions.get(item);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
        return display.context(await conversation(entry.conversationKey), entry.handle, options);
    });
    const readMacroContext = (item, options = {}) => run(options.signal, async () => {
        const entry = messages.get(item) || versions.get(item);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
        const historical = !!(options.normalizeData && options.applyContent);
        const data = await readRecordDisplayMacros(displaySnapshot, await conversation(entry.conversationKey), { ...options, includeMvuCurrent: !historical });
        if (historical && data.hasMvu) {
            // Preview the selected historical body, never the current final state.
            const history = await snapshot.field(await conversation(entry.conversationKey), 'messages');
            const previewSnapshot = { ...snapshot, arrayPage: async (handle, request) => {
                const page = await snapshot.arrayPage(handle, request);
                if (handle !== history) return page;
                return { ...page, items: page.items.map((value, i) => request.offset + i === entry.index ? entry.handle : value) };
            }, field: async (handle, key) => handle === previewConversation && key === 'messages' ? history : snapshot.field(handle, key) };
            const previewConversation = await conversation(entry.conversationKey);
            const states = await readRecordMvuSnapshots(previewSnapshot, previewConversation, mvuOptions(entry.conversationKey,
                { ...options, indices: [entry.index], includeCurrent: false }));
            return Object.freeze({ ...data, mvuData: states.states[0].data });
        }
        return data;
    });
    const prepareWorldInfoLookup = (item, options = {}) => run(options.signal, async () => {
        const entry = messages.get(item) || versions.get(item);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
        return prepareRecordWorldInfoLookup(snapshot, await conversation(entry.conversationKey), options);
    });
    const readFrontendRpc = (identity, options = {}) => {
        const captured = captureRecordFrontendReadRpc(options);
        return run(captured.signal, async () => {
            const row = await resolveFrontendIdentity(identity, { signal: captured.signal });
            const entry = messages.get(row);
            const result = await readRecordFrontendRpc(snapshot, await conversation(entry.conversationKey), entry.index, identity, {
                ...captured, messages: { ...captured.messages, mvu: mvuOptions(entry.conversationKey, captured.messages.mvu) },
                variables: { ...captured.variables, mvu: mvuOptions(entry.conversationKey, captured.variables.mvu) }
            });
            return Object.freeze({ ...result, revision, conversationKey: entry.conversationKey });
        });
    };
    const readFrontendVariables = (item, options = {}, resolveIdentity = false) => {
        const captured = { ...options, reference: captureFrontendVariableReference(options.messageRef), mvu: { ...options.mvu } };
        return run(captured.signal, async () => {
            const target = resolveIdentity ? await resolveFrontendIdentity(item, { signal: captured.signal }) : item;
            const entry = messages.get(target);
            if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
            const result = await readRecordFrontendVariables(snapshot, await conversation(entry.conversationKey), entry.index, { ...captured, mvu: mvuOptions(entry.conversationKey, captured.mvu) });
            return Object.freeze({ ...result, revision, conversationKey: entry.conversationKey });
        });
    };
    const readFrontendVariablesForIdentity = (identity, options) => readFrontendVariables(identity, options, true);
    const readFrontendBootstrapVariables = (identity, options) => readFrontendVariables(identity, { ...options, messageRef: undefined, bootstrap: true }, true);
    const resolveFrontendIdentity = (identity, { signal } = {}) => run(signal, async () => {
        const saved = frontendIdentities.get(identity);
        if (!saved) throw fail('RECORD_FOREIGN_HANDLE', 'Frontend identity was not issued by a record view');
        const head = snapshot.head;
        if (saved.head.generationId !== head.generationId || saved.head.commitId !== head.commitId || saved.head.revision !== head.revision) {
            throw fail('RECORD_STALE_VIEW', 'Refresh the frame after the stored snapshot changes');
        }
        const conv = await conversation(saved.conversationKey), history = await snapshot.field(conv, 'messages');
        if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
        const handle = (await snapshot.arrayPage(history, { offset: saved.index, limit: 1 })).items[0];
        if (handle?.kind !== 'object') throw fail('RECORD_MISSING', 'Frontend message not found');
        const metadata = await snapshot.readFields(handle, metadataFields, { maxBytes: 16384 });
        const item = Object.freeze({ index: saved.index, handle, revision, metadata, body: await body(handle, 0, signal),
            responseVersions: await countVersions(handle, 'responseVersions'), userVersions: await countVersions(handle, 'userVersions'), swipes: await countSwipes(handle),
            attachmentsHandle: await snapshot.field(handle, 'attachments'), usageHandle: await snapshot.field(handle, 'usage') });
        messages.set(item, { conversationKey: saved.conversationKey, index: saved.index, handle });
        return item;
    });
    const readFrontendWriteTarget = (identity, options = {}) => {
        const captured = { ...options };
        return run(captured.signal, async () => {
            const row = await resolveFrontendIdentity(identity, { signal: captured.signal }), entry = messages.get(row);
            const target = await readRecordFrontendWriteTarget(snapshot, await conversation(entry.conversationKey), entry.index, captured);
            return Object.freeze({ ...target, conversationKey: entry.conversationKey, revision });
        });
    };
    const messageAt = ({ conversationKey, index, maxBodyBytes = 0, signal } = {}) => run(signal, async () => {
        if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 0 || maxBodyBytes > 64 * 1024 * 1024) throw new RangeError('Invalid message position or budget');
        const history = await snapshot.field(await conversation(conversationKey), 'messages');
        if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
        const handle = (await snapshot.arrayPage(history, { offset: index, limit: 1 })).items[0];
        if (handle?.kind !== 'object') throw fail('RECORD_MISSING', 'Message not found');
        const metadata = await snapshot.readFields(handle, metadataFields, { maxBytes: 16384 });
        const item = Object.freeze({ index, handle, revision, metadata, body: await body(handle, maxBodyBytes, signal),
            responseVersions: await countVersions(handle, 'responseVersions'), userVersions: await countVersions(handle, 'userVersions'), swipes: await countSwipes(handle),
            attachmentsHandle: await snapshot.field(handle, 'attachments'), usageHandle: await snapshot.field(handle, 'usage') });
        messages.set(item, { conversationKey, index, handle }); return item;
    });
    const readFrontendMessages = (item, options = {}) => {
        const captured = { ...options, query: captureFrontendMessageQuery(options.query), mvu: { ...options.mvu } };
        return run(captured.signal, async () => {
            const entry = messages.get(item);
            if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
            const result = await readRecordFrontendMessages(snapshot, await conversation(entry.conversationKey), { ...captured, mvu: mvuOptions(entry.conversationKey, captured.mvu) });
            return Object.freeze({ ...result, revision, conversationKey: entry.conversationKey });
        });
    };
    const readMvuSnapshots = (item, options = {}) => {
        const captured = { ...options, indices: Array.isArray(options.indices) ? options.indices.slice() : options.indices };
        return run(captured.signal, async () => {
            const entry = messages.get(item);
            if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
            const result = await readRecordMvuSnapshots(snapshot, await conversation(entry.conversationKey), mvuOptions(entry.conversationKey, captured));
            return Object.freeze({ ...result, revision, conversationKey: entry.conversationKey });
        });
    };
    const readRegexDepth = (item, { maxScan = 10000, maxBytes = 256 * 1024, signal } = {}) => run(signal, async () => {
        const entry = messages.get(item) || versions.get(item);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
        positive(maxScan, 1000000, 'depth scan limit'); positive(maxBytes, 64 * 1024 * 1024, 'depth read budget');
        const history = await snapshot.field(await conversation(entry.conversationKey), 'messages');
        const total = await snapshot.arrayLength(history), scanned = total - entry.index;
        if (scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Regex depth scan limit exceeded');
        // The selected historical version can have a different role from its
        // active message. Validate/read that role separately from the suffix.
        const selected = await snapshot.readFields(entry.handle, ['role'], { maxBytes });
        ensure(signal);
        if (typeof selected.data.role !== 'string' || !['user', 'assistant'].includes(selected.data.role.toLowerCase())) {
            throw fail('RECORD_NORMALIZATION_REQUIRED', 'Regex depth requires a user or assistant message');
        }
        if (!depthCache || depthCache.key !== entry.conversationKey) {
            depthCache = { key: entry.conversationKey, start: total, values: new Map([[total, { depth: 0, bytes: 0 }]]) };
        }
        const cache = depthCache, wanted = entry.index + 1;
        let suffix = cache.values.get(wanted);
        if (!suffix) {
            let end = cache.start, value = cache.values.get(end);
            while (end > wanted) {
                ensure(signal);
                const start = Math.max(wanted, end - 200);
                const block = await snapshot.arrayPage(history, { offset: start, limit: end - start });
                for (let i = block.items.length - 1; i >= 0; i--) {
                    ensure(signal);
                    if (block.items[i].kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message requires normalization');
                    const remaining = maxBytes - selected.bytesRead - value.bytes;
                    if (remaining < 1) throw fail('RECORD_READ_BUDGET', 'Regex depth exceeds read budget');
                    const role = await snapshot.readFields(block.items[i], ['role'], { maxBytes: remaining });
                    if (typeof role.data.role !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message role requires normalization');
                    value = { depth: value.depth + (['user', 'assistant'].includes(role.data.role.toLowerCase()) ? 1 : 0), bytes: value.bytes + role.bytesRead };
                    // Retain only a bounded suffix, never message bodies. A wider
                    // explicit request still works but does not grow the cache.
                    if (total - (start + i) <= 10000) { cache.values.set(start + i, value); cache.start = start + i; }
                }
                end = start;
                if (end > wanted) await new Promise(resolve => setTimeout(resolve, 0));
            }
            suffix = value;
        }
        ensure(signal);
        const bytesRead = selected.bytesRead + suffix.bytes;
        // Cache hits obey the same logical scan/byte budget as a cold read.
        if (bytesRead > maxBytes) throw fail('RECORD_READ_BUDGET', 'Regex depth exceeds read budget');
        return Object.freeze({ depth: suffix.depth, scanned, bytesRead });
    });
    const readAvatar = (context, options = {}) => run(options.signal, () => display.avatar(context, options));
    const readRegex = (context, options = {}) => run(options.signal, () => display.regex(context, options));
    const readMessageTagScripts = (context, options = {}) => run(options.signal, () => display.messageTagScripts(context, options));
    const readFrontendIdentity = (item, { maxBytes = 16384, signal } = {}) => run(signal, async () => {
        positive(maxBytes, 1024 * 1024, 'frontend identity budget');
        const entry = messages.get(item);
        if (!entry) throw fail('RECORD_FOREIGN_HANDLE', 'Message belongs to another view');
        const header = await snapshot.readFields(entry.handle, ['id', 'messageId'], { maxBytes });
        if (header.bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Frontend identity budget exceeded');
        const conv = await snapshot.readFields(await conversation(entry.conversationKey), ['id'], { maxBytes: maxBytes - header.bytesRead });
        const raw = header.data.id || header.data.messageId;
        const messageDomId = String(raw == null || raw === '' ? entry.index : raw).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'message';
        const identity = Object.freeze({ conversationKey: entry.conversationKey, conversationId: conv.data.id || '', messageDomId,
            messageId: header.data.id, legacyMessageId: header.data.messageId, index: entry.index, revision,
            bytesRead: header.bytesRead + conv.bytesRead });
        frontendIdentities.set(identity, { head: snapshot.head, conversationKey: entry.conversationKey, index: entry.index });
        return identity;
    });
    const readFrontendUrls = (context, options = {}) => run(options.signal, () => display.frontendUrls(context, options));
    const readFrontendScripts = (context, options = {}) => run(options.signal, () => display.frontendScripts(context, options));
    return Object.freeze({ revision, directoryPage, conversationInfo, readSummaryCoverage, readPromptHistory, readPromptCharacters, readPromptPreset, readPromptMacros, countUserTurns, readWorldInfoSources, readScanMessages, promptRegexContext, readPromptSettings, readSecondStageSettings, readSecondStageContext, prepareSummaryRequest, readSummaryOverview, readSummaryExcerpts, readFavoriteEntries, searchMessages, prepareConversationWorldInfoLookup, messagePage, messageAt, versionPage, readBody, readAttachments, previewBody, displayContext, readMacroContext, readMvuSnapshots, prepareWorldInfoLookup, readRegexDepth, readAvatar, readRegex, readMessageTagScripts, readFrontendScripts, readFrontendIdentity, readFrontendUrls, readFrontendMessages, readFrontendVariables, readFrontendVariablesForIdentity, resolveFrontendIdentity, readFrontendWriteTarget, readFrontendRpc, readFrontendBootstrapVariables,
        release() {
            if (closing) return closing;
            if (closed) return Promise.resolve();
            if (busy) throw fail('RECORD_BUSY', 'Finish view reads before releasing');
            closing = lease.release().then(() => { closed = true; displayCache.clear(); conversations.clear(); depthCache = null; }).finally(() => { closing = null; });
            return closing;
        }
    });
}

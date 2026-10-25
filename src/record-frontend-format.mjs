import { createRecordDisplayReader } from './record-display-reader.mjs';
import { frontendRecordDomId } from './record-frontend-variables.mjs';
import { readRecordDisplayMacros } from './record-display-macros.mjs';
import { prepareRecordWorldInfoLookup } from './record-world-info-lookup.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });

export async function readRecordFrontendFormat(snapshot, conversation, identity, options) {
    const { signal, format = {} } = options;
    const { maxScan = 10000, maxMetadataBytes = 2 * 1024 * 1024 } = format;
    if (!Number.isSafeInteger(maxScan) || maxScan < 1 || maxScan > 1000000 ||
        !Number.isSafeInteger(maxMetadataBytes) || maxMetadataBytes < 1 || maxMetadataBytes > 64 * 1024 * 1024) throw new RangeError('Invalid format metadata budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Format RPC cancelled', 'AbortError'); };
    check();
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    const count = await snapshot.arrayLength(history);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Format message scan limit exceeded');
    let bytes = 0, matched = false, isEdit = false, depth = 0, chatCount = 0, matchedChat = false;
    for (let offset = 0; offset < count; offset += 200) {
        const page = await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) });
        for (let i = 0; i < page.items.length; i++) {
            check(); const handle = page.items[i];
            if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message requires normalization');
            if (bytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Format metadata budget exceeded');
            const fields = await snapshot.readFields(handle, matched ? ['role'] : ['id', 'messageId', 'role', 'editedAt'], { maxBytes: Math.min(16384, maxMetadataBytes - bytes) });
            bytes += fields.bytesRead; const row = fields.data;
            if (['id', 'messageId', 'role'].some(key => row[key] != null && !['string', 'number', 'boolean'].includes(typeof row[key]))) {
                throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message metadata requires normalization');
            }
            const chat = ['user', 'assistant'].includes(String(row.role || '').toLowerCase());
            if (chat) { chatCount++; if (matchedChat) depth++; }
            if (!matched && (String(row.id || row.messageId || '') === identity.messageDomId || frontendRecordDomId(row, offset + i) === identity.messageDomId)) {
                matched = true; matchedChat = chat; isEdit = !!row.editedAt;
            }
        }
    }
    if (!matched) throw fail('RECORD_MISSING', 'Frame message not found');
    // A system-message ID collision makes the old depth scan count all chat rows.
    if (!matchedChat) depth = chatCount;
    const reader = createRecordDisplayReader(snapshot), display = await reader.frontendContext(conversation, { ...format.context, signal });
    const context = { depth, isEdit, processingPhase: 'display', forPrompt: false, sourcePlacement: 'AI_OUTPUT' };
    const rules = await reader.regex(display, { ...format.regex, signal, forPrompt: false,
        includeScript: script => options.includeFormatScript(script, context) });
    let active, sources;
    async function prepareMacros() {
        const header = await snapshot.readFields(snapshot.root, ['activeConvId'], { maxBytes: 8192 }), key = header.data.activeConvId;
        if (key != null && typeof key !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Active conversation key requires normalization');
        const all = await snapshot.field(snapshot.root, 'conversations');
        active = key != null && all?.kind === 'object' ? await snapshot.field(all, key) : null;
        if (active && active.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Active conversation requires normalization');
        sources = await readRecordDisplayMacros(snapshot, active, { ...options.macros, signal });
        return { sources, hasActiveConversation: !!active };
    }
    const result = await options.formatDisplayedMessage({ text: options.text, context, scripts: rules.scripts,
        characterName: display.character.header.data.name || 'Assistant', userName: String(display.settings.data.userName || 'User'),
        format, signal, promptSeed: options.promptSeed, rewriteReplacement: options.rewriteFormatReplacement,
        prepareMacros, prepareWidgets: () => reader.messageTagScripts(display, { ...format.widgets, signal }),
        prepareWorldInfoLookup: names => prepareRecordWorldInfoLookup(snapshot, active, { ...options.worldInfo, names, signal }) });
    check(); if (typeof result !== 'string') throw new TypeError('Format interpreter must return text');
    return result;
}

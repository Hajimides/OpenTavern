import { captureFrontendMessageQuery, selectRecordFrontendMessages, readRecordFrontendMessages } from './record-frontend-messages.mjs';
import { captureFrontendVariableReference, readRecordFrontendVariables } from './record-frontend-variables.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const methods = new Set(['getChatMessages', 'getCurrentMessageId', 'getLastMessageId', 'getLastMessageIndex', 'getCharacter', 'getTheme', 'getVariables', 'getContext']);

export function captureRecordFrontendReadRpc(options) {
    const { method, argument, theme } = options;
    if (!methods.has(method)) throw fail('RECORD_RPC_UNSUPPORTED', 'Record read RPC method is not implemented');
    const query = captureFrontendMessageQuery(method === 'getChatMessages' ? argument : method === 'getLastMessageId' ? 1 : undefined);
    const reference = method === 'getVariables' ? captureFrontendVariableReference(argument) : undefined;
    return { ...options, method, query, reference, theme: method === 'getTheme' ? { bodyClass: theme?.bodyClass, language: theme?.language } : undefined,
        messages: { ...options.messages, mvu: { ...options.messages?.mvu } }, variables: { ...options.variables, mvu: { ...options.variables?.mvu } } };
}

// Only persisted fields required by each RPC are read. In particular getContext
// uses conv.character (not a historical speaker card), and never reads its avatar
// or description. This is a projection, never a fake legacy conversation.
async function context(snapshot, conversation, fullCharacter, maximum, signal) {
    let bytesRead = 0;
    const fields = async (handle, names) => {
        if (signal?.aborted) throw new DOMException('RPC context cancelled', 'AbortError');
        if (bytesRead >= maximum) throw fail('RECORD_READ_BUDGET', 'Frontend context read budget exceeded');
        const result = await snapshot.readFields(handle, names, { maxBytes: maximum - bytesRead });
        bytesRead += result.bytesRead; return result.data;
    };
    const header = await fields(conversation, ['id']), handle = await snapshot.field(conversation, 'character');
    const names = fullCharacter ? ['name', 'avatar', 'description'] : ['name'];
    let character = null;
    if (handle) {
        if (handle.kind === 'object') {
            const values = await fields(handle, names);
            character = Object.fromEntries(names.map(name => [name, values[name] || '']));
        } else if (handle.kind === 'array' || (await fields(conversation, ['character'])).character) {
            character = Object.fromEntries(names.map(name => [name, '']));
        }
    }
    return { chatId: header.id || '', character, bytesRead };
}

export async function readRecordFrontendRpc(snapshot, conversation, sourceIndex, identity, options) {
    const { method, query, reference, normalizeData, applyContent, theme, signal,
        maxContextBytes = 4 * 1024 * 1024, maxOutputBytes = 16 * 1024 * 1024 } = options;
    for (const limit of [maxContextBytes, maxOutputBytes]) if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64 * 1024 * 1024) throw new RangeError('Invalid frontend RPC budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Frontend RPC cancelled', 'AbortError'); };
    check(); let result;
    const readMessages = () => readRecordFrontendMessages(snapshot, conversation, { ...options.messages, query, normalizeData, applyContent, signal });
    switch (method) {
        case 'getCurrentMessageId': result = identity.messageDomId; break;
        case 'getTheme':
            if (typeof theme?.bodyClass !== 'string' || typeof theme?.language !== 'string') throw new TypeError('Captured host theme required');
            result = theme; break;
        case 'getChatMessages': result = (await readMessages()).messages; break;
        case 'getLastMessageId':
        case 'getLastMessageIndex': {
            const { selected } = await selectRecordFrontendMessages(snapshot, conversation, { ...options.messages, query, signal });
            const last = selected.at(-1);
            result = method === 'getLastMessageId' ? (last ? last.id || last.messageId || '0' : null) : (selected.length ? selected.length - 1 : 0);
            break;
        }
        case 'getCharacter': result = (await context(snapshot, conversation, true, maxContextBytes, signal)).character; break;
        case 'getVariables': result = (await readRecordFrontendVariables(snapshot, conversation, sourceIndex, { ...options.variables,
            reference, normalizeData, applyContent, signal })).data; break;
        case 'getContext': {
            const ctx = await context(snapshot, conversation, false, maxContextBytes, signal);
            result = { chatId: ctx.chatId, character: ctx.character, chat: (await readMessages()).messages }; break;
        }
        default: throw fail('RECORD_RPC_UNSUPPORTED', 'Record read RPC method is not implemented');
    }
    // Enforce one final budget including character/context wrapper fields.
    const decoder = new TextDecoder(), pieces = []; let outputBytes = 0;
    for await (const chunk of createFullBackupByteStream(result, { signal, chunkBytes: 4096 })) {
        outputBytes += chunk.byteLength;
        if (outputBytes > maxOutputBytes) throw fail('RECORD_READ_BUDGET', 'Frontend RPC output budget exceeded');
        pieces.push(decoder.decode(chunk, { stream: true }));
    }
    check(); pieces.push(decoder.decode());
    return Object.freeze({ result: JSON.parse(pieces.join('')), outputBytes });
}

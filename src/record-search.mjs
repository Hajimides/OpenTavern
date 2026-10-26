const fail = (code, message) => Object.assign(new Error(message), { code });
const unsafe = key => typeof key !== 'string' || !key || ['__proto__', 'prototype', 'constructor'].includes(key);

// getMessageSearchText on a message's content value.
function searchText(value) {
    return String(value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// buildMessageSearchPreview.
function preview(text, query) {
    const raw = String(text || ''), q = String(query || '');
    if (!raw) return '';
    let idx = q ? raw.toLowerCase().indexOf(q.toLowerCase()) : 0;
    if (idx < 0) idx = 0;
    const radius = 42, start = Math.max(0, idx - radius);
    const end = Math.min(raw.length, Math.max(idx + Math.max(q.length, 1) + radius, start + 72));
    let snippet = raw.slice(start, end);
    if (start > 0) snippet = '…' + snippet;
    if (end < raw.length) snippet += '…';
    if (snippet.length > 110) snippet = snippet.slice(0, 110) + '…';
    return snippet;
}

// collectMessageSearchResults over stored conversations in the given order:
// searchConversationBubbles for each, stopping at maxResults. hidden maps a
// conversation key to its _continueHideMsgId. Sender and titles come from the
// page's conversation shells.
export async function searchRecordConversations(snapshot, { keys, query, hidden = {}, maxResults = 80, maxScan = 1000000,
    maxTextBytes = 512 * 1024 * 1024, signal } = {}) {
    if (!Array.isArray(keys) || keys.some(unsafe)) throw new TypeError('Conversation keys required');
    const q = String(query || '').replace(/\s+/g, ' ').trim();
    const results = [];
    if (!q) return Object.freeze(results);
    const needle = q.toLowerCase(), collection = await snapshot.field(snapshot.root, 'conversations');
    let scanned = 0, textBytes = 0;
    for (const key of keys) {
        const conv = collection && await snapshot.field(collection, key);
        if (conv?.kind !== 'object') continue;
        const history = await snapshot.field(conv, 'messages');
        if (history?.kind !== 'array') continue;
        const count = await snapshot.arrayLength(history), hide = hidden[key] ? String(hidden[key]) : '';
        let bubbleNo = 0;
        for (let offset = 0; offset < count; offset += 200) {
            const page = (await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) })).items;
            for (let i = 0; i < page.length; i++) {
                if (signal?.aborted) throw new DOMException('Message search cancelled', 'AbortError');
                if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Message search scan limit exceeded');
                if (page[i].kind !== 'object') continue;
                const header = (await snapshot.readFields(page[i], ['id', 'messageId', 'role', 'speaker'], { maxBytes: 16384 })).data;
                if (header.role === 'system' || (hide && header.id && header.id === hide)) continue;
                bubbleNo += 1;
                const content = await snapshot.field(page[i], 'content');
                let value = '';
                if (content) {
                    if (textBytes >= maxTextBytes) throw fail('RECORD_READ_BUDGET', 'Message search text budget exceeded');
                    const read = await snapshot.readWithStats(content, { maxBytes: maxTextBytes - textBytes });
                    textBytes += read.bytesRead; value = read.value;
                }
                const text = searchText(value);
                if (!text) continue;
                const matchIndex = text.toLowerCase().indexOf(needle);
                if (matchIndex < 0) continue;
                const messageId = header.id || header.messageId || '';
                results.push(Object.freeze({ convKey: key, index: offset + i, bubbleNo, role: header.role, speaker: header.speaker || null,
                    messageId: messageId ? String(messageId) : '', preview: preview(text, q), matchIndex }));
                if (results.length >= maxResults) return Object.freeze(results);
            }
        }
    }
    return Object.freeze(results);
}

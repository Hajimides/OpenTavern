const fail = (code, message) => Object.assign(new Error(message), { code });

// getFavoritePreviewText on a message's content value.
function previewText(value) {
    let raw = String(value || '');
    raw = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (raw.length > 96) raw = raw.slice(0, 96) + '…';
    return raw;
}

// listConversationFavoriteEntries for a stored conversation, without pruning:
// record planners keep favoriteMessageIds in step with the history. Only the
// favorited messages' contents are read; preview is '' for empty text.
export async function readRecordFavoriteEntries(snapshot, conversation, { maxScan = 100000, maxPreviewBytes = 16 * 1024 * 1024, signal } = {}) {
    const check = () => { if (signal?.aborted) throw new DOMException('Favorite entries cancelled', 'AbortError'); };
    const favorites = await snapshot.field(conversation, 'favoriteMessageIds');
    const wanted = new Set();
    if (favorites?.kind === 'array') for (const id of await snapshot.read(favorites, { maxBytes: 4 * 1024 * 1024 })) { const key = String(id || ''); if (key) wanted.add(key); }
    const history = await snapshot.field(conversation, 'messages'), entries = [];
    if (!wanted.size || history?.kind !== 'array') return Object.freeze(entries);
    const count = await snapshot.arrayLength(history);
    if (count > maxScan) throw fail('RECORD_READ_BUDGET', 'Favorite scan limit exceeded');
    let bubbleNo = 0, previewBytes = 0;
    for (let offset = 0; offset < count; offset += 200) {
        const page = (await snapshot.arrayPage(history, { offset, limit: Math.min(200, count - offset) })).items;
        for (let i = 0; i < page.length; i++) {
            check();
            if (page[i].kind !== 'object') continue;
            const header = (await snapshot.readFields(page[i], ['id', 'role', 'speaker'], { maxBytes: 16384 })).data;
            if (header.role === 'system') continue;
            bubbleNo += 1;
            const index = offset + i, id = header.id ? String(header.id) : String(index);
            if (!wanted.has(id)) continue;
            const content = await snapshot.field(page[i], 'content');
            let value = '';
            if (content) {
                if (previewBytes >= maxPreviewBytes) throw fail('RECORD_READ_BUDGET', 'Favorite preview budget exceeded');
                const read = await snapshot.readWithStats(content, { maxBytes: maxPreviewBytes - previewBytes });
                previewBytes += read.bytesRead; value = read.value;
            }
            entries.push(Object.freeze({ id, index, bubbleNo, role: header.role, speaker: header.speaker || null, preview: previewText(value) }));
        }
    }
    return Object.freeze(entries);
}

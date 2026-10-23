// Shared by the current page and the asynchronous record directory. Rendering
// consumes display rows only; no message arrays or whole character cards needed.
export function renderConversationDirectoryRows(rows, { activeId, escapeHtml, icon, labels } = {}) {
    if (!Array.isArray(rows) || typeof escapeHtml !== 'function' || typeof icon !== 'function' || !labels) throw new TypeError('Directory rendering dependencies required');
    const display = value => value && typeof value === 'object' && typeof value.text === 'string'
        ? value.text + (value.truncated ? '…' : '') : value || '';
    let html = '';
    for (const row of rows) {
        const id = row.key ?? row.id, safeId = escapeHtml(id), charName = display(row.characterName ?? row.charName);
        const title = display(row.title) || (charName ? labels.chatWith + charName : labels.newChat);
        const date = row.date ?? new Date(row.header?.data.updated || row.header?.data.created).toLocaleDateString();
        html += '<div class="conv-item group flex items-center gap-2.5 px-3 py-2.5 rounded-xl cursor-pointer ' + (id === activeId ? 'active' : '') + '" data-conv-id="' + safeId + '">';
        html += '<div class="flex-1 min-w-0" data-conv-id="' + safeId + '">';
        html += '<p class="text-xs font-medium text-zinc-300 truncate" title="' + escapeHtml(title) + '">' + escapeHtml(title) + '</p>';
        html += '<p class="text-[10px] text-zinc-500 truncate">' + escapeHtml(charName || labels.noCharacter) + ' &middot; ' + escapeHtml(date) + '</p>';
        html += '</div>';
        html += '<button class="conv-rename-btn flex-shrink-0 w-5 h-5 rounded-lg flex items-center justify-center text-zinc-500 hover:text-amber-300 hover:bg-amber-500/10 transition-all text-[11px] opacity-0 group-hover:opacity-100" data-rename-id="' + safeId + '" title="' + escapeHtml(labels.rename) + '" aria-label="' + escapeHtml(labels.rename) + '">' + icon('edit', 13) + '</button>';
        html += '<button class="conv-export-btn flex-shrink-0 w-5 h-5 rounded-lg flex items-center justify-center text-zinc-600 hover:text-emerald-400 hover:bg-emerald-500/10 transition-all text-[10px] opacity-0 group-hover:opacity-100" data-exp-id="' + safeId + '" title="' + escapeHtml(labels.export) + '" aria-label="' + escapeHtml(labels.export) + '">' + icon('download', 13) + '</button>';
        html += '<button class="conv-delete-btn flex-shrink-0 w-5 h-5 rounded-lg flex items-center justify-center text-zinc-600 hover:text-red-400 hover:bg-red-500/10 transition-all text-xs opacity-0 group-hover:opacity-100" data-del-id="' + safeId + '" title="' + escapeHtml(labels.delete) + '" aria-label="' + escapeHtml(labels.delete) + '"><svg class="ot-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><use href="#ot-i-x"/></svg></button>';
        html += '</div>';
    }
    return html;
}

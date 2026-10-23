// Display-only HTML assembly. Body/header/action fragments are produced by the
// host's existing formatting/sanitization pipeline, never by stored raw text.
// This function does not inspect or normalize a conversation or message history.
export function renderConversationMessageRow({ index, id, isUser, headerHtml = '', cotHtml = '',
    bubbleHtml = '', actionsHtml = '', metaHtml = '' }, { escapeHtml } = {}) {
    if (!Number.isSafeInteger(index) || index < 0 || typeof isUser !== 'boolean' || typeof escapeHtml !== 'function') {
        throw new TypeError('Explicit message position, role and HTML escaping required');
    }
    if ([headerHtml, cotHtml, bubbleHtml, actionsHtml, metaHtml].some(value => typeof value !== 'string')) {
        throw new TypeError('Message display fragments must be strings');
    }
    return '<div class="msg-enter mes ot-message ' + (isUser ? 'msg-user flex justify-end' : 'msg-assistant flex justify-start') +
        '" data-mes="true" data-mesid="' + index + '" mesid="' + index + '" data-message-id="' + escapeHtml(String(id ?? index)) + '">' +
        '<div class="max-w-[80%] msg-wrapper">' + headerHtml + cotHtml + bubbleHtml +
        '<div class="msg-actions">' + actionsHtml + '</div>' + metaHtml + '</div></div>';
}

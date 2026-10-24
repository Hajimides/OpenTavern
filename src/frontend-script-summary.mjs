// Incremental equivalent of the fields used by selectFrontendPinnedCardScripts.
// Keep only a bounded trimmed source, while counting even discarded scripts.
export function createFrontendScriptSummary(maxSourceBytes) {
    if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1 || maxSourceBytes > 64 * 1024 * 1024) throw new RangeError('Invalid script source budget');
    const retain = Math.max(maxSourceBytes, 2400);
    let bytes = 0, codeUnits = 0, started = false, previousHigh = false, parts = [], pending = [], pendingLength = 0, pendingBytes = 0;
    let tail = '', register = false, schema = false, html = false, rendered = false, done = false;
    const encoder = new TextEncoder();
    function append(text) {
        codeUnits += text.length;
        for (let i = 0; i < text.length; i++) {
            const n = text.charCodeAt(i), high = n >= 0xd800 && n <= 0xdbff, low = n >= 0xdc00 && n <= 0xdfff;
            bytes += low && previousHigh ? 1 : n < 128 ? 1 : n < 2048 ? 2 : 3;
            previousHigh = high;
        }
        if (bytes <= retain && parts) { if (text) parts.push(text); } else parts = null;
    }
    function write(text) {
        if (done || typeof text !== 'string') throw new TypeError('Open text summary required');
        const scan = tail + text;
        register ||= /registerMvuSchema/i.test(scan); schema ||= /mvu_zod|variable_zod/i.test(scan);
        html ||= /HTML_B64/.test(scan); rendered ||= /CHARACTER_MESSAGE_RENDERED/.test(scan); tail = scan.slice(-32);
        if (!started) { text = text.trimStart(); if (!text) return; started = true; }
        const trimmed = text.trimEnd(), suffix = text.slice(trimmed.length);
        if (trimmed) {
            // Whitespace only becomes internal when followed by non-whitespace.
            if (pendingLength) {
                bytes += pendingBytes; codeUnits += pendingLength; previousHigh = false;
                if (bytes <= retain && parts) { for (const part of pending) parts.push(part); } else parts = null;
                pending = []; pendingLength = 0; pendingBytes = 0;
            }
            append(trimmed);
        }
        if (suffix) {
            pendingLength += suffix.length; pendingBytes += encoder.encode(suffix).byteLength;
            if (pendingBytes <= retain && parts) pending.push(suffix); else pending = [];
        }
    }
    function finish() {
        if (done) throw new TypeError('Summary already finished'); done = true;
        const source = parts ? parts.join('') : null;
        const small = codeUnits < 800 ? source || '' : '';
        const remoteImport = /import\s*['"]https?:/i.test(small) || /import\s*\(\s*['"]https?:/i.test(small) || /from\s*['"]https?:/i.test(small);
        const hostProtocol = register && schema || remoteImport && /MagVarUpdate|MVU-offline|mvu_bundle(?:_full)?|data_schema\/index\.js/i.test(small);
        return Object.freeze({ bytes, codeUnits, hostProtocol, messageWidget: html && rendered,
            source: bytes <= maxSourceBytes ? source || '' : null });
    }
    return Object.freeze({ write, finish });
}

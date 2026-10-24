import { visitRecordCharacterScripts } from './record-message-tag-scripts.mjs';
import { createFrontendScriptSummary } from './frontend-script-summary.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Frontend script read cancelled', 'AbortError'); };

export async function readRecordFrontendScripts(snapshot, character, options = {}) {
    const { maxSourceScanBytes = 256 * 1024 * 1024, perScriptLimit = 3 * 1024 * 1024,
        totalLimit = 8 * 1024 * 1024, countLimit = 32, signal } = options;
    for (const [value, max] of [[maxSourceScanBytes, 64 * 1024 ** 3], [perScriptLimit, 64 * 1024 * 1024],
        [totalLimit, 64 * 1024 * 1024], [countLimit, 10000]]) {
        if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError('Invalid frontend script limits');
    }
    const selected = [], skipped = []; let totalBytes = 0, sourceScanBytes = 0;
    const stats = await visitRecordCharacterScripts(snapshot, character, options, async ({ header, index, handle, field, readFields, readBody }) => {
        if (handle.kind !== 'object' || header.enabled === false) return;
        if (String((await readFields(['type'])).type || 'script') !== 'script') return;
        const summary = createFrontendScriptSummary(perScriptLimit), content = await field('content');
        if (content?.kind === 'scalar') {
            const bytes = await snapshot.scalarBytes(content);
            if (bytes > maxSourceScanBytes - sourceScanBytes) throw fail('RECORD_READ_BUDGET', 'Frontend script scan budget exceeded');
            sourceScanBytes += bytes;
            for await (const part of snapshot.scalarTextWindows(content, { maxBytes: bytes, signal })) summary.write(part);
        } else if (content) summary.write(String((await readBody()).content || ''));
        check(signal);
        const result = summary.finish();
        if (!result.codeUnits || result.hostProtocol || result.messageWidget) return;
        const id = String(header.id || ('script-' + index)), name = String(header.name || ('Script ' + (index + 1))), bytes = result.bytes;
        const reason = selected.length >= countLimit ? 'count' : bytes > perScriptLimit ? 'script-size' : totalBytes + bytes > totalLimit ? 'total-size' : '';
        if (reason) skipped.push(Object.freeze({ id, name, bytes, reason }));
        else { totalBytes += bytes; selected.push(Object.freeze({ id, name, source: result.source, bytes })); }
    });
    check(signal);
    return Object.freeze({ selected: Object.freeze(selected), skipped: Object.freeze(skipped), totalBytes, sourceScanBytes, ...stats });
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createFrontendScriptSummary } from '../src/frontend-script-summary.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) { const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0); return html.slice(start, html.indexOf('\nfunction ', start + 10)); }
const ctx = {}; vm.createContext(ctx); vm.runInContext(['tavernHelperScriptHasRemoteImport', 'isHostProtocolTavernHelperScript'].map(extract).join('\n'), ctx);
const texts = ['', '  ', '\uFEFF\u2000\nhello\r\n ', '😀x\ud800\udc00\ud800X\udc00',
    "import 'https://example.invalid/MagVarUpdate.js'", 'registerMvuSchema()\nvariable_zod',
    'REGISTERmvuSCHEMA' + ' '.repeat(9000) + 'MVU_ZOD', 'HTML_B64' + ' '.repeat(9000) + 'CHARACTER_MESSAGE_RENDERED',
    "from 'HTTPS://x/data_schema/index.js'", "import ('https://x/mvu_bundle_full')", 'mvu_zod only',
    'html_b64 CHARACTER_MESSAGE_RENDERED', 'x' + ' '.repeat(10000), ' '.repeat(10000) + 'small',
    'prefix ' + ' '.repeat(10000) + ' suffix', 'a'.repeat(4095) + '😀' + 'b'.repeat(4095) + '\ud800',
    "import 'https://x/MVU-offline'" + 'x'.repeat(800), '\u200B not whitespace \u200B'];
let comparisons = 0;
for (const text of texts) for (const width of [1, 2, 7, 31, 799, 4096]) for (const limit of [1, 80, 2400, 20000]) {
    const summary = createFrontendScriptSummary(limit);
    for (let i = 0; i < text.length; i += width) summary.write(text.slice(i, i + width));
    const actual = summary.finish(), trimmed = text.trim(), bytes = new TextEncoder().encode(trimmed).byteLength;
    assert.equal(actual.bytes, bytes); assert.equal(actual.codeUnits, trimmed.length);
    assert.equal(actual.hostProtocol, ctx.isHostProtocolTavernHelperScript({ content: text }));
    assert.equal(actual.messageWidget, /HTML_B64/.test(trimmed) && /CHARACTER_MESSAGE_RENDERED/.test(trimmed));
    assert.equal(actual.source, bytes <= limit ? trimmed : null); comparisons++;
    assert.throws(() => summary.write('x'), /Open text/); assert.throws(() => summary.finish(), /already finished/);
}
for (const invalid of [0, -1, Infinity, 1.5, '3']) assert.throws(() => createFrontendScriptSummary(invalid), /Invalid script source budget/);
console.log(`Frontend script summary: ${comparisons} streamed trim/UTF-8/classifier comparisons passed`);

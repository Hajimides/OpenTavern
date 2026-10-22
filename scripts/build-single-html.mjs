import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const htmlPath = join(root, 'index.html');
const modulePath = join(root, 'src', 'prompt-phase2.mjs');
const start = '<!-- OT_PHASE2_CORE_START -->';
const end = '<!-- OT_PHASE2_CORE_END -->';
const functions = [
    'clonePromptValue', 'promptFingerprint', 'worldInfoIdentity',
    'selectHistoryWindow', 'selectSummarizedHistoryWindow', 'summaryMessageImages', 'summaryCandidateMessages',
    'summaryMessageRevision', 'validSummaryCoverage', 'recoverSummaryCoverage', 'estimatePromptMessage',
    'classifyPromptSource', 'analyzePromptMessages', 'checkPromptCapacity', 'createChatCompletionPayload',
    'setChatPayloadStreamMode', 'redactRequestEndpoint',
    'comparePromptMessages', 'normalizePromptPostProcessingMode', 'postProcessPromptMessages',
    'normalizeAnthropicEndpoint', 'deriveAnthropicModelsEndpoint', 'looksLikeAnthropicEndpoint',
    'toAnthropicMessagesPayload', 'parseAnthropicStreamEvent', 'parseAnthropicMessageBody'
];

let html = readFileSync(htmlPath, 'utf8');
if (!html.includes(start) || !html.includes(end) || html.indexOf(start) >= html.indexOf(end)) {
    throw new Error('Missing or reversed phase 2 core markers in index.html');
}
const source = readFileSync(modulePath, 'utf8');
for (const name of functions) {
    if (!source.includes(`export function ${name}(`)) throw new Error(`Missing export: ${name}`);
}
const inline = source.replace(/^export function /gm, 'function ')
    .replace(/<\/script/gi, '<\\/script');
const newline = html.includes('\r\n') ? '\r\n' : '\n';
const generated = [
    start,
    '<script id="ot-phase2-core">',
    '(function() {',
    "'use strict';",
    inline.trim().replace(/\r?\n/g, newline),
    `window.OpenTavernPromptPhase2 = Object.freeze({ ${functions.join(', ')} });`,
    '})();',
    '</script>',
    end
].join(newline);
const pattern = new RegExp(`${start}[\\s\\S]*?${end}`);
let next = html.replace(pattern, () => generated);
const accessStart = '<!-- OT_BACKUP_ACCESS_START -->';
const accessEnd = '<!-- OT_BACKUP_ACCESS_END -->';
if (!next.includes(accessStart) || !next.includes(accessEnd) || next.indexOf(accessStart) >= next.indexOf(accessEnd)) {
    throw new Error('Missing or reversed backup access markers in index.html');
}
const accessSource = readFileSync(join(root, 'src', 'backup-read-coordinator.mjs'), 'utf8');
if (!accessSource.includes('export function createBackupReadCoordinator(')) throw new Error('Missing backup coordinator export');
const accessInline = accessSource.replace(/^export function /gm, 'function ').replace(/<\/script/gi, '<\\/script');
const accessGenerated = [accessStart, '<script id="ot-backup-access">', '(function() {', "'use strict';",
    accessInline.trim().replace(/\r?\n/g, newline),
    'window.OpenTavernBackupAccess = Object.freeze({ createBackupReadCoordinator });',
    '})();', '</script>', accessEnd].join(newline);
next = next.replace(new RegExp(`${accessStart}[\\s\\S]*?${accessEnd}`), () => accessGenerated);
if (process.argv.includes('--check') && next !== html) {
    throw new Error('index.html generated modules are stale; run npm run build');
}
if (next !== html) writeFileSync(htmlPath, next, 'utf8');
console.log(next === html ? 'Single HTML is up to date' : 'Updated single HTML modules');

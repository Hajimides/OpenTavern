import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineRecordModules } from './inline-record-modules.mjs';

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
const streamStart = '<!-- OT_BACKUP_STREAM_START -->';
const streamEnd = '<!-- OT_BACKUP_STREAM_END -->';
if (!next.includes(streamStart) || !next.includes(streamEnd) || next.indexOf(streamStart) >= next.indexOf(streamEnd)) {
    throw new Error('Missing or reversed backup stream markers in index.html');
}
const streamModules = ['full-backup-stream.mjs', 'native-backup-task.mjs', 'full-backup-view.mjs', 'backup-source-lease.mjs'];
const streamInline = streamModules.map(name => readFileSync(join(root, 'src', name), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '').replace(/<\/script/gi, '<\\/script')).join('\n');
const streamGenerated = [streamStart, '<script id="ot-backup-stream">', '(function() {', "'use strict';",
    streamInline.trim().replace(/\r?\n/g, newline),
    'window.OpenTavernBackupStream = Object.freeze({ createFullBackupByteStream, writeFullBackupStream, readNativeBackupStreamCapabilities, createNativeBackupTask, createFullBackupReadView, acquireRevisionCheckedBackupSource });',
    '})();', '</script>', streamEnd].join(newline);
next = next.replace(new RegExp(`${streamStart}[\\s\\S]*?${streamEnd}`), () => streamGenerated);
const recordStart = '<!-- OT_RECORD_APPLICATION_START -->', recordEnd = '<!-- OT_RECORD_APPLICATION_END -->';
if (!next.includes(recordStart) || !next.includes(recordEnd) || next.indexOf(recordStart) >= next.indexOf(recordEnd)) {
    throw new Error('Missing or reversed record application markers in index.html');
}
const recordGenerated = [recordStart, '<script id="ot-record-application">',
    inlineRecordModules(join(root, 'src')).replace(/\r?\n/g, newline), '</script>', recordEnd].join(newline);
next = next.replace(new RegExp(`${recordStart}[\\s\\S]*?${recordEnd}`), () => recordGenerated);
if (process.argv.includes('--check') && next !== html) {
    throw new Error('index.html generated modules are stale; run npm run build');
}
if (next !== html) writeFileSync(htmlPath, next, 'utf8');
console.log(next === html ? 'Single HTML is up to date' : 'Updated single HTML modules');

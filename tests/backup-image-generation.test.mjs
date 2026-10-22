import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const access = createBackupReadCoordinator();
const conv = { id: 'images', messages: [] };
let resumeImage, imageRequested, saves = 0, settingsChecks = 0;
const imageStarted = new Promise(resolve => { imageRequested = resolve; });
const dataUrl = 'data:image/png;base64,aW1hZ2U=';
const alerts = [];
const context = vm.createContext({ backupAccessCoordinator: access, Promise, Date, Error,
    state: { settings: { comfyEnabled: true, comfyServer: 'fixture' } }, comfyIsGenerating: false,
    t: key => key, getActiveConv: () => conv, dom: {},
    ensureComfySettings: () => { settingsChecks++; }, normalizeComfyServer: value => value,
    buildComfyPromptText: () => 'image prompt', cloneComfyWorkflow: () => ({}),
    applyComfyPromptToWorkflow: () => {}, makeComfyClientId: () => 'client', updateInputState: () => {},
    fetch: async url => ({ ok: true, json: async () => url.endsWith('/prompt') ? { prompt_id: 'prompt' } : {} }),
    waitForComfyPrompt: async () => {}, findComfyOutputImage: () => ({ filename: 'image.png' }),
    fetchBlobAsDataUrl: () => { imageRequested(); return new Promise(resolve => { resumeImage = resolve; }); },
    persistState: () => { saves++; }, emitTavernEvent: () => {}, frontendEventNames: {},
    renderMessagesOnly: () => {}, renderConversationListOnly: () => {}, cloneJsonData: structuredClone,
    alert: value => alerts.push(value), showGlassAlert: value => alerts.push(value), formatComfyError: error => error.message });
for (const [startText, endText] of [
    ['function backupMutationBlocked(', '\nfunction beginChatGenerationTurn'],
    ['async function generateComfyImageForCurrentChat(', '\nasync function importComfyWorkflowFile']
]) {
    const start = html.indexOf(startText), end = html.indexOf(endText, start);
    assert.ok(start >= 0 && end > start);
    vm.runInContext(html.slice(start, end), context);
}

let lease = await access.acquireRead();
await context.generateComfyImageForCurrentChat();
assert.equal(settingsChecks, 0, 'a blocked entry must not normalize settings');
assert.deepEqual(alerts, ['backup_read_busy']);
lease.release();

const generating = context.generateComfyImageForCurrentChat();
await imageStarted;
const reading = access.acquireRead();
assert.equal(access.getState().phase, 'waiting');
assert.equal(conv.messages.length, 0);
resumeImage(dataUrl);
await generating;
lease = await reading;
assert.equal(conv.messages.length, 1);
assert.equal(conv.messages[0].attachments[0].dataUrl, dataUrl);
assert.equal(saves, 1);
assert.equal(context.comfyIsGenerating, false);
lease.release();

context.fetchBlobAsDataUrl = async () => { throw Error('image download failed'); };
await context.generateComfyImageForCurrentChat();
lease = await access.acquireRead(); lease.release();
assert.equal(conv.messages.length, 1);
assert.match(alerts.at(-1), /image download failed/);
assert.equal(context.comfyIsGenerating, false);
assert.equal(access.getState().activeWrites, 0);
console.log('backup image generation: read admission, image result application and failure cleanup passed');

import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const access = createBackupReadCoordinator();
const alerts = [];
let callbacks, local = false, resolveEngine, prepareError;
const input = { value: 'draft hint', style: {}, scrollHeight: 40, focus() {} };
const context = vm.createContext({ backupAccessCoordinator: access, Promise, Error,
    state: { isGenerating: false }, dom: { messageInput: input },
    getActiveConv: () => ({ id: 'impersonate', messages: [] }), presetCommitInProgress: () => false,
    t: key => key, showGlassAlert: text => alerts.push(text), alert: text => alerts.push(text),
    appStore: { notify() {} }, updateInputState() {}, emitTavernEvent() {}, frontendEventNames: {},
    preparePromptAssembly() { if (prepareError) throw prepareError; return { messages: [{ content: input.value }] }; },
    streamChatWithMessages(messages, token, complete, error) { callbacks = { messages, token, complete, error }; },
    isWebLLMBackend: () => local, getWebLLMModelId: () => 'local',
    ensureWebLLMEngine: () => new Promise(resolve => { resolveEngine = resolve; }) });
for (const [begin, end] of [
    ['function backupMutationBlocked(', '\nfunction beginChatGenerationTurn'],
    ['function impersonateUser(', '\n// ==================== Send Message']
]) {
    const start = html.indexOf(begin), finish = html.indexOf(end, start);
    assert.ok(start >= 0 && finish > start);
    vm.runInContext(html.slice(start, finish), context);
}
let lease = await access.acquireRead();
context.impersonateUser();
assert.equal(callbacks, undefined);
assert.equal(input.value, 'draft hint');
assert.equal(context.state.isGenerating, false);
lease.release();

local = true;
const writing = context.impersonateUser();
const reading = access.acquireRead();
assert.equal(access.getState().phase, 'waiting', 'local engine initialization is part of the write task');
resolveEngine();
await new Promise(resolve => setImmediate(resolve));
assert.ok(callbacks);
callbacks.token('partial', 'partial draft');
assert.equal(access.getState().phase, 'waiting');
callbacks.complete(' final draft ');
await writing;
lease = await reading;
assert.equal(input.value, 'final draft');
assert.equal(context.state.isGenerating, false);
lease.release();

local = false;
const failed = context.impersonateUser();
callbacks.error(new Error('request failed'));
await failed;
lease = await access.acquireRead(); lease.release();
assert.match(alerts.at(-1), /request failed/);
prepareError = new Error('assembly failed');
await context.impersonateUser();
assert.match(alerts.at(-1), /assembly failed/);
prepareError = null;
context.ensureWebLLMEngine = () => Promise.reject(new Error('local init failed'));
local = true;
await context.impersonateUser();
assert.match(alerts.at(-1), /local init failed/);
assert.equal(context.state.isGenerating, false);
assert.equal(access.getState().activeWrites, 0);
console.log('backup impersonation: local setup, token/application lifetime and failure release passed');

import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    const next = html.indexOf('\nfunction ', start + 1);
    // startWebLLMInitialization is the last function before the translation table.
    const boundary = html.indexOf('// ==================== i18n', start);
    return html.slice(start, boundary !== -1 && (next === -1 || boundary < next) ? boundary : next);
}
function makeRuntime() {
    const access = createBackupReadCoordinator();
    let rejectEngine;
    const engine = new Promise((_, reject) => { rejectEngine = reject; });
    const nodes = new Map();
    const notices = [];
    const context = vm.createContext({
        backupAccessCoordinator: access,
        state: { settings: { inferenceBackend: 'webllm' } },
        document: { getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, { style: {}, classList: { contains: () => false, add() {}, remove() {} } });
            return nodes.get(id);
        } },
        WEBLLM_MODEL_INFO: {}, getWebLLMModelId: () => 'test-model',
        StorageService: { getStorageInfo: async () => ({}) },
        ensureWebLLMEngine: () => engine, persistState: () => Promise.resolve(true),
        t: key => key, alert: value => notices.push(value), showGlassAlert: value => notices.push(value),
        webllmEngine: {}, webllmCurrentModel: 'test-model', console
    });
    for (const name of ['backupMutationBlocked', 'backupWriteCallback', 'startWebLLMInitialization']) {
        vm.runInContext(extract(name), context);
    }
    return { context, access, nodes, notices, rejectEngine };
}
for (const cancel of [false, true]) {
    const runtime = makeRuntime();
    runtime.context.startWebLLMInitialization();
    await new Promise(resolve => setImmediate(resolve));
    const lease = await runtime.access.acquireRead();
    if (cancel) runtime.nodes.get('webllmProgressCancelBtn').onclick();
    runtime.rejectEngine(new Error('model initialization failed'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runtime.context.state.settings.inferenceBackend, 'webllm');
    assert.equal(runtime.notices.length, 0);
    assert.ok(runtime.access.getState().deferredWrites >= 1);
    lease.release();
    assert.equal(runtime.context.state.settings.inferenceBackend, 'remote-api');
    assert.equal(runtime.notices.length, cancel ? 0 : 1, 'cancelled initialization has no late failure alert');
}
console.log('model initialization coordination: queued failure, cancellation and late callback passed');

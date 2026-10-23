import assert from 'node:assert/strict';
import { createNativeBackupTask, readNativeBackupStreamCapabilities } from '../src/native-backup-task.mjs';

function setup(overrides = {}) {
    const data = { type: 'opentavern-full-export', conversations: [{ messages: [{ content: '中文😀'.repeat(30) }] }] };
    const log = [];
    const chunks = [];
    let bytes = 0;
    const native = {
        async getExportCapabilities() { return { protocolVersion: 4, streamExportVersion: 1, streamChunkBytes: 16 }; },
        async beginStreamExport() { log.push('begin'); return { success: true, exportId: 's' }; },
        async appendExportChunk(id, text, offset) {
            log.push('append'); assert.equal(id, 's'); assert.equal(offset, bytes);
            const chunk = Buffer.from(text, 'base64'); chunks.push(chunk); bytes += chunk.length;
            return { success: true, writtenBytes: bytes };
        },
        async finishStreamExport(id, total) { log.push('finish'); assert.equal(total, bytes); return { success: true }; },
        async cancelExport() { log.push('cancel'); return { success: true }; },
        async getExportStatus() { return { state: 'completed' }; },
        ...overrides
    };
    const callbacks = {
        native,
        async acquireSource() {
            log.push('acquire');
            return { data, validate: async () => { log.push('validate'); return true; }, release: async () => log.push('release') };
        },
        async rememberPending() { log.push('remember'); },
        async forgetPending() { log.push('forget'); },
        async waitForSave() { log.push('wait'); return { success: true, where: 'downloads' }; }
    };
    return { native, callbacks, log, chunks, data };
}
const code = name => error => error.exportCode === name;
const unknown = () => Object.assign(new Error('unknown'), { exportCode: 'EXPORT_SAVE_UNCONFIRMED' });

for (const report of [null, {}, { protocolVersion: 3, streamExportVersion: 1, streamChunkBytes: 16 },
    { protocolVersion: 4, streamExportVersion: 1, streamChunkBytes: 0 },
    { protocolVersion: 4, streamExportVersion: 2, streamChunkBytes: 16 },
    { protocolVersion: 4, streamExportVersion: 1, streamChunkBytes: 245761 }]) {
    assert.equal(await readNativeBackupStreamCapabilities(setup({ getExportCapabilities: async () => report }).native), null);
}
assert.equal(await readNativeBackupStreamCapabilities(setup({ getExportCapabilities: async () => { throw Error(); } }).native), null);
assert.equal(await readNativeBackupStreamCapabilities(setup({ finishStreamExport: undefined }).native), null);
assert.equal(await readNativeBackupStreamCapabilities(null), null);

{
    const s = setup(); const task = createNativeBackupTask(s.callbacks);
    const caps = await readNativeBackupStreamCapabilities(s.native);
    assert.deepEqual(caps, { chunkBytes: 16 });
    assert.deepEqual(await task.run('x.json', caps), { success: true, where: 'downloads' });
    assert.equal(Buffer.concat(s.chunks).toString(), JSON.stringify(s.data));
    assert.ok(s.log.indexOf('validate') < s.log.indexOf('release'));
    assert.ok(s.log.indexOf('release') < s.log.indexOf('remember'));
    assert.ok(s.log.indexOf('remember') < s.log.indexOf('finish'));
    assert.ok(s.log.indexOf('wait') < s.log.indexOf('forget'));
    assert.equal(s.log.filter(x => x === 'release').length, 1);
    await task.cancel(); assert.ok(!s.log.includes('cancel'));
    await assert.rejects(task.run('again.json', caps), /already started/);
}
{
    const s = setup(); const task = createNativeBackupTask(s.callbacks);
    await task.cancel(); await assert.rejects(task.run('x', { chunkBytes: 16 }), code('EXPORT_CANCELLED'));
    assert.deepEqual(s.log, []);
}
for (const failedAt of ['append', 'validate', 'remember', 'finish']) {
    const s = setup();
    if (failedAt === 'append') s.native.appendExportChunk = async () => ({ success: false, code: 'EXPORT_NO_SPACE' });
    if (failedAt === 'validate') s.callbacks.acquireSource = async () => ({ data: s.data, validate: async () => false, release: async () => s.log.push('release') });
    if (failedAt === 'remember') s.callbacks.rememberPending = async () => { throw Error('storage failed'); };
    if (failedAt === 'finish') s.native.finishStreamExport = async () => ({ success: false, code: 'EXPORT_SIZE_MISMATCH' });
    await assert.rejects(createNativeBackupTask(s.callbacks).run('x', { chunkBytes: 16 }));
    assert.equal(s.log.filter(x => x === 'release').length, 1);
    assert.equal(s.log.filter(x => x === 'cancel').length, 1);
    assert.ok(!s.log.includes('wait'));
}
{
    // Serialization may fail after acknowledged chunks. Never seal or publish
    // that prefix; cancel the native session and release the source exactly once.
    const s = setup();
    s.data.invalid = 1n;
    await assert.rejects(createNativeBackupTask(s.callbacks).run('x', { chunkBytes: 16 }), /BigInt/);
    assert.ok(s.log.includes('append'));
    assert.equal(s.log.filter(x => x === 'cancel').length, 1);
    assert.equal(s.log.filter(x => x === 'release').length, 1);
    for (const action of ['remember', 'finish', 'wait']) assert.ok(!s.log.includes(action));
}
for (const fail of ['finish-timeout', 'status-unknown', 'status-throws', 'finish-rejected']) {
    const s = setup();
    if (fail === 'finish-timeout') s.native.finishStreamExport = async () => { throw Object.assign(Error(), { code: 'BRIDGE_TIMEOUT' }); };
    if (fail === 'finish-rejected') s.native.finishStreamExport = async () => { throw Object.assign(Error(), { code: 'BRIDGE_REJECTED' }); };
    if (fail === 'status-unknown') s.callbacks.waitForSave = async () => { throw unknown(); };
    if (fail === 'status-throws') s.callbacks.waitForSave = async () => { throw Error('page detached'); };
    await assert.rejects(createNativeBackupTask(s.callbacks).run('x', { chunkBytes: 16 }));
    assert.ok(s.log.includes('remember'));
    assert.equal(s.log.includes('forget'), fail === 'finish-rejected');
    assert.equal(s.log.includes('cancel'), fail === 'finish-rejected');
}
{
    const s = setup();
    s.callbacks.waitForSave = async () => ({ success: false, code: 'EXPORT_NO_SPACE' });
    await assert.rejects(createNativeBackupTask(s.callbacks).run('x', { chunkBytes: 16 }), code('EXPORT_NO_SPACE'));
    assert.ok(s.log.includes('forget'));
    assert.ok(!s.log.includes('cancel'), 'a terminal save failure needs no second cancellation');
}
{
    const s = setup(); let resume; let task;
    s.native.appendExportChunk = async () => { await new Promise(resolve => { resume = resolve; }); return { success: true, writtenBytes: 16 }; };
    task = createNativeBackupTask(s.callbacks);
    const pending = task.run('x', { chunkBytes: 16 });
    while (!resume) await new Promise(resolve => setTimeout(resolve, 0));
    await task.cancel(); resume();
    await assert.rejects(pending, code('EXPORT_CANCELLED'));
    assert.equal(s.log.filter(x => x === 'cancel').length, 1);
    assert.equal(s.log.filter(x => x === 'release').length, 1);
    assert.ok(!s.log.includes('finish'));
}
{
    const s = setup(); let resume;
    s.callbacks.waitForSave = async () => { await new Promise(resolve => { resume = resolve; }); return { success: true }; };
    const task = createNativeBackupTask(s.callbacks);
    const pending = task.run('x', { chunkBytes: 16 });
    while (!resume) await new Promise(resolve => setTimeout(resolve, 0));
    await task.cancel(); resume();
    assert.equal((await pending).success, true, 'a cancellation after commit must not override native success');
    assert.ok(s.log.includes('forget'));
}
console.log('native backup task: capability, transfer, lease, cancellation and uncertain-save tests passed');

{
    const s = setup(); let pulled = 0, acknowledged = 0, ended = false;
    s.callbacks.acquireSource = async () => ({
        async *createByteStream(options) {
            assert.equal(options.chunkBytes, 16);
            try {
                for (const text of ['{"ok":', 'true}']) {
                    assert.equal(pulled, acknowledged, 'read ahead of native acknowledgement');
                    pulled++; yield new TextEncoder().encode(text);
                }
            } finally { ended = true; }
        }, validate: async () => ended, release: async () => s.log.push('release')
    });
    const append = s.native.appendExportChunk;
    s.native.appendExportChunk = async (...args) => { const result = await append(...args); acknowledged++; return result; };
    await createNativeBackupTask(s.callbacks).run('record.json', { chunkBytes: 16 });
    assert.equal(Buffer.concat(s.chunks).toString(), '{"ok":true}'); assert.equal(pulled, 2);
    assert.equal(s.log.filter(x => x === 'release').length, 1);
}
{
    const s = setup(); let closed = false;
    s.callbacks.acquireSource = async () => ({
        async *createByteStream() { try { yield new Uint8Array(17); } finally { closed = true; } },
        validate: async () => true, release: async () => s.log.push('release')
    });
    await assert.rejects(createNativeBackupTask(s.callbacks).run('bad.json', { chunkBytes: 16 }), /Invalid serialized backup chunk/);
    assert.equal(closed, true); assert.ok(!s.log.includes('append')); assert.ok(!s.log.includes('finish'));
    assert.equal(s.log.filter(x => x === 'release').length, 1); assert.equal(s.log.filter(x => x === 'cancel').length, 1);
}
console.log('native backup record streams: backpressure, byte acknowledgements, invalid chunks and cleanup passed');

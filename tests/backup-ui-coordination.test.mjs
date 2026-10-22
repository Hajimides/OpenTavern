import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const access = createBackupReadCoordinator();
const notices = [];
const context = vm.createContext({ backupAccessCoordinator: access, backupDeferredRenders: new Map(),
    showGlassAlert: value => notices.push(value), t: value => value });
for (const name of ['backupMutationBlocked', 'backupWriteEvent', 'backupWriteCallback', 'deferBackupRender']) {
    const start = html.indexOf('function ' + name + '(');
    vm.runInContext(html.slice(start, html.indexOf('\nfunction ', start + 1)), context);
}
const receiver = { value: 2 };
const handler = context.backupWriteEvent(function(event) { return this.value + event.amount; });
assert.equal(handler.call(receiver, { amount: 3 }), 5, 'sync return and receiver stay intact');
let release;
const asyncHandler = context.backupWriteEvent(async function() { await new Promise(resolve => { release = resolve; }); return 'done'; });
const writing = asyncHandler();
const reading = access.acquireRead();
assert.equal(access.getState().phase, 'waiting');
release();
assert.equal(await writing, 'done');
const lease = await reading;
let prevented = false;
assert.equal(handler.call(receiver, { amount: 3, preventDefault() { prevented = true; } }), undefined);
assert.equal(prevented, true);
assert.deepEqual(notices, ['backup_read_busy']);
const rendered = [];
function render(value) { if (context.deferBackupRender(render, arguments)) return; rendered.push(value); }
render('old filter'); render('latest filter');
assert.equal(access.getState().deferredWrites, 1, 'repeated renders are coalesced while reading');
assert.deepEqual(rendered, []);
lease.release();
assert.deepEqual(rendered, ['latest filter']);
assert.equal(context.backupDeferredRenders.size, 0);
console.log('backup UI coordination: async event lifetime, receiver and coalesced renders passed');

const callbackLease = await access.acquireRead();
let callbackValue;
const queuedCallback = context.backupWriteCallback(function(value) { callbackValue = this.value + value; return callbackValue; });
const callbackResult = queuedCallback.call(receiver, 4);
assert.equal(callbackValue, undefined, 'async completion does not write during export');
callbackLease.release();
assert.equal(await callbackResult, 6);
assert.equal(callbackValue, 6);

let finishPreparation;
const preparing = access.acquireRead({ prepare: () => new Promise(resolve => { finishPreparation = resolve; }) });
await new Promise(resolve => setImmediate(resolve));
assert.equal(context.backupMutationBlocked(), true, 'preparation protects the source just like reading');
const previousRenders = rendered.length;
render('after preparation');
assert.equal(rendered.length, previousRenders);
finishPreparation();
const preparedLease = await preparing;
assert.equal(rendered.length, previousRenders);
preparedLease.release();
assert.equal(rendered.at(-1), 'after preparation');

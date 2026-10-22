import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
const access = createBackupReadCoordinator();
const events = [];
const context = vm.createContext({ backupAccessCoordinator: access, Promise, Error,
    t: key => key, frontendEventNames: { GENERATION_STARTED: 'start', GENERATION_ENDED: 'end' },
    emitTavernEvent: name => events.push(name) });
vm.runInContext(extract('beginChatGenerationTurn') + extract('endChatGenerationTurn'), context);

const turn = context.beginChatGenerationTurn({ id: 'chat' });
turn.lastRequest = 1;
const read = access.acquireRead();
context.endChatGenerationTurn(turn, 2);
assert.equal(access.getState().phase, 'waiting', 'a stale request must not end the turn');
turn.lastRequest = 0; // Reserve asynchronous second-stage setup.
context.endChatGenerationTurn(turn, 1);
assert.equal(access.getState().phase, 'waiting');
turn.lastRequest = 2;
context.endChatGenerationTurn(turn, 2);
context.endChatGenerationTurn(turn, 2);
assert.deepEqual(events, ['start', 'end']);
assert.equal(access.getState().phase, 'waiting', 'same-stack error cleanup remains protected');
const lease = await read;
assert.throws(() => context.beginChatGenerationTurn({ id: 'chat' }), /backup_read_busy/);
lease.release();

context.emitTavernEvent = () => { throw Error('listener failed'); };
assert.throws(() => context.beginChatGenerationTurn({ id: 'chat' }), /listener failed/);
const afterStartFailure = await access.acquireRead(); afterStartFailure.release();
context.emitTavernEvent = () => {};
const failedEnd = context.beginChatGenerationTurn({ id: 'chat' });
context.emitTavernEvent = () => { throw Error('listener failed'); };
assert.throws(() => context.endChatGenerationTurn(failedEnd), /listener failed/);
const afterEndFailure = await access.acquireRead(); afterEndFailure.release();
assert.equal(access.getState().activeWrites, 0);
console.log('backup chat generation: whole-turn lifetime, staged handoff and exception release passed');

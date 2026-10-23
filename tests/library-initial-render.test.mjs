import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const calls = [];
const context = {
    backupAccessCoordinator: createBackupReadCoordinator(),
    backupDeferredRenders: new Map(),
    currentView: 'library',
    renderConversationList: () => calls.push('conversations'),
    renderCharacterCard: () => calls.push('character'),
    renderMessages: () => calls.push('messages'),
    renderTopBar: () => calls.push('topbar'),
    renderTokenBar: () => calls.push('tokens'),
    updateInputState: () => calls.push('input'),
    renderWorldInfoBudgetWarning: () => calls.push('world-info')
};
vm.createContext(context);
vm.runInContext(extractFunction('deferBackupRender'), context);
vm.runInContext(extractFunction('renderAll'), context);

context.renderAll();
assert.equal(calls.includes('messages'), false, 'Library startup must not render hidden chat messages');

calls.length = 0;
context.currentView = 'chat';
context.renderAll();
assert.equal(calls.includes('messages'), true, 'Chat view must still render messages');

const lease = await context.backupAccessCoordinator.acquireRead();
calls.length = 0;
context.renderAll(); context.renderAll();
assert.deepEqual(calls, []);
assert.equal(context.backupAccessCoordinator.getState().deferredWrites, 1);
lease.release();
assert.equal(calls.filter(call => call === 'messages').length, 1);

const renderMessagesSource = extractFunction('renderMessages');
assert.match(renderMessagesSource, /(?:renderMessageDisplayRow|createMessageDisplayElement)\(conv, msg, actualIdx, visibleMessages\.length - i - 1\)/);
assert.doesNotMatch(renderMessagesSource, /(?:renderMessageDisplayRow|createMessageDisplayElement)\(conv, msg, actualIdx, messages\.length - i - 1\)/);
assert.match(extractFunction('renderMessageDisplayRow'), /depth: depth/);

console.log('library-initial-render: all assertions passed');

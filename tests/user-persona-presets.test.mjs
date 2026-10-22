import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
/**
 * User persona library: migrate legacy single description into named presets
 * and keep display labels stable.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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

let seq = 0;
const context = {
    makeId: function() {
        seq += 1;
        return 'persona-' + seq;
    }
};
vm.createContext(context);
[
    'createUserPersonaRecord',
    'normalizeUserPersonaRecord',
    'getUserPersonaDisplayLabel',
    'migrateUserPersonaSettings'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

seq = 0;
const created = context.createUserPersonaRecord({
    title: '侦探线',
    userName: '林深',
    description: '年轻侦探'
});
assert.equal(created.id, 'persona-1');
assert.equal(created.title, '侦探线');
assert.equal(created.userName, '林深');
assert.equal(created.description, '年轻侦探');

assert.equal(
    context.getUserPersonaDisplayLabel({ title: '侦探线', userName: '林深' }, '未命名'),
    '侦探线（林深）'
);
assert.equal(
    context.getUserPersonaDisplayLabel({ title: '林深', userName: '林深' }, '未命名'),
    '林深'
);
assert.equal(
    context.getUserPersonaDisplayLabel({ title: '', userName: 'User' }, '未命名'),
    'User'
);

seq = 0;
const legacy = {
    userName: '林深',
    userDescription: '来自现代都市的侦探'
};
context.migrateUserPersonaSettings(legacy, { defaultTitle: '默认设定' });
assert.equal(legacy.userPersonas.length, 1);
assert.equal(legacy.userPersonas[0].userName, '林深');
assert.equal(legacy.userPersonas[0].description, '来自现代都市的侦探');
assert.equal(legacy.userPersonas[0].title, '林深');
assert.equal(legacy.activeUserPersonaId, legacy.userPersonas[0].id);
assert.equal(legacy.userName, '林深');
assert.equal(legacy.userDescription, '来自现代都市的侦探');

seq = 0;
const empty = { userName: 'User', userDescription: '' };
context.migrateUserPersonaSettings(empty, { defaultTitle: '默认设定' });
assert.equal(empty.userPersonas[0].title, '默认设定');

const existing = {
    userName: '旧名字',
    userDescription: '旧描述',
    userPersonas: [
        { id: 'a', title: '校园', userName: '小夏', description: '学生' },
        { id: 'b', title: '侦探', userName: '林深', description: '侦探' },
        { id: 'a', title: '重复', userName: 'x', description: 'dup' }
    ],
    activeUserPersonaId: 'b'
};
context.migrateUserPersonaSettings(existing, { defaultTitle: '默认设定' });
assert.equal(existing.userPersonas.length, 2);
assert.equal(existing.activeUserPersonaId, 'b');
assert.equal(existing.userName, '林深');
assert.equal(existing.userDescription, '侦探');

const missingActive = {
    userPersonas: [{ id: 'only', title: '仅有', userName: '甲', description: '设定甲' }],
    activeUserPersonaId: 'gone'
};
context.migrateUserPersonaSettings(missingActive, { defaultTitle: '默认设定' });
assert.equal(missingActive.activeUserPersonaId, 'only');
assert.equal(missingActive.userName, '甲');

assert.match(source, /id="userPersonaSelect"/);
assert.match(source, /id="userPersonaTitle"/);
assert.doesNotMatch(source, /id="chatUserPersonaSelect"/);
assert.doesNotMatch(source, /id="userPersonaQuickBar"/);
console.log('user-persona-presets.test.mjs ok');

// Form inputs and persona selection preserve the export source and the unsaved form.
Object.assign(context, {
    backupAccessCoordinator: createBackupReadCoordinator(), backupDeferredRenders: new Map(),
    state: { settings: { userName: 'Original', userDescription: 'Description' } },
    dom: { userName: { value: 'Unsaved' }, userDescription: { value: 'Draft description' },
        userPersonaTitle: { value: 'Draft title' }, settingsModal: { classList: { contains: () => false } } },
    _userPersonaFormSyncing: false, t: key => key, showGlassAlert() {},
    getActiveConv: () => null, persistState: () => Promise.resolve(true)
});
for (const name of ['backupMutationBlocked', 'deferBackupRender', 'ensureUserPersonas',
    'getUserPersonaById', 'getActiveUserPersona', 'isUserPersonaSettingsOpen',
    'writeActiveUserPersonaFromForm', 'populateUserPersonaForm', 'fillUserPersonaSelect',
    'renderUserPersonaSelects', 'applyUserPersona', 'addUserPersona', 'onUserPersonaFormInput']) {
    vm.runInContext(extractFunction(name), context);
}
context.ensureUserPersonas();
const beforeRead = JSON.stringify(context.state);
const readLease = await context.backupAccessCoordinator.acquireRead();
context.onUserPersonaFormInput();
context.addUserPersona();
assert.equal(context.applyUserPersona(context.state.settings.activeUserPersonaId), false);
assert.equal(JSON.stringify(context.state), beforeRead);
assert.equal(context.dom.userName.value, 'Unsaved', 'blocked input retains draft text');
readLease.release();
context.onUserPersonaFormInput();
assert.equal(context.state.settings.userName, 'Unsaved');
assert.equal(context.getActiveUserPersona().description, 'Draft description');
console.log('user persona read coordination: draft retention and delayed application passed');

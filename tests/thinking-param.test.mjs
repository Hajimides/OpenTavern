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

assert.match(extractFunction('defaultSettings'), /thinkingEnabled:\s*false/);
assert.match(extractFunction('defaultSettings'), /thinkingType:\s*'enabled'/);
assert.match(source, /id="thinkingEnabled"/);
assert.match(source, /id="thinkingType"/);
assert.match(source, /id="thinkingDetails"/);
assert.match(source, /option value="enabled"/);
assert.match(source, /option value="disabled"/);
assert.match(extractFunction('streamChatWithMessages'), /applyThinkingToPayload\(payload, settings, requestOptions\)/);
assert.match(source, /applyThinkingToPayload\(summaryPayload, settings\)/);
assert.match(source, /applyThinkingToPayload\(fallback, settings\)/);

const context = {
    state: { settings: {} },
    defaultSettings: function() {
        return { thinkingEnabled: false, thinkingType: 'enabled' };
    }
};
vm.createContext(context);
[
    'normalizeThinkingType',
    'ensureThinkingSettings',
    'resolveThinkingTypeForRequest',
    'applyThinkingToPayload'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.normalizeThinkingType('DISABLED'), 'disabled');
assert.equal(context.normalizeThinkingType('enabled'), 'enabled');
assert.equal(context.normalizeThinkingType('auto'), 'enabled');
assert.equal(context.normalizeThinkingType(''), 'enabled');

context.ensureThinkingSettings();
assert.equal(context.state.settings.thinkingEnabled, false);
assert.equal(context.state.settings.thinkingType, 'enabled');

const offPayload = { model: 'test' };
context.applyThinkingToPayload(offPayload, { thinkingEnabled: false, thinkingType: 'disabled' });
assert.equal('thinking' in offPayload, false);

const onPayload = { model: 'test' };
context.applyThinkingToPayload(onPayload, { thinkingEnabled: true, thinkingType: 'enabled' });
assert.equal(onPayload.thinking && onPayload.thinking.type, 'enabled');

const disabledPayload = { model: 'test' };
context.applyThinkingToPayload(disabledPayload, { thinkingEnabled: true, thinkingType: 'disabled' });
assert.equal(disabledPayload.thinking && disabledPayload.thinking.type, 'disabled');

const overridePayload = { model: 'test' };
context.applyThinkingToPayload(
    overridePayload,
    { thinkingEnabled: false, thinkingType: 'enabled' },
    { thinkingEnabled: true, thinkingType: 'disabled' }
);
assert.equal(overridePayload.thinking && overridePayload.thinking.type, 'disabled');

const requestOffPayload = { model: 'test', thinking: { type: 'enabled' } };
context.applyThinkingToPayload(
    requestOffPayload,
    { thinkingEnabled: true, thinkingType: 'enabled' },
    { thinkingEnabled: false }
);
assert.equal('thinking' in requestOffPayload, false);

console.log('thinking-param.test.mjs: ok');

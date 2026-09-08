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

assert.match(extractFunction('defaultSettings'), /requestCotEnabled:\s*true/);
assert.match(extractFunction('defaultSettings'), /reasoningEffortEnabled:\s*false/);
assert.match(extractFunction('defaultSettings'), /reasoningEffort:\s*'medium'/);
assert.match(source, /id="requestCotEnabled"[^>]*checked/);
assert.match(source, /id="reasoningEffortEnabled"/);
assert.match(source, /id="reasoningEffort"/);
['low', 'medium', 'high', 'xhigh', 'max'].forEach(function(level) {
    assert.match(source, new RegExp('option value="' + level + '"'));
});
assert.match(extractFunction('streamChatWithMessages'), /applyReasoningEffortToPayload\(payload, settings, requestOptions\)/);
assert.match(extractFunction('generateSummary'), /applyReasoningEffortToPayload\(summaryPayload, settings\)/);

const context = {
    state: { settings: {} },
    defaultSettings: function() {
        return { reasoningEffortEnabled: false, reasoningEffort: 'medium' };
    }
};
vm.createContext(context);
[
    'normalizeReasoningEffortLevel',
    'ensureReasoningEffortSettings',
    'resolveReasoningEffortForRequest',
    'applyReasoningEffortToPayload'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.normalizeReasoningEffortLevel('HIGH'), 'high');
assert.equal(context.normalizeReasoningEffortLevel('xhigh'), 'xhigh');
assert.equal(context.normalizeReasoningEffortLevel('max'), 'max');
assert.equal(context.normalizeReasoningEffortLevel('auto'), 'medium');
assert.equal(context.normalizeReasoningEffortLevel(''), 'medium');

context.ensureReasoningEffortSettings();
assert.equal(context.state.settings.reasoningEffortEnabled, false);
assert.equal(context.state.settings.reasoningEffort, 'medium');

const offPayload = { model: 'test' };
context.applyReasoningEffortToPayload(offPayload, { reasoningEffortEnabled: false, reasoningEffort: 'high' });
assert.equal('reasoning_effort' in offPayload, false);

const onPayload = { model: 'test' };
context.applyReasoningEffortToPayload(onPayload, { reasoningEffortEnabled: true, reasoningEffort: 'xhigh' });
assert.equal(onPayload.reasoning_effort, 'xhigh');

const overridePayload = { model: 'test' };
context.applyReasoningEffortToPayload(
    overridePayload,
    { reasoningEffortEnabled: false, reasoningEffort: 'low' },
    { reasoningEffortEnabled: true, reasoningEffort: 'max' }
);
assert.equal(overridePayload.reasoning_effort, 'max');

const requestOffPayload = { model: 'test', reasoning_effort: 'high' };
context.applyReasoningEffortToPayload(
    requestOffPayload,
    { reasoningEffortEnabled: true, reasoningEffort: 'high' },
    { reasoningEffortEnabled: false }
);
assert.equal('reasoning_effort' in requestOffPayload, false);

console.log('reasoning-effort.test.mjs: ok');

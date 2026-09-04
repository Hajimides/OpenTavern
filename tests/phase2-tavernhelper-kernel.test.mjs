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

const conversation = {
    id: 'phase2-chat',
    messages: [
        { role: 'user', id: 'u1', content: 'hello', createdAt: 1 },
        { role: 'assistant', id: 'a1', content: 'world', mvuSnapshot: { stat_data: { hp: 3 } }, createdAt: 2 },
        { role: 'system', id: 's1', content: 'hidden' }
    ]
};

const context = {
    console,
    JSON,
    Number,
    String,
    Math,
    Object,
    Array,
    RegExp,
    cloneJsonData: value => JSON.parse(JSON.stringify(value)),
    getMessageDomId: (msg, index) => String(msg && (msg.id || msg.messageId) || index),
    getActiveConv: () => conversation,
    state: { settings: { userName: 'Tester' } },
    isPlainObject: value => !!value && typeof value === 'object' && !Array.isArray(value),
    normalizeMvuData: value => value && typeof value === 'object' ? value : { stat_data: {}, display_data: {}, schema: {}, initialized_lorebooks: {} },
    getMvuPathValue: (root, path) => String(path).split('.').reduce((value, key) => value == null ? undefined : value[key], root),
    getMvuDataForMessage: (conv, id) => {
        if (id == null) return conv.messages.find(item => item.mvuSnapshot)?.mvuSnapshot || { stat_data: {} };
        const msg = conv.messages.find(item => item.id === id);
        return msg && msg.mvuSnapshot || { stat_data: {} };
    },
    replaceMvuDataForMessage: () => true,
    replacePlaceholders: (text, charName, userName) => String(text).replace(/\{\{char\}\}/gi, charName).replace(/\{\{user\}\}/gi, userName),
    document: { dispatchEvent: event => { context.events.push(event); } },
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init.detail; },
    events: [],
    frontendMountedFrames: {},
    frontendFrameSources: {},
    frontendEventNames: { MESSAGE_SENT: 'MESSAGE_SENT' }
};
vm.createContext(context);

['frontendRuntimeBootstrap', 'normalizeFrontendEventName', 'getFrontendRpcContext', 'getFrontendRpcMessage', 'getFrontendRpcMessages', 'getFrontendRpcVariableData', 'unwrapDeclarativeTemplateIife', 'rewriteDeclarativeLodashGet', 'canonicalizeDeclarativeTemplateSource', 'parseDeclarativeScriptLocals', 'resolveDeclarativeTemplateLocals', 'parseDeclarativeTemplateSubset', 'lookupMvuTemplateValue', 'evaluateDeclarativeTemplateCondition', 'renderDeclarativeTemplateSubset', 'replaceMvuPromptMacrosInData', 'substituteFrontendMacros', 'emitTavernEvent']
    .forEach(name => vm.runInContext(extractFunction(name), context));

const rows = context.getFrontendRpcMessages({ convId: conversation.id }, { limit: 2 });
assert.equal(rows.length, 2);
assert.deepEqual(rows.map(row => row.id), ['u1', 'a1']);
assert.equal(rows[1].data.stat_data.hp, 3);
assert.equal(rows[0].mesid, 0);
assert.equal(context.getFrontendRpcMessage({ messageId: 'a1' }, conversation).id, 'a1');

const macroData = { stat_data: { hp: 7 }, display_data: {}, schema: {}, initialized_lorebooks: {} };
assert.equal(context.replaceMvuPromptMacrosInData('{{get_message_variable::stat_data.hp}} / <%= getvar("stat_data.hp") %>', macroData), '7 / 7');
assert.equal(context.substituteFrontendMacros('{{char}}/{{user}}/{{get_message_variable::stat_data.hp}}', { convId: conversation.id }), 'Assistant/Tester/3');

const eventResult = context.emitTavernEvent('MESSAGE_SENT', { messageId: 'u1' });
assert.equal(eventResult, true);
assert.equal(context.events.at(-1).type, 'MESSAGE_SENT');
assert.equal(context.events.at(-1).detail.messageId, 'u1');
assert.equal(context.normalizeFrontendEventName('  MESSAGE_RECEIVED  '), 'MESSAGE_RECEIVED');
assert.equal(context.normalizeFrontendEventName('message_received'), 'MESSAGE_RECEIVED');
assert.equal(context.normalizeFrontendEventName(''), '');

const bootstrap = context.frontendRuntimeBootstrap('token', 'a1', macroData);
assert.match(bootstrap, /eventOn/);
assert.match(bootstrap, /eventOnce/);
assert.match(bootstrap, /substitudeMacros/);
assert.match(bootstrap, /patch:function\(ops\)/);
assert.match(bootstrap, /send_textarea/);

assert.match(source, /case 'eventOn'/);
assert.match(source, /case 'eventOnce'/);
assert.match(source, /case 'eventEmit'/);
assert.match(source, /case 'substituteMacros'/);
assert.match(source, /updateVariablesWith/);
assert.match(source, /getLastMessageId/);
assert.match(source, /window\.tavern_events/);

console.log('phase2-tavernhelper-kernel: all assertions passed');

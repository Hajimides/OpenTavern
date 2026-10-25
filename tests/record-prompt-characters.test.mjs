import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { readRecordPromptCharacters } from '../src/record-prompt-characters.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    let start = html.indexOf('async function ' + name + '(');
    if (start < 0) start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = /\r?\n}\r?\n/.exec(html.slice(start));
    assert.ok(end, name); return html.slice(start, start + end.index + end[0].length);
}
const runtime = vm.createContext({ TextEncoder, DOMException, console });
for (const name of ['isGroupChat', 'getGroupMembers', 'findAvailableGroupSpeaker', 'getActiveGroupSpeaker', 'getCurrentSpeakerCharacter',
    'getCharacterCardText', 'joinGroupCharacterCardFields', 'getEffectiveSystemPrompt', 'getEffectiveSystemPromptForConversation',
    'getEffectivePostHistoryInstructionsForConversation', 'buildSystemPrompt', 'buildGroupSystemPrompt', 'buildPostHistoryInstructionsMessage', 'getRecordCharacterPromptText', 'validateRecordCharacterPromptOptions', 'prepareRecordCharacterPrompt', 'buildRecordCharacterPrompt']) {
    vm.runInContext(extract(name), runtime);
}
// A bounded in-memory read double checks projection/selection and adapter
// contracts. It does not replace the IndexedDB/browser integration test.
function snapshot(input, forbidden = new Set()) {
    const values = new WeakMap(), reads = [];
    function handle(value, path) {
        const result = Object.freeze({ kind: Array.isArray(value) ? 'array' : value && typeof value === 'object' ? 'object' : 'scalar' });
        values.set(result, { value, path }); return result;
    }
    return {
        reads, root: handle(input, ''),
        async field(ref, key) {
            const { value, path } = values.get(ref);
            return Object.hasOwn(value, key) ? handle(value[key], path + '/' + key) : undefined;
        },
        async readFields(ref, names, { maxBytes }) {
            const { value, path } = values.get(ref), data = {}; let bytesRead = 0;
            for (const name of names) if (Object.hasOwn(value, name)) {
                const key = path + '/' + name; reads.push(key);
                assert.ok(!forbidden.has(key), 'Forbidden materialization: ' + key);
                bytesRead += Buffer.byteLength(JSON.stringify(value[name]));
                if (bytesRead > maxBytes) throw Object.assign(new Error('budget'), { code: 'RECORD_READ_BUDGET' });
                data[name] = structuredClone(value[name]);
            }
            return { data, bytesRead };
        },
        async arrayLength(ref) { return values.get(ref).value.length; },
        async arrayPage(ref, { offset, limit }) {
            const { value, path } = values.get(ref);
            return { items: value.slice(offset, offset + limit).map((item, i) => handle(item, path + '/' + (offset + i))) };
        }
    };
}
const card = name => ({ name, system_prompt: 'system {{char}}', post_history_instructions: 'post {{char}}',
    description: 'description', personality: 'personality', scenario: 'scenario', mes_example: 'example', creator_notes: 'notes' });
function fixture() {
    return { settings: { userName: 'Reader', userDescription: 'persona {{user}}', lang: 'en' }, conversations: { chat: {
        id: 'chat', character: card('Primary'), group: { name: 'Group', members: [
            { order: 2, character: card('Alpha') }, { order: 0, character: card('Beta') }, { order: 1, muted: true, character: card('Quiet') }], activeSpeakerName: '' },
        messages: [{ role: 'assistant', speaker: 'Alpha', content: 'body' }, { role: 'assistant', stage: 'second', speaker: 'Beta', content: 'second' }] } } };
}
const scenarios = [
    ['history', () => {}], ['active', c => { c.group.activeSpeakerName = 'beta'; }],
    ['temporary-card', c => { c._nextGroupSpeaker = { name: ' aLPha ', description: 'unused' }; c.group.activeSpeakerName = 'Beta'; }],
    ['temporary-string', c => { c._nextGroupSpeaker = 'Beta'; }],
    ['stored-unavailable', c => { c.group.activeSpeakerName = 'missing'; }],
    ['muted', c => { c.group.activeSpeakerName = 'Quiet'; }],
    ['all-muted', c => { c.group.members.forEach(m => m.muted = true); }],
    ['all-muted-no-primary', c => { c.group.members.forEach(m => m.muted = true); c.character = null; }],
    ['single', c => { delete c.group; }], ['one-member', c => { c.group.members.length = 1; }],
    ['no-card', c => { delete c.group; c.character = null; }],
    ['empty-names', c => { c.group.members.forEach(m => delete m.character.name); }],
    ['object-speaker', c => { c.messages[0].speaker = { name: 'Beta' }; }],
    ['page-boundary', c => { c.messages.push(...Array.from({ length: 205 }, () => ({ role: 'system', content: 'ignored' }))); }]
];
let cases = 0;
const plain = value => JSON.parse(JSON.stringify(value));
for (const [name, configure] of scenarios) for (const language of ['en', 'zh-TW', 'zh-CN']) for (const override of [false, true]) {
    const input = fixture(), conv = input.conversations.chat; configure(conv); input.settings.lang = language;
    if (override) Object.assign(input.settings, { systemPrompt: 'custom {{char}}', postHistoryInstructions: 'custom post {{char}}' });
    runtime.state = input; let calls = [];
    const replace = (text, charName, userName, owner) => {
        calls.push([text, charName, userName, owner?.character?.name ?? (owner?.characterIndex === undefined ? undefined : owner.context.characters[owner.characterIndex].data.name)]);
        return String(text).replaceAll('{{char}}', String(charName)).replaceAll('{{user}}', String(userName));
    };
    runtime.replacePlaceholders = replace;
    const expected = { system: runtime.buildGroupSystemPrompt(conv), post: runtime.buildPostHistoryInstructionsMessage(conv) };
    const expectedCalls = structuredClone(calls), current = runtime.getCurrentSpeakerCharacter(conv);
    const expectedName = current ? current.name : conv.character ? conv.character.name : 'Assistant';
    const storage = snapshot(input), handle = await storage.field(await storage.field(storage.root, 'conversations'), 'chat');
    const projection = await readRecordPromptCharacters(storage, handle);
    assert.equal(projection.charName, expectedName, name);
    assert.equal(projection.currentCharacter?.data.name, current?.name, name);
    runtime.state = new Proxy({}, { get() { throw Error('Legacy state accessed'); } }); calls = [];
    const actual = await runtime.prepareRecordCharacterPrompt({ readPromptCharacters: () => projection }, 'chat', { replacePlaceholders: replace });
    assert.equal(actual.systemPrompt, expected.system, name + '/' + language + '/' + override);
    assert.deepEqual(plain(actual.postHistoryMessage), plain(expected.post), name);
    assert.deepEqual(calls, expectedCalls, 'Callback order/owner: ' + name);
    cases++;
}
const input = fixture(), conv = input.conversations.chat;
input.settings.systemPrompt = 'override'; input.settings.postHistoryInstructions = 'override';
conv._nextGroupSpeaker = { name: 'Alpha', description: 'must not read' };
const forbidden = new Set(['/conversations/chat/_nextGroupSpeaker', '/conversations/chat/character', '/conversations/chat/messages']);
for (let i = 0; i < 3; i++) for (const key of ['system_prompt', 'post_history_instructions', 'avatar', 'extensions']) forbidden.add('/conversations/chat/group/members/' + i + '/character/' + key);
const storage = snapshot(input, forbidden), handle = await storage.field(await storage.field(storage.root, 'conversations'), 'chat');
await readRecordPromptCharacters(storage, handle);
for (const options of [{ maxBytes: 1 }, { maxScan: 1 }]) await assert.rejects(readRecordPromptCharacters(storage, handle, options), { code: 'RECORD_READ_BUDGET' });
const controller = new AbortController(); controller.abort(); await assert.rejects(readRecordPromptCharacters(storage, handle, { signal: controller.signal }), { name: 'AbortError' });
const projection = await readRecordPromptCharacters(storage, handle), view = { readPromptCharacters: () => projection };
await assert.rejects(runtime.prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: () => 'x'.repeat(100), maxOutputBytes: 10 }), { code: 'RECORD_READ_BUDGET' });
await assert.rejects(runtime.prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: async () => 'text' }), { name: 'TypeError' });
await assert.rejects(runtime.prepareRecordCharacterPrompt(view, 'chat', { replacePlaceholders: String, worldInfoByPos: {} }), { name: 'TypeError' });
console.log('record prompt characters contracts:', JSON.stringify({ cases, legacyStateGuard: true, callbackOrder: true, fieldProjection: true, budgets: true,
    browserIntegrationRequired: true }));

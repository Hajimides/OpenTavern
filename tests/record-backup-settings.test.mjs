import assert from 'node:assert/strict';
import { RecordValue as V } from '../src/record-value.mjs';
import { mergeRecordBackupSettings, mergeRecordRegexScripts } from '../src/record-backup-settings.mjs';
import { legacyMergeRecordSettings, legacyMergeRecordRegex } from './helpers/legacy-record-settings.mjs';
const cases = [
    [{}, {}],
    [{ apiKey: 'local', saveApiKey: false, backupIncludeApiKeys: false, sillyTavernPresetLibrary: { local: true } },
        { apiKey: 'remote', saveApiKey: true, backupIncludeApiKeys: true, sillyTavernPresetLibrary: { remote: true }, sillyTavernPreset: { name: 'remote' } }],
    [{ regexScripts: [{ id: 'a', findRegex: 'local' }], regexScriptsEnabled: true, regexScriptsPrompted: false },
        { regexScripts: [{ id: 'a', findRegex: 'remote' }, { findRegex: 'new' }], regexScriptsEnabled: false }],
    [{ globalWorldBookIds: ['old', 'gone', 'old'] }, { globalWorldBookIds: ['new', 'old', '__proto__', 1] }],
    [{ regexScripts: [null, false, 'local'], sillyTavernPreset: false }, { regexScripts: [{ id: 0, findRegex: '0' }, { id: '0', findRegex: 'ignored' }] }]
];
const scripts = [null, false, [], { id: 'a', findRegex: 'x' }, { id: 'a', findRegex: 'other' },
    { findRegex: 'x', replaceString: 'y' }, { replaceString: 'y', findRegex: 'x' }, { findRegex: 'x', replaceString: 'y' },
    { id: false, findRegex: 'false' }, { id: 0, findRegex: 'zero' }, { id: '', findRegex: 'empty' }, { id: null, findRegex: 'empty' }];
let seed = 79219;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
for (let n = 0; n < 75; n++) {
    const local = { regexScripts: Array.from({ length: random() % 8 }, () => scripts[random() % scripts.length]),
        apiKey: 'local', summarizeApiKey: 'local-summary', saveApiKey: false, backupIncludeApiKeys: !!(n % 2),
        globalWorldBookIds: ['old', 'gone'], sillyTavernPresetLibrary: { local: true } };
    if (n % 3) local.regexScriptsEnabled = !!(n % 2);
    if (n % 4) local.regexScriptsPrompted = n % 3 === 0;
    const incoming = { regexScripts: Array.from({ length: random() % 8 }, () => scripts[random() % scripts.length]),
        apiKey: 'remote', saveApiKey: true, ttsApiKey: 'tts', globalWorldBookIds: ['new', 'old'],
        sillyTavernPresetLibrary: { incoming: true }, sillyTavernPreset: { name: 'new' }, custom: { text: '保留' } };
    cases.push([local, incoming]);
}
for (let i = 0; i < cases.length; i++) {
    const [local, incoming] = cases[i];
    const regexExpected = legacyMergeRecordRegex(local.regexScripts, incoming.regexScripts);
    const regexActual = await mergeRecordRegexScripts(V.value(local.regexScripts), V.value(incoming.regexScripts));
    assert.deepEqual({ list: await regexActual.list.native(), added: regexActual.added }, regexExpected, 'regex fixture ' + i);
    for (const apiKeys of [false, true]) for (const globalRegex of [false, true]) {
        const options = { apiKeys, globalRegex, worldBookIds: ['old', 'new'] };
        const expected = legacyMergeRecordSettings(local, incoming, options);
        const actual = await mergeRecordBackupSettings(V.value(local), V.value(incoming), { ...options, worldBookIds: new Set(options.worldBookIds) });
        assert.deepEqual(JSON.parse(JSON.stringify(await actual.native())), expected, `settings ${i} keys=${apiKeys} regex=${globalRegex}`);
    }
}
const bytes = new TextEncoder().encode(JSON.stringify('正'.repeat(1024 * 1024)));
// Same UTF-16 length and FNV bucket (2394077660), different JSON content.
// Hash collisions must never silently discard an imported script.
const collision = await mergeRecordRegexScripts(V.value([{ findRegex: '1f63ac43' }]), V.value([{ findRegex: 'f7f6f11b' }]));
assert.equal(collision.added, 1);
assert.deepEqual(await collision.list.native(), [{ findRegex: '1f63ac43' }, { findRegex: 'f7f6f11b' }]);
const reader = { generationId: 'regex-large', async *readRecord() {
    for (let n = 0; n < bytes.length; n += 240 * 1024) yield bytes.subarray(n, n + 240 * 1024);
} };
const body = V.from(reader, { node: 'json:0000000000000001', kind: 'scalar' });
const native = V.prototype.native;
V.prototype.native = async function() { if (this.ref) throw Error('Large regex materialized'); return native.call(this); };
try {
    const result = await mergeRecordRegexScripts(V.value([{ findRegex: body, replaceString: 'a' }]),
        V.value([{ findRegex: body, replaceString: 'a' }, { findRegex: body, replaceString: 'b' }]));
    assert.equal(result.added, 1); assert.equal((await result.list.items()).length, 2);
} finally { V.prototype.native = native; }
const abort = new AbortController(); abort.abort();
await assert.rejects(mergeRecordRegexScripts(V.value([]), V.value([]), { signal: abort.signal }), { name: 'AbortError' });
await assert.rejects(mergeRecordBackupSettings(V.value({}), V.value({}), { signal: abort.signal }), { name: 'AbortError' });
console.log('Record backup settings: ' + cases.length * 4 + ' settings and ' + cases.length + ' regex differential fixtures, large script comparison and cancellation passed');

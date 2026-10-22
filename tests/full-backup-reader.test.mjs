/**
 * Full backup reader (docs/android-large-backup-revised-plan.md §3): a full backup is parsed
 * scalar by scalar from byte windows. For every input the result equals JSON.parse of the
 * whole text, or both reject it; one scalar over the budget is named; reading failures are
 * told apart from invalid files.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const from = source.slice(Math.max(0, start - 6), start) === 'async ' ? start - 6 : start;
    const next = source.indexOf('\nfunction ', start + marker.length);
    const nextAsync = source.indexOf('\nasync function ', start + marker.length);
    const end = [next, nextAsync].filter((i) => i !== -1).sort((a, b) => a - b)[0];
    return source.slice(from, end).trim();
}

const FUNCTIONS = [
    'makeFullBackupReadError', 'defineParsedProperty', 'createFullBackupParser', 'readFullBackupFile',
    'isFullBackupImportFile', 'describeFullBackupReadError', 'readFullBackupForImport', 'importReadingLabel',
    'readExportBlobSlice', 'peekImportFileText', 'looksLikeOpenTavernFullExport', 'formatExportBytes', 'isExportResourceError'
];

assert.match(source, /var FULL_BACKUP_READ_WINDOW_BYTES = 4 \* 1024 \* 1024;/);
assert.match(source, /var FULL_BACKUP_FRAGMENT_MAX_BYTES = 256 \* 1024 \* 1024;/);

// Built in this realm, so results and JSON.parse share Object.prototype for deep comparison.
function makeApi({ windowBytes = 4 * 1024 * 1024, alerts = [] } = {}) {
    const factory = new Function('env', `
        var FULL_BACKUP_READ_WINDOW_BYTES = env.windowBytes;
        var FULL_BACKUP_FRAGMENT_MAX_BYTES = 256 * 1024 * 1024;
        var IMPORT_JSON_TYPE_PEEK_BYTES = 8 * 1024;
        var t = env.t, alert = env.alert, console = env.console, FileReader = env.FileReader;
        ${FUNCTIONS.map(extractFunction).join('\n')}
        return { ${FUNCTIONS.join(', ')} };
    `);
    return factory({
        windowBytes,
        t: (key) => key === 'import_backup_entry_too_large' ? 'too_large {entry} {limit}'
            : key === 'import_backup_reading' ? 'reading {percent}%' : key,
        alert: (message) => alerts.push(String(message)),
        console: { error() {} },
        FileReader: undefined
    });
}

const api = makeApi();
const encoder = new TextEncoder();
const referenceDecoder = new TextDecoder('utf-8');

// What the old path did: read the file as text (UTF-8, byte order mark dropped) and JSON.parse it.
function reference(bytes) {
    return JSON.parse(referenceDecoder.decode(bytes));
}

function parsePieces(bytes, pieceSize, options) {
    const parser = api.createFullBackupParser(options);
    for (let i = 0; i < bytes.length; i += pieceSize) parser.push(bytes.subarray(i, Math.min(i + pieceSize, bytes.length)));
    return parser.finish();
}

function outcome(fn) {
    try {
        return { ok: true, value: fn() };
    } catch (error) {
        return { ok: false, error };
    }
}

// Same values, same key order, same prototypes; own "__proto__" keys included.
function assertSameParse(actual, expected, label) {
    assert.deepStrictEqual(actual, expected, label);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), label + ' (key order)');
}

const PIECE_SIZES = [1, 2, 3, 5, 7, 64, 4096, Infinity];

function assertEquivalent(text, label, bytes = encoder.encode(text)) {
    const expected = reference(bytes);
    for (const size of PIECE_SIZES) {
        const actual = parsePieces(bytes, Math.min(size, bytes.length || 1));
        assertSameParse(actual, expected, label + ' piece=' + size);
    }
}

// ------------------------------------------------------------------ deterministic random backups
function prng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let x = s;
        x = Math.imul(x ^ (x >>> 15), x | 1);
        x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
}

const TEXT_BITS = ['你好', '世界', '😀', '👩‍💻', 'a', 'Z', ' ', '\n', '\t', '"', '\\', '/', '{', '}', '[', ']', ',', ':',
    '\u0000', '\u001f', ' ', '﻿', 'é', '\ud83d', 'ok', 'data:image/png;base64,iVBORw0KGgo='];

function randomString(rand) {
    let out = '';
    const n = Math.floor(rand() * 12);
    for (let i = 0; i < n; i++) out += TEXT_BITS[Math.floor(rand() * TEXT_BITS.length)];
    return out;
}

function randomValue(rand, depth) {
    const r = rand();
    if (depth > 3 || r < 0.35) {
        const k = Math.floor(rand() * 7);
        if (k === 0) return null;
        if (k === 1) return rand() < 0.5;
        if (k === 2) return Math.floor(rand() * 2000) - 1000;
        if (k === 3) return (rand() - 0.5) * 1e6;
        if (k === 4) return 1.5e-7;
        return randomString(rand);
    }
    if (r < 0.65) {
        const arr = [];
        const n = Math.floor(rand() * 4);
        for (let i = 0; i < n; i++) arr.push(randomValue(rand, depth + 1));
        return arr;
    }
    const obj = {};
    const n = Math.floor(rand() * 4);
    for (let i = 0; i < n; i++) obj[randomString(rand) || 'k' + i] = randomValue(rand, depth + 1);
    return obj;
}

function randomBackup(rand) {
    const conversations = [];
    for (let i = 0; i < 1 + Math.floor(rand() * 4); i++) {
        conversations.push({ id: 'c' + i, title: randomString(rand), messages: [
            { role: 'user', content: randomString(rand) }, { role: 'assistant', content: randomString(rand), extra: randomValue(rand, 1) }
        ] });
    }
    const characters = {};
    for (let i = 0; i < Math.floor(rand() * 4); i++) characters[randomString(rand) || 'card' + i] = { name: randomString(rand), data: randomValue(rand, 1) };
    const worldBooks = {};
    for (let i = 0; i < Math.floor(rand() * 3); i++) worldBooks['wb' + i] = { name: randomString(rand), entries: randomValue(rand, 1) };
    return {
        version: 4, stateSchemaVersion: 1, type: 'opentavern-full-export', messageHistoryVersion: 1,
        exported_at: '2026-10-01T00:00:00.000Z', settings: { lang: 'zh-CN', note: randomString(rand), nested: randomValue(rand, 1) },
        conversations, conversationOrder: conversations.map((c) => c.id), worldBookOrder: Object.keys(worldBooks),
        characters, worldBooks, charactersMigrated: rand() < 0.5
    };
}

{
    const rand = prng(20261001);
    for (let n = 0; n < 60; n++) {
        const backup = randomBackup(rand);
        assertEquivalent(JSON.stringify(backup), 'random compact #' + n);
        assertEquivalent(JSON.stringify(backup, null, 2), 'random pretty #' + n);
    }
}

// ------------------------------------------------------------------ hand-written edge cases
const EDGE_CASES = {
    'empty containers': '{"type":"opentavern-full-export","conversations":[],"characters":{},"worldBooks":{}}',
    'empty object': '{}',
    'whitespace everywhere': ' \r\n\t{ "conversations" :\n[ { "id" : "c1" } ,\t{"id":"c2"} ] , "characters" : { "a" : 1 , "b" : [ ] } }\n ',
    'split fields that are not containers': '{"conversations":null,"characters":"x","worldBooks":12}',
    'old id-keyed conversation map': '{"conversations":{"c1":{"id":"c1","messages":[]},"c2":{"id":"c2"}},"settings":{"a":1}}',
    'duplicate keys keep their first place and last value': '{"a":1,"conversations":[1],"b":2,"a":3,"conversations":[2,3],"characters":{"x":1,"y":2,"x":3}}',
    'integer-like keys': '{"characters":{"b":1,"2":2,"1":3,"a":4},"10":1,"9":2}',
    'unsafe keys at every level': '{"__proto__":{"polluted":1},"constructor":1,"characters":{"__proto__":{"polluted":2},"prototype":3},"worldBooks":{"w":{"__proto__":{"polluted":4}}}}',
    'escapes': '{"conversations":["\\"","\\\\","\\/","\\b\\f\\n\\r\\t","\\u0041\\u4f60\\ud83d\\ude00","x\\\\\\"y"],"k\\"ey":"v","\\u005f_proto__":1}',
    'brackets inside strings': '{"conversations":[{"t":"]}[{,:"},"]"],"characters":{"}":"{","[":"]"}}',
    'numbers and literals': '{"conversations":[0,-0,1e5,-1.25E-3,true,false,null],"n":-12.5e+2,"t":true,"f":false,"z":null}',
    'top-level array': '[{"type":"opentavern-full-export"},1,"x"]',
    'top-level string': '"just a string"',
    'top-level number': ' 42 ',
    'top-level literal': 'null'
};
for (const [label, text] of Object.entries(EDGE_CASES)) assertEquivalent(text, label);

{
    // A byte order mark is dropped, as when the file is read as text.
    const body = encoder.encode('{"type":"opentavern-full-export","conversations":[{"id":"c1"}]}');
    const withBom = new Uint8Array(body.length + 3);
    withBom.set([0xEF, 0xBB, 0xBF]);
    withBom.set(body, 3);
    assertEquivalent(null, 'byte order mark', withBom);
}
{
    // Results never touch Object.prototype, at any level.
    const result = parsePieces(encoder.encode(EDGE_CASES['unsafe keys at every level']), 3);
    assert.equal(Object.getPrototypeOf(result), Object.prototype);
    assert.equal(Object.getPrototypeOf(result.characters), Object.prototype);
    assert.equal(({}).polluted, undefined);
    assert.ok(Object.prototype.hasOwnProperty.call(result, '__proto__'), 'kept as an own key, as JSON.parse does');
    assert.equal(result.characters.prototype, 3);
}

// ------------------------------------------------------------------ invalid inputs are rejected like JSON.parse rejects them
const INVALID = [
    '', ' ', '{', '{"conversations":[', '{"conversations":[{"id":"c1"}', '{"a":1,}', '{"a":1 "b":2}', '{"a" 1}',
    '{a:1}', "{'a':1}", '{"a":}', '{"conversations":[1,]}', '{"conversations":[,1]}', '{"characters":{"x":1,}}',
    '{"characters":{"x"}}', '{"characters":{1:2}}', '{"a":1}}', '{"a":1} x', '{"a":1}{}', '{"a":tru}', '{"a":01}',
    '{"a":1.}', '{"a":"unterminated}', '{"a":"bad \\x escape"}', '{"a":"\u0001 raw control"}', '{"conversations":[1 2]}',
    '{"conversations":[}', '{"conversations":{]}', '{"a":[1,2}]}', '{"a":12abc}', '\u000c{}', '{"a":1:2}', '[1,]', 'nul',
    '{"conversations":[{"x":1}]', '{"settings":{"a":[1,2,3]}', '"﻿"x'
];
for (const text of INVALID) {
    const bytes = encoder.encode(text);
    assert.throws(() => reference(bytes), undefined, 'reference rejects ' + JSON.stringify(text));
    for (const size of [1, 3, Infinity]) {
        assert.throws(() => parsePieces(bytes, Math.min(size, bytes.length || 1)),
            (error) => error.backupReadCode === 'BACKUP_SYNTAX', 'rejects ' + JSON.stringify(text) + ' piece=' + size);
    }
}
{
    // A partial byte order mark is not dropped, and the text after it is invalid.
    for (const bytes of [new Uint8Array([0xEF, 0xBB]), new Uint8Array([0xEF, 0xBB, 0x7B, 0x7D]), new Uint8Array([0xEF, 0x7B, 0x7D])]) {
        assert.throws(() => reference(bytes));
        assert.throws(() => parsePieces(bytes, 1), (error) => error.backupReadCode === 'BACKUP_SYNTAX');
    }
}

// ------------------------------------------------------------------ differential fuzzing on damaged files
{
    const rand = prng(42);
    const insertable = encoder.encode(',:{}[]" x0\\\n');
    let compared = 0;
    for (let n = 0; n < 40; n++) {
        const valid = encoder.encode(JSON.stringify(randomBackup(rand), null, n % 2 ? 1 : 0));
        for (let m = 0; m < 25; m++) {
            let bytes;
            const kind = m % 4;
            const at = Math.floor(rand() * valid.length);
            if (kind === 0) {
                bytes = valid.slice(0, at);
            } else if (kind === 1) {
                bytes = new Uint8Array(valid.length - 1);
                bytes.set(valid.subarray(0, at));
                bytes.set(valid.subarray(at + 1), at);
            } else if (kind === 2) {
                bytes = new Uint8Array(valid.length + 1);
                bytes.set(valid.subarray(0, at));
                bytes[at] = insertable[Math.floor(rand() * insertable.length)];
                bytes.set(valid.subarray(at), at + 1);
            } else {
                // A single damaged byte, possibly inside a multi-byte character.
                bytes = valid.slice();
                bytes[at] = Math.floor(rand() * 256);
            }
            const expected = outcome(() => reference(bytes));
            for (const size of [1, 5, Infinity]) {
                const actual = outcome(() => parsePieces(bytes, Math.min(size, bytes.length || 1)));
                assert.equal(actual.ok, expected.ok, `fuzz #${n}.${m} kind=${kind} piece=${size}: ` +
                    (actual.ok ? 'accepted what JSON.parse rejects' : 'rejected what JSON.parse accepts: ' + actual.error.message));
                if (actual.ok) assertSameParse(actual.value, expected.value, `fuzz #${n}.${m}`);
                else assert.equal(actual.error.backupReadCode, 'BACKUP_SYNTAX');
                compared++;
            }
        }
    }
    assert.equal(compared, 40 * 25 * 3);
}

// ------------------------------------------------------------------ one scalar over the budget is named
{
    const big = 'x'.repeat(200);
    const cases = [
        [{ conversations: [{ id: 'c0' }, { id: 'c1', text: big }] }, 'conversations[1].text'],
        [{ characters: { alice: { text: big } } }, 'characters.alice.text'],
        [{ worldBooks: { wb1: { text: big } } }, 'worldBooks.wb1.text'],
        [{ settings: { text: big } }, 'settings.text'],
        [{ conversations: { old: { text: big } } }, 'conversations.old.text']
    ];
    for (const [value, entry] of cases) {
        const bytes = encoder.encode(JSON.stringify(value));
        for (const size of [1, 16, Infinity]) {
            assert.throws(() => parsePieces(bytes, Math.min(size, bytes.length), { maxFragmentBytes: 128 }), (error) =>
                error.backupReadCode === 'BACKUP_ENTRY_TOO_LARGE' && error.backupReadDetails.path === entry &&
                error.backupReadDetails.limitBytes === 128, entry + ' piece=' + size);
        }
    }
    // The whole file may be far larger than the budget: only single scalars count.
    const many = { type: 'opentavern-full-export', conversations: Array.from({ length: 50 }, (_, i) => ({ id: 'c' + i, text: 'y'.repeat(100) })) };
    const bytes = encoder.encode(JSON.stringify(many));
    assert.ok(bytes.length > 128 * 30);
    assertSameParse(parsePieces(bytes, 4096, { maxFragmentBytes: 128 }), many, 'many small entities');
}

// A single large conversation, preset collection or world book no longer needs
// one large JSON.parse allocation. Its individual fields still obey the budget.
{
    const messages = Array.from({ length: 100 }, (_, i) => ({ role: 'assistant', content: '中😀'.repeat(10),
        responseVersions: [{ message: { content: 'old-' + i } }] }));
    const value = { conversations: [{ id: 'large', messages }], settings: { presets: messages },
        worldBooks: { large: { entries: messages } }, characters: { nested: { entries: messages } } };
    const bytes = encoder.encode(JSON.stringify(value));
    assert.ok(bytes.length > 128 * 100);
    for (const size of [7, 4096, bytes.length]) {
        assertSameParse(parsePieces(bytes, size, { maxFragmentBytes: 128 }), value, 'nested collection split');
    }
    // Nested duplicate keys have the same last-value/first-position semantics.
    assertEquivalent('{"conversations":[{"messages":[{"a":1,"b":2,"a":3,"__proto__":{"x":1}}]}]}', 'nested duplicate');
    const deep = encoder.encode('['.repeat(257) + '0' + ']'.repeat(257));
    assert.throws(() => parsePieces(deep, 13), error => error.backupReadCode === 'BACKUP_DEPTH_TOO_LARGE');
    assertEquivalent('['.repeat(256) + '0' + ']'.repeat(256), 'maximum container depth');
    const failed = api.createFullBackupParser();
    assert.throws(() => failed.push(encoder.encode('{"a": [1,]}')));
    assert.throws(() => failed.finish(), error => error.backupReadCode === 'BACKUP_SYNTAX');
    const closed = api.createFullBackupParser();
    closed.push(encoder.encode('{}')); assert.deepEqual(closed.finish(), {});
    assert.throws(() => closed.push(encoder.encode('{}')));
    assert.throws(() => closed.finish());
}

{
    // A value that goes on into the next window is copied: the parser never keeps (and so never
    // pins) a window it was handed. Shown here by reusing one buffer for every piece.
    const text = JSON.stringify(randomBackup(prng(11)));
    const bytes = encoder.encode(text);
    const parser = api.createFullBackupParser();
    const buffer = new Uint8Array(6);
    for (let i = 0; i < bytes.length; i += buffer.length) {
        const piece = bytes.subarray(i, Math.min(i + buffer.length, bytes.length));
        buffer.set(piece);
        parser.push(buffer.subarray(0, piece.length));
    }
    assertSameParse(parser.finish(), JSON.parse(text), 'one reused buffer');
}

// ------------------------------------------------------------------ reading a file in windows
{
    const backup = randomBackup(prng(7));
    const text = JSON.stringify(backup);
    const file = new Blob([text]);
    const progress = [];
    const small = makeApi({ windowBytes: 37 });
    const result = await small.readFullBackupFile(file, (done, total) => progress.push([done, total]));
    assertSameParse(result, JSON.parse(text), 'file read in 37-byte windows');
    assert.equal(progress.length, Math.ceil(file.size / 37));
    assert.deepEqual(progress.at(-1), [file.size, file.size]);
    assert.ok(progress.every(([done], i) => i === 0 || done > progress[i - 1][0]));
}
{
    // A window that cannot be read, or comes back short, is a read failure, not an invalid file.
    const failing = { size: 10, slice: () => ({ arrayBuffer: () => Promise.reject(Object.assign(new Error('gone'), { name: 'NotReadableError' })) }) };
    await assert.rejects(api.readFullBackupFile(failing), (error) =>
        error.backupReadCode === 'BACKUP_READ_FAILED' && error.backupReadDetails.errorName === 'NotReadableError');
    const short = { size: 10, slice: () => ({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)) }) };
    await assert.rejects(api.readFullBackupFile(short), (error) =>
        error.backupReadCode === 'BACKUP_READ_FAILED' && error.backupReadDetails.reason === 'short_read');
}

// ------------------------------------------------------------------ which files take this path
{
    const full = new Blob(['{"version":4,"stateSchemaVersion":1,"type":"opentavern-full-export","conversations":[]}']);
    assert.equal(await api.isFullBackupImportFile(full), true);
    assert.equal(await api.isFullBackupImportFile(new Blob(['{"type":"opentavern-export","conversations":[]}'])), false);
    const named = new Blob(['{"type":"opentavern-full-export"}']);
    named.name = 'chat.jsonl';
    assert.equal(await api.isFullBackupImportFile(named), false, '.jsonl chats keep their own path');
    assert.equal(await api.isFullBackupImportFile({ name: 'x.json', text: '{}' }), false, 'objects without slice() keep the text path');
    assert.equal(await api.isFullBackupImportFile({ slice() { throw new Error('no'); } }), false);
    // The type must be within the first 8 KiB, as for the 50 MiB exception.
    const late = new Blob(['{"pad":"' + 'p'.repeat(9000) + '","type":"opentavern-full-export"}']);
    assert.equal(await api.isFullBackupImportFile(late), false);
}

// ------------------------------------------------------------------ messages
{
    assert.equal(api.describeFullBackupReadError(api.makeFullBackupReadError('BACKUP_ENTRY_TOO_LARGE',
        { path: 'conversations[3]', limitBytes: 256 * 1024 * 1024 })), 'too_large conversations[3] 256 MiB');
    assert.equal(api.describeFullBackupReadError(api.makeFullBackupReadError('BACKUP_READ_FAILED')), 'import_backup_read_failed');
    assert.equal(api.describeFullBackupReadError(api.makeFullBackupReadError('BACKUP_SYNTAX')), 'import_conv_error');
    assert.equal(api.describeFullBackupReadError(new RangeError('Invalid string length')), 'import_backup_resource_failed');
    assert.equal(api.describeFullBackupReadError(new Error('other')), 'import_conv_error');
    assert.equal(api.importReadingLabel(0, 0), 'reading 0%');
    assert.equal(api.importReadingLabel(50, 200), 'reading 25%');
    assert.equal(api.importReadingLabel(200, 200), 'reading 100%');

    const alerts = [];
    const withAlerts = makeApi({ alerts });
    assert.equal(await withAlerts.readFullBackupForImport(new Blob(['{"type":"opentavern-full-export",'])), null);
    assert.deepEqual(alerts, ['import_conv_error']);
}

// ------------------------------------------------------------------ every new message exists in all three languages
for (const key of ['import_backup_reading', 'import_backup_entry_too_large', 'import_backup_read_failed', 'import_backup_resource_failed']) {
    assert.equal(source.split('\n        ' + key + ': ').length - 1, 3, key + ' in zh-CN, zh-TW and en');
}

console.log('full-backup-reader tests passed');

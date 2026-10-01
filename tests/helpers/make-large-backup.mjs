// Writes a synthetic OpenTavern full backup of about the requested size, for measuring import
// memory on real devices (docs/android-large-backup-revised-plan.md §3.4). The file is written
// piece by piece and never held in memory. Keep the output out of the repository.
//
//   node tests/helpers/make-large-backup.mjs --out /tmp/ot-large.json [--bytes 343360758] [--huge-mib 72] [--seed 1]
//
// Contents: Chinese text with emoji, escapes and base64 image data URLs; one conversation larger
// than 64 MiB; many small conversations; character cards with avatars; world books.
import fs from 'node:fs';
import { once } from 'node:events';

function parseArgs(argv) {
    const args = { bytes: 343360758, hugeMib: 72, seed: 1, out: '' };
    for (let i = 0; i < argv.length; i += 2) {
        const key = argv[i];
        const value = argv[i + 1];
        if (key === '--out') args.out = value;
        else if (key === '--bytes') args.bytes = Number(value);
        else if (key === '--huge-mib') args.hugeMib = Number(value);
        else if (key === '--seed') args.seed = Number(value);
        else throw new Error('Unknown option ' + key);
    }
    if (!args.out) throw new Error('--out is required');
    if (!Number.isSafeInteger(args.bytes) || args.bytes < 1024 * 1024) throw new Error('--bytes must be at least 1 MiB');
    return args;
}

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

const WORDS = ['月光', '柯基', '仪式', '魔法学院', '紫晶', '行囊', '折叠', '你好', '世界', '😀', '🐶', '✨', 'OpenTavern',
    'line\nbreak', 'quote"inside', 'back\\slash', 'tab\tstop', '「引号」', '…', 'é', 'ß'];
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function makeText(rand, approxChars) {
    let out = '';
    while (out.length < approxChars) out += WORDS[Math.floor(rand() * WORDS.length)];
    return out;
}

function makeImage(rand, bytes) {
    let out = 'data:image/png;base64,';
    const chars = Math.ceil(bytes / 3) * 4;
    for (let i = 0; i < chars; i++) out += BASE64[Math.floor(rand() * 64)];
    return out;
}

function makeMessage(rand, index, imageBytes) {
    const message = { role: index % 2 ? 'assistant' : 'user', content: makeText(rand, 200 + Math.floor(rand() * 800)), timestamp: 1790000000000 + index };
    if (imageBytes) message.images = [makeImage(rand, imageBytes)];
    if (message.role === 'assistant' && rand() < 0.3) {
        message.responseVersions = [{ message: { role: 'assistant', content: makeText(rand, 300) } }];
    }
    return message;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const rand = prng(args.seed);
    const out = fs.createWriteStream(args.out);
    let written = 0;
    async function write(text) {
        written += Buffer.byteLength(text);
        if (!out.write(text)) await once(out, 'drain');
    }
    // Each conversation is written as one JSON.stringify, the way the app's export does it.
    async function writeConversation(id, targetBytes, imageBytes, first) {
        const messages = [];
        let size = 0;
        while (size < targetBytes) {
            const message = makeMessage(rand, messages.length, rand() < 0.2 ? imageBytes : 0);
            size += Buffer.byteLength(JSON.stringify(message)) + 1;
            messages.push(message);
        }
        await write((first ? '' : ',') + JSON.stringify({ id, title: '对话 ' + id + ' 🐶', characterId: 'card-' + (messages.length % 8), messages }));
    }

    await write('{"version":4,"stateSchemaVersion":1,"type":"opentavern-full-export","messageHistoryVersion":1,' +
        '"exported_at":"2026-10-01T00:00:00.000Z","settings":' + JSON.stringify({ lang: 'zh-CN', apiKey: '', note: makeText(rand, 2000) }) +
        ',"conversations":[');
    const reserve = 4 * 1024 * 1024;
    const ids = [];
    await writeConversation('huge', args.hugeMib * 1024 * 1024, 256 * 1024, true);
    ids.push('huge');
    while (written < args.bytes - reserve) {
        const id = 'c' + ids.length;
        await writeConversation(id, Math.min(1024 * 1024, args.bytes - reserve - written), 64 * 1024, false);
        ids.push(id);
    }
    await write('],"conversationOrder":' + JSON.stringify(ids) + ',"worldBookOrder":["wb0","wb1"],"characters":{');
    for (let i = 0; i < 8; i++) {
        await write((i ? ',' : '') + JSON.stringify('card-' + i) + ':' + JSON.stringify({ name: '角色 ' + i, description: makeText(rand, 3000), avatar: makeImage(rand, 200 * 1024) }));
    }
    await write('},"worldBooks":{');
    for (let i = 0; i < 2; i++) {
        const entries = Array.from({ length: 50 }, (_, n) => ({ uid: n, key: ['关键词' + n], content: makeText(rand, 500) }));
        await write((i ? ',' : '') + JSON.stringify('wb' + i) + ':' + JSON.stringify({ name: '世界书 ' + i, entries }));
    }
    await write('},"charactersMigrated":true}');
    out.end();
    await once(out, 'finish');
    console.log(JSON.stringify({ out: args.out, bytes: written, conversations: ids.length }));
}

main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
});

// Independent bounded generator for the APK roundtrip fixture. It serializes at
// most one message (including its version) at a time, never the entire archive.
import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const [size, destination] = process.argv.slice(2);
assert.ok(['small', 'large', 'huge'].includes(size));
assert.ok(destination?.startsWith('/tmp/'), 'Synthetic archives belong in /tmp');
const count = size === 'small' ? 2 : size === 'large' ? 48 : 96;
const body = '备'.repeat(size === 'small' ? 4096 : 1024 * 1024) + '份😀\\\"\n';
const file = await open(destination, 'wx');
const hash = createHash('sha256'); let bytes = 0;
async function write(text) {
    const chunk = Buffer.from(text); bytes += chunk.length; hash.update(chunk);
    await file.writeFile(chunk);
}
function user(id, content) {
    return { id, role: 'user', content, createdAt: 1000, userVersions: [{ id: id + '-version', content, createdAt: 1000 }], activeUserVersion: 0 };
}
function assistant(id, content, previous) {
    const message = { id, role: 'assistant', content, createdAt: 1000, stage: 'main' };
    return { ...message, responseVersions: [{ id: id + '-version', createdAt: 1000, message,
        linkedMessages: [], userMessageId: previous.id, userVersionId: previous.id + '-version', userContent: previous.content }], activeResponseVersion: 0 };
}
try {
    const header = { version: 4, stateSchemaVersion: 5, messageHistoryVersion: 3,
        type: 'opentavern-full-export', exported_at: new Date().toISOString(),
        settings: { language: 'en', saveApiKey: false, backupIncludeApiKeys: false,
            userName: 'APK roundtrip 用户😀', model: 'roundtrip-model', globalWorldBookIds: [] } };
    await write(JSON.stringify(header).slice(0, -1) + ',"conversations":[');
    await write(JSON.stringify({ id: 'apk-control', title: 'APK roundtrip control', createdAt: 1000, updatedAt: 1000,
        messages: [user('control-u', 'control 用户😀')] }));
    for (let c = 0; c < 2; c++) {
        const id = `apk-large-${c}`;
        await write(',' + JSON.stringify({ id, title: `APK roundtrip ${c}`, createdAt: 1000, updatedAt: 1000 }).slice(0, -1) + ',"messages":[');
        for (let i = 0; i < count; i++) {
            const previous = user(`${id}-u-${i}`, `question-${i}`);
            if (i) await write(',');
            await write(JSON.stringify(previous)); await write(',');
            await write(JSON.stringify(assistant(`${id}-a-${i}`, `${id}/${i}:` + body, previous)));
        }
        await write(']}');
    }
    const tail = { conversationOrder: ['apk-control', 'apk-large-0', 'apk-large-1'], worldBookOrder: ['apk-world'],
        characters: { 'apk-character': { id: 'apk-character', name: '往返角色😀', description: '角色描述', personality: '耐心', scenario: '验证场景', first_mes: '你好', mes_example: '', creator_notes: '' } },
        worldBooks: { 'apk-world': { id: 'apk-world', name: '往返世界书', entries: [{ id: 0, uid: 0, key: ['验证'], content: '世界书内容😀', enabled: true }] } }, charactersMigrated: true };
    await write('],' + JSON.stringify(tail).slice(1));
    await file.sync();
    console.log(JSON.stringify({ destination, bytes, sha256: hash.digest('hex'), messages: 1 + count * 4, assistantVersions: count * 2 }));
} finally {
    await file.close();
}

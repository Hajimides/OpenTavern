import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createFullBackupReadView } from '../src/full-backup-view.mjs';
import { writeFullBackupStream } from '../src/full-backup-stream.mjs';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
const longText = '汉字 😀\\"\n'.repeat(40000);
for (const includeApiKeys of [false, true]) for (const saveApiKey of [false, true]) {
    for (const saveTtsApiKey of [false, true]) for (const readOnly of [false, true]) {
        const state = { settings: { apiKey: 'main-secret', summarizeApiKey: 'summary-secret', ttsApiKey: 'tts-secret',
            saveApiKey, saveTtsApiKey, sillyTavernPreset: { legacy: true },
            sillyTavernPresetLibrary: { version: readOnly ? 999 : 1, items: [{ preset: { content: longText } }] },
            optional: undefined, globalWorldBookIds: ['book', 'book'] },
            conversations: { a: { id: 'a', messages: [{ content: longText, responseVersions: [{ content: longText }] }] },
                empty: { id: 'empty', placeholder: true } },
            conversationOrder: ['missing', 'a', 'empty'], worldBookOrder: ['book'],
            characters: { card: { description: longText } }, worldBooks: { book: { entries: {} } }, _charactersMigrated: true };
        const before = JSON.stringify(state);
        const runtime = vm.createContext({ state, ensureSillyTavernPresetLibrary() {},
            getGlobalWorldBookIds: () => ['book'], presetLibraryIsReadOnly: () => readOnly });
        for (const name of ['getSafeSettingsForPersist', 'backupSettings']) vm.runInContext(extract(name), runtime);
        const view = createFullBackupReadView(state, { stateSchemaVersion: 5, messageHistoryVersion: 1,
            exportedAt: 'fixed-time', includeApiKeys, globalWorldBookIds: ['book'], presetLibraryReadOnly: readOnly,
            isPlaceholderConversation: conv => !!conv.placeholder });
        assert.equal(view.settings.sillyTavernPresetLibrary, state.settings.sillyTavernPresetLibrary,
            'large preset containers are shared under the lease, never deep copied');
        assert.equal(view.conversations[0], state.conversations.a);
        assert.equal(view.characters, state.characters);
        assert.equal(view.worldBooks, state.worldBooks);
        assert.equal(JSON.stringify(view.settings), JSON.stringify(runtime.backupSettings(includeApiKeys)),
            'secret filtering and unknown preset compatibility match the legacy export');
        assert.equal(JSON.stringify(state), before, 'the source view does not normalize or mutate state');
        assert.deepEqual(view.conversationOrder, ['a']);
        // One representative stream verifies the shared references produce the same complete JSON.
        if (includeApiKeys && saveApiKey && saveTtsApiKey && !readOnly) {
            const chunks = [];
            await writeFullBackupStream(view, async (bytes, offset) => {
                chunks.push(Buffer.from(bytes)); return { success: true, writtenBytes: offset + bytes.length };
            });
            assert.equal(Buffer.concat(chunks).toString(), JSON.stringify(view));
        }
    }
}
console.log('full backup read view: legacy key policy, shared large fields and streamed equivalence passed');

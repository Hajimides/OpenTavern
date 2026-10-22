/**
 * A shallow export view over canonical application state, not a snapshot.
 * The caller must finish hydration/migrations and hold a source read lease until
 * serialization ends. Nested objects and immutable strings are deliberately shared.
 */
export function createFullBackupReadView(state, {
    stateSchemaVersion, messageHistoryVersion, includeApiKeys = false,
    exportedAt = new Date().toISOString(), isPlaceholderConversation,
    globalWorldBookIds, presetLibraryReadOnly = false
}) {
    if (!state || !state.settings || !Array.isArray(state.conversationOrder)
        || typeof isPlaceholderConversation !== 'function' || !Array.isArray(globalWorldBookIds)) {
        throw new TypeError('A hydrated backup source and filtering policy are required');
    }
    const conversations = state.conversationOrder.map(id => state.conversations[id])
        .filter(conv => conv && !isPlaceholderConversation(conv));
    const settings = Object.assign({}, state.settings);
    settings.globalWorldBookIds = globalWorldBookIds.slice();
    if (settings.sillyTavernPresetLibrary && !presetLibraryReadOnly) delete settings.sillyTavernPreset;
    if (!includeApiKeys || !settings.saveApiKey) {
        settings.apiKey = '';
        settings.summarizeApiKey = '';
    }
    if (!includeApiKeys || !settings.saveTtsApiKey) settings.ttsApiKey = '';
    return {
        version: 4,
        stateSchemaVersion,
        type: 'opentavern-full-export',
        messageHistoryVersion,
        exported_at: exportedAt,
        settings,
        conversations,
        conversationOrder: conversations.map(conv => conv.id),
        worldBookOrder: state.worldBookOrder || [],
        characters: state.characters || {},
        worldBooks: state.worldBooks || {},
        charactersMigrated: !!state._charactersMigrated
    };
}

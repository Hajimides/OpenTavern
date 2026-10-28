import { openRecordSnapshot } from './record-snapshot-reader.mjs';
import { createRecordMessageEventConsumer as createMessageEventConsumer } from './record-message-event.mjs';
import { completeRecordMessageMutation } from './record-message-completion.mjs';
import { openOwnedRecordStore } from './record-store-owner.mjs';
import { createJsonRecordTreeReader, createJsonRecordTreeWriter, stageJsonRecordTree } from './json-record-tree.mjs';
import { planRecordBackupRestore, stageRecordBackupMerge } from './record-backup-merge.mjs';
import { compareRecordBackupRegex, createRecordBackupSettingsResolver } from './record-backup-settings.mjs';
import { createRecordConversationPreparation } from './record-conversation-prepare.mjs';
import { openRecordEditSession } from './record-edit-session.mjs';
import { acquireRecordBackupSource } from './record-backup-source.mjs';
import { normalizeRecordSnapshot, RECORD_NORMALIZATION_VERSION } from './record-snapshot-normalize.mjs';
import { captureRecordSnapshotValue } from './record-snapshot-patch.mjs';
import { createRecordConversationView } from './record-conversation-view.mjs';
import { renderConversationDirectoryRows as renderDirectoryRows } from './conversation-directory.mjs';
import { renderConversationMessageRow as renderMessageRow } from './conversation-message-row.mjs';
import { createRecordConversationController as createConversationController } from './record-conversation-controller.mjs';
import { mountRecordConversationPane as mountConversationPane } from './record-conversation-pane.mjs';
import { planRecordMessageDelete } from './record-message-delete.mjs';
import { planRecordMessageEdit } from './record-message-edit.mjs';
import { planRecordUserMessage } from './record-user-send.mjs';
import { planRecordAssistantMessage } from './record-assistant-message.mjs';
import { planRecordRegenerationRestore, planRecordRegenerationStart } from './record-regeneration.mjs';
import { planRecordContinue } from './record-continue.mjs';
import { planRecordFavoriteToggle, planRecordGreetingSwipe } from './record-message-actions.mjs';
import { createRecordStateSync as createStateSync } from './record-state-sync.mjs';
import { RECORD_CONVERSATION_PLANNER_FIELDS, RECORD_STATE_MAP_SECTIONS, RECORD_STATE_PLAIN_SECTIONS, readRecordStartupState } from './record-startup-state.mjs';
import { planRecordSummaryCommit, planRecordSummaryConfirm, planRecordSummaryDelete, planRecordSummaryEdit } from './record-summaries.mjs';
import { readRecordMessageEvent as readMessageEvent } from './record-message-event.mjs';
import { planRecordResponseSwitch } from './record-response-switch.mjs';
import { planRecordMvuInitialization } from './record-mvu-initialize.mjs';
import { planRecordMvuReplace, captureRecordMvuValue } from './record-mvu-replace.mjs';
import { captureRecordFrontendMvuWrite, computeRecordFrontendMvuWrite } from './record-frontend-mvu-write.mjs';

export function createRecordMessageEventConsumer(options) { return createMessageEventConsumer(options); }
export function readRecordMessageEvent(snapshot, target, options) { return readMessageEvent(snapshot, target, options); }
export function createRecordStateSync(options) { return createStateSync(options); }
// Record-mode memory state (small sections + conversation shells) and a sync
// primed with exactly what was read, so the first save writes only edits.
export async function openRecordStateSession(application, options = {}) {
    const lease = await application.acquireRead({ signal: options.signal });
    let loaded;
    try { loaded = await readRecordStartupState(lease.snapshot, options); } finally { await lease.release(); }
    const sync = createStateSync({ plain: [...RECORD_STATE_PLAIN_SECTIONS], maps: [...RECORD_STATE_MAP_SECTIONS],
        nested: [{ section: 'conversations', exclude: [...RECORD_CONVERSATION_PLANNER_FIELDS] }] });
    sync.prime(loaded.state);
    return Object.freeze({ state: loaded.state, sync, bytesRead: loaded.bytesRead, messageCounts: loaded.messageCounts, plannerFields: RECORD_CONVERSATION_PLANNER_FIELDS });
}

export function captureFrontendMvuWrite(request) { return captureRecordFrontendMvuWrite(request); }

export function renderConversationDirectoryRows(rows, options) { return renderDirectoryRows(rows, options); }
export function renderConversationMessageRow(row, options) { return renderMessageRow(row, options); }
export function createRecordConversationController(options) { return createConversationController(options); }
export function mountRecordConversationPane(options) { return mountConversationPane(options); }

const fail = (code, message) => Object.assign(new Error(message), { code });
const check = signal => { if (signal?.aborted) throw new DOMException('Application opening cancelled', 'AbortError'); };
const startupSettings = ['lang', 'uiTheme', 'lowPowerMode', 'startupView', 'showReplyAvatar',
    'showMsgTokenUsage', 'submitWithCmdEnter', 'streamEnabled'];
const dictionary = value => value && typeof value === 'object' && !Array.isArray(value);

// Whether an edit keeps a conversation's empty MVU evidence. The marker scan
// reads settings.globalWorldBookIds, world books and, in the conversation, its
// cards, world info, mvu and the content/swipes of messages; anything else
// cannot add a marker.
// Text entering those messages must be a marker-free literal or come from text
// of the same history, which was already scanned.
const mvuMarker = /<(?:UpdateVariable|JSONPatch|json_patch|initvar)\b/i;
const unscannedConversationFields = new Set(['updated', 'created', 'name', 'title', 'titleCustom', 'autoPlaceholder', 'userPersonaId', 'authorsNote',
    'participantsUpdatedAt', 'worldInfoActivationOverride', '_lastRenderedVisibleCount', '_historyWindow', '_historyScrollHandler', '_showAllMessages', '_wiCache',
    '_wiTimedEffects', '_wiBudgetWarning', 'favoriteMessageIds', 'summaries', '_continueHideMsgId', '_pendingResponseRegeneration',
    '_recordContinueRestore', '_nextGroupSpeaker', 'stLocalVars']);
const scannedMessageFields = new Set(['content', 'swipes']);
const unscannedSections = new Set(['activeConvId', 'conversationOrder', 'worldBookOrder', 'charactersMigrated', 'characters']);
function markerFree(value) {
    try { return !mvuMarker.test(JSON.stringify(value) ?? ''); } catch { return false; }
}
function keepsEmptyMvu(edit, key) {
    const { path } = edit;
    if (unscannedSections.has(path[0])) return true;
    if (path[0] === 'settings') return path.length > 1 && path[1] !== 'globalWorldBookIds';
    if (path[0] !== 'conversations' || path.length < 2) return false;
    if (path[1] !== key) return true;
    if (path.length < 3) return false;
    if (unscannedConversationFields.has(path[2])) return true;
    if (path[2] !== 'messages') return false;
    if (path.length > 4 && !scannedMessageFields.has(path[4])) return true;
    if (edit.op === 'remove') return true;
    if (edit.op === 'set') return markerFree(edit.value);
    if (edit.op === 'splice') return markerFree(edit.items);
    if (edit.op !== 'copy') return false;
    const from = edit.from;
    if (from[0] !== 'conversations' || from[1] !== key || from[2] !== 'messages') return false;
    // A whole row, or a history text, moved within the scanned history.
    return from.length === 3 ? path.length === 3 : from.length === 4 ? path.length <= 4 : scannedMessageFields.has(from[4]);
}

// Explicit application boundary. No import-time DB access and no hydrated state
// object. Before confirming empty, the host must inspect its legacy fallback
// sources; an empty IDB alone cannot authorize overwriting recoverable data.
// onProgress reports a first migration and normalization, which can take a
// while: { stage: 'migrate', phase, records, bytes } and { stage: 'normalize',
// conversations, total }.
export async function openRecordApplication({ databaseName, confirmedEmpty = false,
    createInitialSnapshot, importSnapshot, writerId = '', readCache, normalization = {}, signal, onProgress } = {}) {
    check(signal);
    const store = await openOwnedRecordStore({ databaseName, readCache });
    let session, initialStage, initialPublished = false, migration, recovery, maintenanceError = null;
    try {
        check(signal);
        // Recovery failure need not turn readable published data into an empty
        // startup. Surface it for maintenance retry; migration/read errors fail.
        // Startup only marks abandoned stages: freeing a large interrupted
        // migration takes long, and nothing reads them. Background collection
        // (collectObsolete) sweeps them.
        try { recovery = await store.recoverAbandonedOwners({ signal, reclaim: false }); }
        catch (error) { check(signal); maintenanceError = error; }
        const report = event => { if (typeof onProgress === 'function') try { onProgress(event); } catch (_) {} };
        migration = await store.migrateLegacySnapshot({ writerId, signal, snapshot: importSnapshot,
            onProgress: event => report({ stage: 'migrate', ...event }) }); check(signal);
        if (!migration.head) {
            if (confirmedEmpty !== true || typeof createInitialSnapshot !== 'function') {
                throw fail('RECORD_EMPTY_UNCONFIRMED', 'Confirm all startup sources are empty before initializing');
            }
            const seed = captureRecordSnapshotValue(await createInitialSnapshot()); check(signal);
            // Only an empty application shell may use this path. Existing user
            // data belongs to migration/import with their own validation rules.
            if (!dictionary(seed) || ['conversations', 'characters', 'worldBooks'].some(name =>
                !dictionary(seed[name]) || Object.keys(seed[name]).length) ||
                !Array.isArray(seed.conversationOrder) || seed.conversationOrder.length ||
                !Array.isArray(seed.worldBookOrder) || seed.worldBookOrder.length || seed.activeConvId !== null ||
                !dictionary(seed.settings)) throw fail('RECORD_INITIAL_INVALID', 'Initial snapshot must contain empty application collections');
            initialStage = await store.createStaging({ expectedHead: null, writerId });
            const writer = createJsonRecordTreeWriter(initialStage, { signal });
            // An empty shell has nothing to normalize.
            await writer.finish(await writer.value({ ...seed, recordNormalizationVersion: RECORD_NORMALIZATION_VERSION })); check(signal);
            const head = await initialStage.publish(); initialPublished = true;
            migration = { status: 'initialized', head, legacyRetained: false };
        }
        // Conversations are normalized once, after migration and before any edit.
        const normalized = await normalizeRecordSnapshot(store, migration.head, { ...normalization, writerId, signal,
            onProgress: (conversations, total) => report({ stage: 'normalize', conversations, total }) }); check(signal);
        if (normalized) migration = { ...migration, head: normalized, normalized: true };
        session = await openRecordEditSession(store, { head: migration.head, writerId }); check(signal);
    } catch (error) {
        if (initialStage && !initialPublished) {
            try { await initialStage.discard(); } catch (cleanupError) { error.cleanupError = cleanupError; }
        }
        if (session) session.close();
        await store.close(); throw error;
    }
    const leases = new Set(), failedReleases = new Set();
    let closed = false, closing, acquiring = 0, maintaining = false;
    const ensureOpen = () => { if (closed || closing) throw fail('RECORD_CLOSED', 'Record application is closed'); };
    const ensureWritable = () => { ensureOpen(); if (maintaining) throw fail('RECORD_BUSY', 'Storage maintenance is in progress'); };
    function ownLease(lease) {
        let released = false, releasing;
        const owned = Object.freeze({ ...lease,
            release() {
                if (released) return Promise.resolve();
                if (releasing) return releasing;
                releasing = Promise.resolve().then(() => lease.release()).then(() => {
                    released = true; leases.delete(owned); failedReleases.delete(owned);
                }).catch(error => { failedReleases.add(owned); throw error; }).finally(() => { releasing = null; });
                return releasing;
            }
        });
        leases.add(owned); return owned;
    }
    async function acquire(run) {
        ensureWritable(); acquiring++;
        try { return ownLease(await run()); } finally { acquiring--; }
    }
    // Bounded, session-local evidence from explicit initialization. It is valid
    // for one revision and moves to the next only through enqueueEdits, for the
    // conversations those edits cannot give a marker; reload cannot inherit it.
    const emptyMvuKeys = new Set(); let emptyMvuRevision = -1;
    function preparedEmpty(key, revision) { return emptyMvuRevision === revision?.revision && emptyMvuKeys.has(key); }
    function rememberEmpty(key, revision) {
        if (emptyMvuRevision !== revision.revision) { emptyMvuKeys.clear(); emptyMvuRevision = revision.revision; }
        emptyMvuKeys.delete(key); emptyMvuKeys.add(key);
        if (emptyMvuKeys.size > 128) emptyMvuKeys.delete(emptyMvuKeys.values().next().value);
    }
    function enqueueEdits(operations, options) {
        const before = session.status().revision.revision, revision = session.enqueue(operations, options);
        if (revision.revision !== before) {
            if (emptyMvuRevision === before) {
                for (const key of [...emptyMvuKeys]) if (!operations.every(edit => keepsEmptyMvu(edit, key))) emptyMvuKeys.delete(key);
            } else emptyMvuKeys.clear();
            emptyMvuRevision = revision.revision;
        }
        return revision;
    }
    const acquireRead = options => acquire(() => session.acquireRead(options));
    const acquireCommittedRead = ({ head, signal } = {}) => {
        if (!head || typeof head.generationId !== 'string' || typeof head.commitId !== 'string' || !Number.isSafeInteger(head.revision)) throw new TypeError('Published head required');
        const captured = Object.freeze({ ...head });
        return acquire(async () => {
            const snapshot = await openRecordSnapshot(store, { head: captured, signal });
            return { snapshot, head: snapshot.head, release: () => snapshot.close() };
        });
    };
    const acquireBackup = options => acquire(() => session.acquireBackup(options));
    // The last published head without flushing: for an emergency copy while
    // saves fail. Queued edits are not in it; memory sections can be.
    const acquirePublishedBackup = options => acquire(() => acquireRecordBackupSource(store, { ...options, head: session.status().head }));
    const acquireConversationView = async options => {
        const lease = await acquireRead(options);
        return createRecordConversationView(lease, { emptyMvuKeys: emptyMvuRevision === lease.revision.revision ? [...emptyMvuKeys] : [] });
    };
    async function enqueuePlannedChange(planner, { expectedRevision, ...options } = {}) {
        ensureWritable(); session.enqueue([], { expectedRevision }); acquiring++;
        let lease;
        try {
            lease = await acquireRead({ signal: options.signal });
            const plan = await planner(lease.snapshot, options);
            // Release before enqueue so a release error cannot be mistaken for
            // a failed edit and cause the same version insertion to be retried.
            await lease.release(); lease = null;
            ensureWritable(); check(options.signal);
            if (options.beforeEnqueue && options.beforeEnqueue()?.then) throw new TypeError('Synchronous write authorization required');
            const revision = enqueueEdits(plan.operations, { expectedRevision });
            return { revision, changed: plan.changed, effects: plan.effects, ...(plan.emptyMvu ? { emptyMvu: true } : {}) };
        } catch (error) {
            if (lease) try { await lease.release(); } catch (cleanupError) { failedReleases.add(lease); error.cleanupError = cleanupError; }
            throw error;
        } finally { acquiring--; }
    }
    const enqueueMessageMutation = (planner, options) => {
        const captured = { ...options, replay: { ...options?.replay }, preview: { ...options?.preview }, summaries: { ...options?.summaries } };
        return enqueuePlannedChange(async (snapshot, request) => completeRecordMessageMutation(snapshot, await planner(snapshot, request), request), captured);
    };
    const enqueueMessageEdit = options => enqueueMessageMutation(planRecordMessageEdit, options);
    const enqueueMessageDelete = options => {
        const captured = { ...options, summaries: { ...options?.summaries }, replay: { ...options?.replay },
            allowEmpty: preparedEmpty(options.conversationKey, options.expectedRevision) };
        return enqueuePlannedChange(planRecordMessageDelete, captured).then(change => {
            if (change.emptyMvu) rememberEmpty(captured.conversationKey, change.revision);
            return change;
        });
    };
    const enqueueResponseSwitch = options => enqueueMessageMutation(planRecordResponseSwitch, options);
    const enqueueMvuInitialization = async options => {
        const captured = { ...options, worldInfo: { ...options?.worldInfo }, replay: { ...options?.replay } };
        // The history was scanned without a marker and has not gained one since.
        if (captured.force !== true && preparedEmpty(captured.conversationKey, captured.expectedRevision)) {
            ensureWritable(); const revision = session.enqueue([], { expectedRevision: captured.expectedRevision }); check(captured.signal);
            if (captured.beforeEnqueue && captured.beforeEnqueue()?.then) throw new TypeError('Synchronous write authorization required');
            return { revision, changed: false, effects: {}, emptyMvu: true };
        }
        return enqueuePlannedChange(planRecordMvuInitialization, captured).then(change => {
            if (change.emptyMvu) rememberEmpty(captured.conversationKey, change.revision);
            return change;
        });
    };
    const enqueueUserMessage = options => enqueuePlannedChange(planRecordUserMessage, { ...options, replay: { ...options?.replay }, preview: { ...options?.preview },
        attachments: Array.isArray(options?.attachments) ? options.attachments.slice() : options?.attachments });
    const enqueueAssistantMessage = options => enqueuePlannedChange(planRecordAssistantMessage, { ...options, seed: { ...options?.seed } });
    const enqueueRegenerationStart = options => enqueuePlannedChange(planRecordRegenerationStart, { ...options, replay: { ...options?.replay }, preview: { ...options?.preview } });
    const enqueueRegenerationRestore = options => enqueuePlannedChange(planRecordRegenerationRestore, { ...options, replay: { ...options?.replay }, preview: { ...options?.preview } });
    const enqueueContinue = options => enqueuePlannedChange(planRecordContinue, { ...options, replay: { ...options?.replay }, preview: { ...options?.preview } });
    const enqueueFavoriteToggle = options => enqueuePlannedChange(planRecordFavoriteToggle, { ...options });
    const enqueueGreetingSwipe = options => enqueuePlannedChange(planRecordGreetingSwipe, { ...options, mvu: { ...options?.mvu, worldInfo: { ...options?.mvu?.worldInfo },
        replay: { ...options?.mvu?.replay } }, preview: { ...options?.preview } });
    const enqueueSummaryCommit = options => enqueuePlannedChange(planRecordSummaryCommit, { ...options, sources: Array.isArray(options?.sources) ? structuredClone(options.sources) : options?.sources,
        generatedWith: options?.generatedWith && structuredClone(options.generatedWith), coverage: { ...options?.coverage }, preview: { ...options?.preview } });
    const enqueueSummaryConfirm = options => enqueuePlannedChange(planRecordSummaryConfirm, { ...options, coverage: { ...options?.coverage }, preview: { ...options?.preview } });
    const enqueueSummaryEdit = options => enqueuePlannedChange(planRecordSummaryEdit, { ...options });
    const enqueueSummaryDelete = options => enqueuePlannedChange(planRecordSummaryDelete, { ...options });
    const enqueueMvuReplace = options => {
        const captured = { ...options, value: captureRecordMvuValue(options.value), replay: { ...options.replay },
            allowEmpty: preparedEmpty(options.conversationKey, options.expectedRevision) };
        return enqueuePlannedChange(planRecordMvuReplace, captured).then(change => {
            // Manual checkpoints/updated timestamps cannot introduce MVU markers.
            if (change.emptyMvu) rememberEmpty(captured.conversationKey, change.revision);
            return change;
        });
    };
    const enqueueFrontendMvu = options => {
        // Capture the wire payload and all options before opening any lease.
        const request = captureRecordFrontendMvuWrite(options), captured = { ...options,
            target: { ...options.target }, variables: { ...options.variables, mvu: { ...options.variables?.mvu } }, replay: { ...options.replay } };
        return performFrontendMvu(request, captured);
    };
    async function performFrontendMvu(request, options) {
        const { identity, expectedRevision, normalizeData, applyContent, mergeData, applyPatch, authorize, signal } = options;
        if (typeof authorize !== 'function') throw new TypeError('Explicit write authorization required');
        const verify = target => { check(signal); if (authorize(target) !== true) throw new Error('Record variable write authorization denied'); };
        ensureWritable(); session.enqueue([], { expectedRevision }); verify();
        let view, target, computed;
        try {
            view = await acquireConversationView({ signal });
            await view.resolveFrontendIdentity(identity, { signal }); verify();
            let current;
            if (request.method === 'updateVariablesWith' || request.method === 'patchMvuData') {
                current = (await view.readFrontendVariablesForIdentity(identity,
                    { ...options.variables, normalizeData, applyContent, signal })).data;
            }
            computed = computeRecordFrontendMvuWrite(request, current, { normalizeData, mergeData, applyPatch });
            if (computed.changed) { target = await view.readFrontendWriteTarget(identity, { ...options.target, signal }); verify(target); }
            await view.release(); view = null;
            verify(target); session.enqueue([], { expectedRevision });
            if (!computed.changed) return { changed: false, result: computed.result, effects: {}, revision: session.status().revision };
            const change = await enqueueMvuReplace({ conversationKey: target.conversationKey, messageIndex: target.messageIndex,
                value: computed.value, expectedRevision, normalizeData, applyContent, signal, replay: options.replay,
                beforeEnqueue: () => verify(target) });
            return { ...change, result: computed.result, target };
        } finally { if (view) await view.release(); }
    }
    async function acquireStartup({ settingsFields = startupSettings, maxSettingsBytes = 128 * 1024, signal } = {}) {
        const lease = await acquireRead({ signal }), snapshot = lease.snapshot;
        try {
            const metadata = await snapshot.readFields(snapshot.root,
                ['stateSchemaVersion', 'messageHistoryVersion', 'activeConvId', 'charactersMigrated', '_charactersMigrated'], { maxBytes: 8192 });
            const settingsHandle = await snapshot.field(snapshot.root, 'settings');
            if (settingsHandle && settingsHandle.kind !== 'object') throw fail('RECORD_SNAPSHOT_FORMAT', 'Settings must be an object');
            const settings = settingsHandle ? await snapshot.readFields(settingsHandle, settingsFields, { maxBytes: maxSettingsBytes })
                : { data: {}, present: Object.freeze([]), bytesRead: 0 };
            // Pages contain only opaque entity handles. Callers explicitly read
            // the requested headers, then messages/versions when needed.
            const conversations = await snapshot.collection('conversations', { orderField: 'conversationOrder' });
            const characters = await snapshot.collection('characters');
            const worldBooks = await snapshot.collection('worldBooks', { orderField: 'worldBookOrder' });
            check(signal);
            return Object.freeze({ ...lease, metadata, settings, settingsHandle, conversations, characters, worldBooks });
        } catch (error) {
            try { await lease.release(); }
            catch (cleanupError) { failedReleases.add(lease); error.cleanupError = cleanupError; }
            throw error;
        }
    }
    async function retryCleanup() {
        ensureWritable(); acquiring++;
        try {
            const cleaned = await session.retryCleanup();
            for (const lease of failedReleases) await lease.release();
            return cleaned && !failedReleases.size;
        } finally { acquiring--; }
    }
    async function maintain({ retireLegacy = false, signal } = {}) {
        ensureWritable();
        const status = session.status();
        if (acquiring || status.saving || status.pendingOperations || status.pendingReleases) {
            throw fail('RECORD_BUSY', 'Finish pending application work before maintenance');
        }
        maintaining = true;
        try {
            const abandoned = await store.recoverAbandonedOwners({ signal });
            const obsolete = await store.collectObsoleteGenerations({ expectedHead: status.head, signal });
            const legacy = retireLegacy === true ? await store.retireLegacySnapshot({ expectedHead: status.head, signal }) : null;
            if (legacy) migration = { ...migration, legacyRetained: false };
            maintenanceError = null; recovery = abandoned;
            return { abandoned, obsolete, legacy };
        } catch (error) { maintenanceError = error; throw error; }
        finally { maintaining = false; }
    }
    // Reclaims published versions that the current head, open readers and
    // later versions no longer need. Unlike maintain() it runs beside saves: a
    // publication during the run ends it (interrupted), and versions already
    // marked are swept by the next run.
    async function collectObsolete({ signal } = {}) {
        ensureOpen();
        const none = { collected: 0, retainedReaders: 0, retainedDependencies: 0 };
        if (maintaining) return { ...none, interrupted: true };
        try { return { ...await store.collectObsoleteGenerations({ expectedHead: session.status().head, signal }), interrupted: false }; }
        catch (error) { if (error.code !== 'STORAGE_CONFLICT') throw error; return { ...none, interrupted: true }; }
    }
    // Merges a full backup (JSON bytes) into the stored data, as the page's
    // restoreFullBackup does: new conversations (normalized), cards and books
    // only, settings only when decide() accepts them. decide(plan) answers
    // { settings, apiKeys, globalRegex } or null to cancel; writes wait until
    // it returns. One publication; the edit session then reloads it.
    // presets are the backup's preset settings, read only when accepted.
    async function restoreBackup({ source, decide, makeId, stateSchemaVersion, messageHistoryVersion, maxPresetBytes = 64 * 1024 * 1024, signal } = {}) {
        ensureWritable();
        if (typeof decide !== 'function' || !Number.isSafeInteger(stateSchemaVersion) || !Number.isSafeInteger(messageHistoryVersion)) throw new TypeError('Explicit restore policy required');
        await session.flush({ signal }); check(signal);
        const status = session.status();
        if (acquiring || status.saving || status.pendingOperations) throw fail('RECORD_BUSY', 'Finish pending application work before restoring');
        maintaining = true;
        let incoming = null, incomingReader = null, localReader = null, preparation = null;
        try {
            incoming = await stageJsonRecordTree(store, source, { expectedHead: status.head, writerId, signal });
            incomingReader = await incoming.stage.openReader(); localReader = await store.openReader(status.head);
            preparation = createRecordConversationPreparation(store, { expectedHead: status.head, ...(makeId ? { makeId } : {}), syncActiveVersions: true, signal });
            const plan = await planRecordBackupRestore({ incomingReader, localReader, prepareConversation: preparation.prepareConversation,
                compareRegex: compareRecordBackupRegex, ...(makeId ? { makeId } : {}), signal });
            const summary = Object.freeze({ conversations: plan.conversations.length, existingConversations: plan.existingConversations,
                invalidConversations: plan.invalidConversations, characters: plan.characters.length, existingCharacters: plan.existingCharacters,
                worldBooks: plan.worldBooks.length, existingWorldBooks: plan.existingWorldBooks, settings: !!plan.settings, hasPresetLibrary: plan.hasPresetLibrary,
                hasApiKeys: plan.hasApiKeys, globalRegexNew: plan.globalRegexNew, globalRegexWasOn: plan.globalRegexWasOn, hasContent: plan.hasContent, changesData: plan.changesData });
            if (!plan.hasContent) return { summary, choices: null, restored: false };
            const choices = await decide(summary); check(signal);
            if (!choices) return { summary, choices: null, restored: false };
            const settings = !!(choices.settings && plan.settings);
            let presets = null;
            if (settings && plan.hasPresetLibrary) {
                const tree = createJsonRecordTreeReader(incomingReader); presets = {};
                for (const key of ['sillyTavernPresetLibrary', 'sillyTavernPreset']) {
                    const ref = await tree.get(plan.settings, key);
                    if (ref) presets[key] = await tree.materialize(ref, { maxBytes: maxPresetBytes });
                }
            }
            if (!plan.changesData && !settings) return { summary, choices, restored: false, presets };
            const merged = await stageRecordBackupMerge(store, plan, { settings, signal, stateSchemaVersion, messageHistoryVersion,
                ...(settings ? { resolveSettings: createRecordBackupSettingsResolver({ apiKeys: choices.apiKeys === true, globalRegex: choices.globalRegex === true }) } : {}) });
            try { await merged.stage.publish(); }
            catch (error) { try { await merged.stage.discard(); } catch (cleanupError) { error.cleanupError = cleanupError; } throw error; }
            await session.reload({ expectedRevision: session.status().revision });
            return { summary, choices, restored: true, presets };
        } finally {
            maintaining = false;
            const cleanup = [preparation && (() => preparation.close()), incomingReader && (() => incomingReader.close()),
                incoming && (() => incoming.stage.discard()), localReader && (() => localReader.close())].filter(Boolean);
            for (const run of cleanup) try { await run(); } catch (error) { maintenanceError = error; }
        }
    }
    return Object.freeze({ acquireStartup, acquireRead, acquireCommittedRead, acquireBackup, acquirePublishedBackup, acquireConversationView, restoreBackup, enqueueMessageEdit, enqueueMessageDelete, enqueueUserMessage, enqueueAssistantMessage, enqueueRegenerationStart, enqueueRegenerationRestore, enqueueContinue, enqueueFavoriteToggle, enqueueGreetingSwipe, enqueueSummaryCommit, enqueueSummaryConfirm, enqueueSummaryEdit, enqueueSummaryDelete, enqueueResponseSwitch, enqueueMvuReplace, enqueueMvuInitialization, enqueueFrontendMvu, retryCleanup, maintain, collectObsolete,
        status() {
            return Object.freeze({ ...session.status(), migration: Object.freeze({ ...migration }), recovery: recovery && Object.freeze({ ...recovery }),
                ownerRecoverySupported: store.ownerRecoverySupported, maintenanceError,
                activeLeases: leases.size, acquiring, maintaining, pendingLeaseReleases: failedReleases.size, closed, closing: !!closing && !closed });
        },
        enqueue(operations, options) { ensureWritable(); return enqueueEdits(operations, options); },
        flush(options) { ensureWritable(); return session.flush(options); },
        reload(options) { ensureWritable(); return session.reload(options); },
        discardPending(options) { ensureWritable(); return session.discardPending(options); },
        // Empty-MVU evidence is not restored: its loss is only conservative.
        withdraw(token) { ensureWritable(); return session.withdraw(token); },
        close() {
            if (closing) return closing;
            if (closed) return Promise.resolve();
            if (acquiring || maintaining || leases.size) throw fail('RECORD_BUSY', 'Release application readers and finish operations before closing');
            session.close(); // Rejects unsaved work rather than discarding it.
            closing = store.close().then(() => { closed = true; });
            return closing;
        }
    });
}

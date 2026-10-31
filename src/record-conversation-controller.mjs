import { captureRecordFrontendMvuWrite } from './record-frontend-mvu-write.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });
const aborted = () => new DOMException('Conversation navigation superseded', 'AbortError');
const check = signal => { if (signal.aborted) throw aborted(); };

// Owns a bounded display window and one full editor draft, never an imitation
// conversation with a partial messages array. The host must supply its mutation
// coordinator, generation/export guard and an idempotent post-commit consumer.
export function createRecordConversationController({ app, runMutation, canMutate, onCommitted, confirmTruncate, initializeConversation, onInitialized, planDeletion, confirmDelete, onDeleted, planEdit, planSwitch, onMessageUpdated,
    pageOptions = {}, maxRows = 150, maxBodyBytes = 8 * 1024 * 1024, maxMetadataBytes = 512 * 1024,
    editorMaxBytes = 8 * 1024 * 1024 } = {}) {
    if (!app?.acquireConversationView || !app.enqueueMessageEdit || !app.enqueueResponseSwitch ||
        [runMutation, canMutate, onCommitted].some(fn => typeof fn !== 'function')) throw new TypeError('Application and explicit mutation/effect adapters required');
    if (initializeConversation !== undefined && (typeof initializeConversation !== 'function' || typeof onInitialized !== 'function' || typeof app.status !== 'function')) throw new TypeError('Explicit initialization planner and effect consumer required');
    if ([planEdit, planSwitch, onMessageUpdated].some(fn => fn !== undefined && typeof fn !== 'function')) throw new TypeError('Invalid message mutation planner');
    if (planDeletion !== undefined && [planDeletion, confirmDelete, onDeleted].some(fn => typeof fn !== 'function')) throw new TypeError('Explicit deletion planner, confirmation and effects required');
    for (const [value, max] of [[maxRows, 1000], [maxBodyBytes, 64 * 1024 * 1024], [maxMetadataBytes, 4 * 1024 * 1024], [editorMaxBytes, 256 * 1024 * 1024]]) {
        if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError('Invalid controller window budget');
    }
    const options = { limit: Math.min(50, maxRows), ...pageOptions };
    if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > Math.min(maxRows, 200)) throw new RangeError('Invalid controller page limit');
    options.maxBodyBytes = Math.min(options.maxBodyBytes ?? 4 * 1024 * 1024, maxBodyBytes);
    options.maxMetadataBytes = Math.min(options.maxMetadataBytes ?? 256 * 1024, maxMetadataBytes);
    // Cursor, identity and cancellation belong to the controller, not overrides.
    for (const name of ['before', 'conversationKey', 'signal']) delete options[name];
    let view, info, window, opening = null, rows = [], draft = null, history = null, pendingCommit = null;
    let epoch = 0, jobs = 0, writing = false, closed = false, closing = false, activeAbort, chain = Promise.resolve();
    const failedViews = new Set();
    const ensureOpen = () => { if (closed || closing) throw fail('RECORD_CLOSED', 'Conversation controller is closed'); };
    const ensureView = () => { if (opening) throw fail('RECORD_INITIALIZATION_PENDING', 'Finish opening the conversation first'); if (!view) throw fail('RECORD_MISSING', 'Open a conversation first'); };
    const ensureSettled = () => { if (draft || pendingCommit || writing) throw fail('RECORD_DRAFT_ACTIVE', 'Finish or cancel the editor and pending save first'); };
    const guard = () => { if (canMutate() !== true) throw fail('RECORD_MUTATION_BLOCKED', 'Editing is unavailable during the current application operation'); };
    const knownRow = row => { if (!rows.includes(row)) throw fail('RECORD_STALE_VIEW', 'Message is no longer in this display window'); return row; };
    function current() {
        return Object.freeze({ conversation: info, opening: opening && Object.freeze({ ...opening }), window, rows: Object.freeze(rows.slice()), history,
            draft: draft && Object.freeze({ row: draft.row, content: draft.content, accepted: !!pendingCommit }),
            pending: pendingCommit && Object.freeze({ kind: pendingCommit.initialization ? 'initialization' : pendingCommit.deletion ? 'deletion' : pendingCommit.mvu ? 'variables' : 'message', phase: pendingCommit.phase, receipt: pendingCommit.receipt, error: pendingCommit.error }),
            busy: jobs > 0, cleanupPending: failedViews.size, closed });
    }
    function perform(work, { navigate = false, write = false } = {}) {
        try {
            ensureOpen();
            if (!navigate && jobs) throw fail('RECORD_BUSY', 'Finish the active conversation operation first');
            if (navigate) { ensureSettled(); epoch++; activeAbort?.abort(); }
        } catch (error) { return Promise.reject(error); }
        const requestedEpoch = epoch; jobs++; if (write) writing = true;
        const result = chain.then(async () => {
            if (requestedEpoch !== epoch) throw aborted();
            if (navigate) ensureSettled();
            const controller = new AbortController(); activeAbort = controller;
            try { return await work(controller.signal); }
            finally { if (activeAbort === controller) activeAbort = null; }
        }).finally(() => { jobs--; if (write) writing = false; });
        chain = result.catch(() => {}); return result;
    }
    async function release(target) {
        try { await target.release(); failedViews.delete(target); }
        catch (error) { failedViews.add(target); throw error; }
    }
    function retained(items) {
        let body = 0, metadata = 0; const result = [];
        for (const row of items) {
            if (result.length >= maxRows || body + row.body.bytesRead > maxBodyBytes || metadata + row.metadata.bytesRead > maxMetadataBytes) break;
            result.push(row); body += row.body.bytesRead; metadata += row.metadata.bytesRead;
        }
        return result;
    }
    async function replaceView(key, signal, focusIndex) {
        let next;
        try {
            // The lease is not tied to this short navigation signal: after a
            // successful open it must remain usable for later editor/history IO.
            next = await app.acquireConversationView(); check(signal);
            const nextInfo = await next.conversationInfo(key, { signal });
            const page = await next.messagePage({ ...options, conversationKey: key,
                before: focusIndex === undefined ? undefined : Math.min(nextInfo.messageCount, focusIndex + 1), signal });
            check(signal);
            const previous = view;
            view = next; next = null; info = nextInfo; rows = retained(page.items); history = null;
            window = Object.freeze({ ...page, items: undefined, hasNewer: page.before < page.total });
            // Once the new window is installed, a failed old-reader cleanup
            // must not roll it back to a closed view. Keep cleanup retryable.
            if (previous) try { await release(previous); } catch { /* tracked by release */ }
            check(signal);
            return current();
        } catch (error) {
            if (next) try { await release(next); } catch (cleanupError) { error.cleanupError = cleanupError; }
            throw error;
        }
    }
    // focusIndex opens the window ending at that message instead of the latest.
    const open = (key, { beforeOpen, focusIndex } = {}) => perform(async signal => {
        if (beforeOpen !== undefined && typeof beforeOpen !== 'function') throw new TypeError('Invalid opening lifecycle');
        if (focusIndex !== undefined && (!Number.isSafeInteger(focusIndex) || focusIndex < 0)) throw new TypeError('Invalid focus index');
        const attempt = opening = { key, phase: 'opening', error: null };
        try {
            if (beforeOpen) await beforeOpen({ signal });
            check(signal);
            if (initializeConversation) {
                await runMutation(async () => {
                    check(signal); guard();
                    const change = await initializeConversation({ conversationKey: key, expectedRevision: app.status().revision, signal,
                        beforeEnqueue: () => { check(signal); guard(); } });
                    if (!change.changed) { check(signal); return; }
                    // Once admitted, a navigation cancellation cannot discard an
                    // accepted initialization. Persist and expose its recovery
                    // state before servicing any queued navigation/close.
                    pendingCommit = { phase: 'save', key, change, receipt: null, error: null, initialization: true };
                    await finishCommit(new AbortController().signal);
                });
                check(signal);
                if (opening !== attempt) return current(); // Commit already refreshed the window.
            }
            await replaceView(key, signal, focusIndex);
            opening = null; return current();
        } catch (error) {
            if (opening === attempt) { attempt.phase = 'failed'; attempt.error = error; }
            throw error;
        }
    }, { navigate: true });
    const loadEarlier = () => perform(async signal => {
        ensureView(); ensureSettled();
        if (!window.hasEarlier) return current();
        const page = await view.messagePage({ ...options, conversationKey: info.key, before: window.nextBefore, signal });
        check(signal);
        const combined = [...page.items, ...rows], kept = retained(combined);
        window = Object.freeze({ ...page, items: undefined, before: window.before,
            hasNewer: window.hasNewer || kept.length < combined.length });
        rows = kept; history = null; return current();
    });
    const prepareDisplay = prepare => perform(async signal => {
        ensureView();
        if (typeof prepare !== 'function') throw new TypeError('Display preparation callback required');
        const result = await prepare({ view, rows: Object.freeze(rows.slice()), draftRow: draft?.row || null, signal });
        if (signal.aborted) { if (result?.dispose) await result.dispose(); check(signal); }
        return result;
    });
    const preview = (row, options) => perform(signal => { ensureView(); knownRow(row); return view.previewBody(row, { ...options, signal }); });
    const readBody = (row, options) => perform(signal => {
        ensureView(); if (!rows.includes(row) && !history?.items.includes(row)) throw fail('RECORD_STALE_VIEW', 'Body belongs to an older window');
        return view.readBody(row, { ...options, signal });
    });
    const prepareBody = (row, prepare) => perform(async signal => {
        ensureView();
        if (!rows.includes(row) && !history?.items.includes(row)) throw fail('RECORD_STALE_VIEW', 'Preview belongs to an older window');
        const body = await view.readBody(row, { signal });
        return prepare({ view, row, body, signal });
    });
    const beginEdit = row => perform(async signal => {
        ensureView(); ensureSettled(); guard(); knownRow(row);
        if (!['user', 'assistant'].includes(row.metadata.data.role)) throw fail('RECORD_MUTATION_BLOCKED', 'Message role cannot be edited');
        const body = await view.readBody(row, { fields: ['content'], maxBytes: editorMaxBytes, signal });
        const content = body.present.includes('content') ? body.data.content : '';
        if (typeof content !== 'string') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Editor requires normalized text');
        check(signal); guard(); draft = { row, original: content, content }; history = null; return current();
    });
    function updateDraft(content) {
        ensureOpen();
        if (jobs || pendingCommit) throw fail('RECORD_BUSY', 'Accepted or active edits cannot change the draft');
        if (!draft || typeof content !== 'string') throw new TypeError('Open editor and text required');
        draft.content = content; return current();
    }
    function cancelEdit() {
        ensureOpen(); if (jobs || pendingCommit) throw fail('RECORD_BUSY', 'Finish the accepted edit before closing it');
        draft = null; return current();
    }
    async function refreshVariableWindow(signal, expectedRevision) {
        let next;
        try {
            next = await app.acquireConversationView(); check(signal);
            if (next.revision.revision !== expectedRevision.revision) throw fail('RECORD_STALE_VIEW', 'Storage changed before variable identity refresh');
            const nextInfo = await next.conversationInfo(info.key, { signal }), nextRows = [], identities = [];
            if (nextInfo.messageCount !== info.messageCount) throw fail('RECORD_STALE_VIEW', 'History changed during variable commit');
            for (const row of rows) {
                const fresh = await next.messageAt({ conversationKey: info.key, index: row.index, maxBodyBytes: row.body.bytesRead, signal });
                nextRows.push(fresh); identities.push(await next.readFrontendIdentity(fresh, { signal }));
            }
            const previous = view; view = next; next = null; info = nextInfo; rows = nextRows; history = null;
            window = Object.freeze({ ...window, revision: view.revision });
            if (previous) try { await release(previous); } catch { /* retryCleanup owns failed releases */ }
            return identities;
        } finally { if (next) await release(next); }
    }
    async function finishCommit(signal, retryEffects = false) {
        const pending = pendingCommit;
        if (!pending) return current();
        try {
            if (pending.phase === 'save') {
                const saved = await app.flush();
                pending.receipt = Object.freeze({ id: saved.head.commitId + ':' + pending.change.revision.revision,
                    head: saved.head, revision: pending.change.revision, effects: pending.change.effects });
                pending.phase = pending.mvu ? 'rebase' : 'effects';
            }
            if (pending.phase === 'rebase') {
                pending.identities ||= await refreshVariableWindow(signal, pending.change.revision);
                await pending.mvu.rebased(pending.identities, pending.receipt);
                pending.phase = 'effects';
            }
            if (pending.phase === 'effects-failed' && !retryEffects) throw fail('RECORD_EFFECTS_PENDING', 'Saved changes require explicit post-commit recovery');
            if (pending.phase === 'effects' || pending.phase === 'effects-failed') {
                // A failed effect is never automatically replayed by retrySave.
                // Explicit retryEffects uses this same receipt ID; the host must
                // deduplicate non-idempotent events or generation starts.
                pending.phase = 'effects-failed';
                if (pending.initialization) await onInitialized(pending.receipt);
                if (pending.deletion) await onDeleted(pending.receipt);
                if (pending.mvu) await pending.mvu.committed(pending.receipt);
                if (pending.receipt.effects.notifyMessageUpdated && onMessageUpdated) await onMessageUpdated(pending.receipt);
                await onCommitted(pending.receipt);
                if (pending.mvu) { pendingCommit = null; return current(); }
                pending.phase = 'refresh';
            }
            if (pending.phase === 'refresh') {
                await replaceView(pending.key, signal, pending.change.effects.messageIndex);
                if (pending.change.effects.openReplyHistory) {
                    const row = rows.find(item => item.index === pending.change.effects.messageIndex);
                    if (row) history = Object.freeze({ row, ...await view.versionPage(row, { signal }) });
                }
                pendingCommit = null; draft = null;
                if (pending.initialization) opening = null;
            }
            return current();
        } catch (error) { pending.error = error; throw error; }
    }
    async function accept(change, signal) {
        if (!change.changed) { draft = null; return current(); }
        pendingCommit = { phase: 'save', key: info.key, change, receipt: null, error: null, deletion: !!change.effects.messageDeleted };
        return finishCommit(signal);
    }
    const writeFrontendMvu = request => {
        const captured = { ...request, ...captureRecordFrontendMvuWrite(request) };
        if (['authorize', 'accepted', 'rebased', 'committed'].some(name => typeof captured[name] !== 'function')) throw new TypeError('Explicit card write lifecycle required');
        return perform(signal => runMutation(async () => {
            ensureView(); ensureSettledForWrite(); guard();
            const combined = new AbortController(), cancel = () => combined.abort();
            signal.addEventListener('abort', cancel, { once: true }); captured.signal?.addEventListener('abort', cancel, { once: true });
            if (signal.aborted || captured.signal?.aborted) cancel();
            try {
                const change = await app.enqueueFrontendMvu({ ...captured, expectedRevision: view.revision, signal: combined.signal,
                    authorize: target => { guard(); check(combined.signal); return captured.authorize(target); } });
                if (!change.changed) return change.result;
                // Accepted writes survive caller timeout. Retrying saves reuses
                // this exact change and never recomputes a delta/patch.
                pendingCommit = { phase: 'save', key: info.key, change, receipt: null, error: null, mvu: captured };
                captured.accepted(change.target);
                await finishCommit(signal);
                return change.result;
            } finally {
                signal.removeEventListener('abort', cancel); captured.signal?.removeEventListener('abort', cancel);
            }
        }), { write: true });
    };
    const saveEdit = ({ mode } = {}) => perform(signal => runMutation(async () => {
        ensureView(); guard();
        if (!draft || pendingCommit) throw fail('RECORD_BUSY', 'No editable draft or an accepted save is pending');
        const selectedMode = mode ?? (draft.row.metadata.data.role === 'user' ? 'regenerate' : 'save-only');
        const options = { expectedRevision: view.revision, conversationKey: info.key, messageIndex: draft.row.index,
            content: draft.content, mode: selectedMode, signal, beforeEnqueue: () => { check(signal); guard(); } };
        let change;
        try { change = await (planEdit || app.enqueueMessageEdit)(options); }
        catch (error) {
            if (error.code !== 'RECORD_CONFIRM_REQUIRED' || typeof confirmTruncate !== 'function') throw error;
            if (await confirmTruncate({ count: error.removedMessages, conversationKey: info.key, messageIndex: draft.row.index }) !== true) return current();
            check(signal); guard(); change = await (planEdit || app.enqueueMessageEdit)({ ...options, confirmTruncate: true });
        }
        return accept(change, signal);
    }), { write: true });
    const deleteMessage = row => perform(signal => runMutation(async () => {
        ensureView(); ensureSettledForWrite(); guard(); knownRow(row);
        if (typeof planDeletion !== 'function') throw fail('RECORD_MUTATION_BLOCKED', 'Deletion lifecycle is not configured');
        const request = { expectedRevision: view.revision, conversationKey: info.key, messageIndex: row.index, signal,
            beforeEnqueue: () => { check(signal); guard(); } };
        let change;
        try { change = await planDeletion(request); }
        catch (error) {
            if (error.code !== 'RECORD_CONFIRM_REQUIRED') throw error;
            if (await confirmDelete({ conversationKey: info.key, messageIndex: row.index, messageId: error.messageId,
                extraCount: error.extraCount, removedMessages: error.removedMessages }) !== true) return current();
            check(signal); guard(); change = await planDeletion({ ...request, confirmed: true });
        }
        return accept(change, signal);
    }), { write: true });
    const openVersions = (row, { offset = 0, limit = 50 } = {}) => perform(async signal => {
        ensureView(); ensureSettled(); knownRow(row);
        if (row.metadata.data.role !== 'assistant') throw new TypeError('Reply history requires an assistant message');
        history = Object.freeze({ row, ...await view.versionPage(row, { offset, limit, signal }) }); return current();
    });
    const switchVersion = version => perform(signal => runMutation(async () => {
        ensureView(); ensureSettledForWrite(); guard();
        if (!history?.items.includes(version)) throw fail('RECORD_STALE_VIEW', 'Version belongs to an older history page');
        const change = await (planSwitch || app.enqueueResponseSwitch)({ expectedRevision: view.revision, conversationKey: info.key,
            messageIndex: history.row.index, versionIndex: version.index, signal, beforeEnqueue: () => { check(signal); guard(); } });
        return accept(change, signal);
    }), { write: true });
    function ensureSettledForWrite() { if (draft || pendingCommit) throw fail('RECORD_DRAFT_ACTIVE', 'Finish the editor or pending save first'); }
    const retrySave = () => perform(signal => runMutation(async () => { guard(); return finishCommit(signal); }), { write: true });
    const retryEffects = () => perform(signal => runMutation(async () => {
        guard(); if (pendingCommit?.phase !== 'effects-failed') throw fail('RECORD_EFFECTS_PENDING', 'No failed effects to retry');
        return finishCommit(signal, true);
    }), { write: true });
    const retryCleanup = () => perform(async () => { for (const target of [...failedViews]) await release(target); return failedViews.size === 0; });
    async function close() {
        if (closed) return;
        ensureSettled(); closing = true; epoch++; activeAbort?.abort();
        try {
            await chain;
            // An opening callback may have admitted a change just before close
            // cancelled it. Failed durability/effects must stay recoverable.
            ensureSettled();
            if (view) { await release(view); view = null; }
            for (const target of [...failedViews]) await release(target);
            rows = []; info = null; window = null; history = null; opening = null; closed = true;
        } finally { if (!closed) closing = false; }
    }
    return Object.freeze({ current, open, loadEarlier, prepareDisplay, preview, readBody, prepareBody, beginEdit, updateDraft, cancelEdit, saveEdit, writeFrontendMvu,
        ...(planDeletion ? { deleteMessage } : {}), openVersions, switchVersion, retrySave, retryEffects, retryCleanup, close });
}

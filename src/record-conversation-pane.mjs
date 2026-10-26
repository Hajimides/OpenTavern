import { renderConversationMessageRow } from './conversation-message-row.mjs';

const defaults = { earlier: 'Load earlier messages', latest: 'Latest messages', edit: 'Edit', delete: 'Delete', cancel: 'Cancel', save: 'Save', saveOnly: 'Save only',
    regenerate: 'Save and regenerate', history: 'Reply history', loadBody: 'Read full text', deferred: 'Some content has not been loaded.',
    preview: 'Read version', useVersion: 'Use version', previous: 'Previous', next: 'Next', close: 'Close',
    retryOpen: 'Retry opening conversation', retrySave: 'Retry save', retryEffects: 'Retry follow-up action', savedEffectsFailed: 'Saved; the follow-up action failed.',
    failed: 'The operation could not be completed.', editorLabel: 'Message text', empty: 'No messages.', noVisible: 'No visible messages in this page.' };
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

// A real DOM consumer of the explicit controller. Rich formatting and other
// actions are host adapters; they receive row/body projections, never a pretend
// full conversation. Activation remains the responsibility of record startup.
export function mountRecordConversationPane({ controller, container, historyContainer, bodyContainer, labels = {},
    renderFragments, prepareDisplay, renderBody, onAction, onError = () => {} } = {}) {
    if (!controller?.open || !container?.ownerDocument || (typeof renderFragments !== 'function' && typeof prepareDisplay !== 'function') || typeof renderBody !== 'function') {
        throw new TypeError('Controller, container and explicit display formatters required');
    }
    const doc = container.ownerDocument, text = { ...defaults, ...labels };
    const toolbar = doc.createElement('div'), status = doc.createElement('p'), thread = doc.createElement('div');
    toolbar.className = 'record-history-controls'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    thread.className = 'record-message-window'; container.replaceChildren(toolbar, status, thread);
    const historyHost = historyContainer || doc.createElement('section'), bodyHost = bodyContainer || doc.createElement('section');
    if (!historyContainer) container.appendChild(historyHost);
    if (!bodyContainer) container.appendChild(bodyHost);
    historyHost.hidden = true; bodyHost.hidden = true;
    let disposed = false, historyVisible = false, actionBusy = false, navigationEpoch = 0;
    const bindings = new WeakMap();
    let display = null, paintEpoch = 0, paints = 0;
    async function releaseDisplay() { const previous = display; display = null; if (previous?.dispose) await previous.dispose(); }
    function button(label, action, className = '') {
        const node = doc.createElement('button'); node.type = 'button'; node.textContent = label; node.className = className;
        node.addEventListener('click', action); return node;
    }
    function report(error) {
        if (error?.name === 'AbortError') return;
        status.textContent = controller.current().pending?.phase === 'effects-failed' ? text.savedEffectsFailed : text.failed;
        onError(error);
    }
    function busy(value) {
        value = value || paints > 0;
        if (value) container.setAttribute('aria-busy', 'true'); else container.removeAttribute('aria-busy');
        container.inert = value; historyHost.inert = value; bodyHost.inert = value;
    }
    async function act(work, { paint = true } = {}) {
        if (disposed || actionBusy) return;
        actionBusy = true; busy(true); status.textContent = '';
        try { await work(); }
        catch (error) { report(error); }
        finally {
            actionBusy = false; busy(controller.current().busy);
            if (!disposed && paint && !controller.current().busy) try { await draw(); } catch (error) { report(error); }
        }
    }
    function retryPending() {
        const pending = controller.current().pending, effects = pending?.phase === 'effects-failed';
        act(() => (effects ? controller.retryEffects() : controller.retrySave()).finally(synchronize), { paint: pending?.kind !== 'variables' });
    }
    function showBody(body, row) {
        bodyHost.replaceChildren(button(text.close, () => { bodyHost.hidden = true; bodyHost.replaceChildren(); }));
        const article = doc.createElement('article'); article.innerHTML = renderBody({ row, body });
        bodyHost.appendChild(article); bodyHost.hidden = false;
    }
    function drawHistory(state) {
        historyHost.hidden = !historyVisible || !state.history;
        if (historyHost.hidden) { historyHost.replaceChildren(); return; }
        const page = state.history;
        historyHost.replaceChildren(button(text.close, () => { historyVisible = false; drawHistory(controller.current()); }));
        const heading = doc.createElement('h3'); heading.textContent = text.history; historyHost.appendChild(heading);
        const controls = doc.createElement('div'), size = 50;
        const previous = button(text.previous, () => act(() => controller.openVersions(page.row, { offset: Math.max(0, page.offset - size), limit: size })));
        const next = button(text.next, () => act(() => controller.openVersions(page.row, { offset: page.offset + page.items.length, limit: size })));
        previous.disabled = page.offset === 0; next.disabled = page.offset + page.items.length >= page.total;
        controls.append(previous, next); historyHost.appendChild(controls);
        for (const version of page.items) {
            const entry = doc.createElement('article'); entry.dataset.versionIndex = String(version.index);
            const title = doc.createElement('span'); title.textContent = String(version.index + 1) + ' / ' + page.total; entry.appendChild(title);
            entry.appendChild(button(text.preview, () => act(async () => showBody(await controller.readBody(version), version), { paint: false })));
            const use = button(text.useVersion, () => act(() => controller.switchVersion(version)));
            use.disabled = !!state.pending || version.index === page.row.metadata.data.activeResponseVersion;
            entry.appendChild(use); historyHost.appendChild(entry);
        }
    }
    function drawEditor(state, node) {
        const draft = state.draft, form = doc.createElement('div'), textarea = doc.createElement('textarea'), actions = doc.createElement('div');
        form.className = 'msg-edit-form'; textarea.className = 'msg-edit-textarea'; actions.className = 'msg-edit-actions';
        textarea.value = draft.content; textarea.setAttribute('aria-label', text.editorLabel); textarea.readOnly = !!state.pending;
        const user = draft.row.metadata.data.role === 'user';
        const save = button(user ? text.regenerate : text.save, () => submit(user ? 'regenerate' : 'save-only'), 'msg-edit-btn primary');
        const only = user ? button(text.saveOnly, () => submit('save-only'), 'msg-edit-btn') : null;
        const cancel = button(text.cancel, () => { controller.cancelEdit(); draw().catch(report); }, 'msg-edit-btn');
        function enabled() { save.disabled = !!state.pending || !textarea.value.trim(); if (only) only.disabled = save.disabled; }
        function submit(mode) { if (actionBusy || save.disabled) return; act(() => controller.saveEdit({ mode })); }
        textarea.addEventListener('input', () => { controller.updateDraft(textarea.value); enabled(); });
        textarea.addEventListener('keydown', event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(user ? 'regenerate' : 'save-only'); }
            else if (event.key === 'Escape' && !state.pending && !actionBusy) { event.preventDefault(); controller.cancelEdit(); draw().catch(report); }
        });
        cancel.disabled = !!state.pending; actions.appendChild(cancel); if (only) actions.appendChild(only); actions.appendChild(save);
        form.append(textarea, actions); node.querySelector('.msg-bubble').replaceChildren(form); enabled();
        if (!state.pending) { textarea.focus(); textarea.setSelectionRange(textarea.value.length, textarea.value.length); }
    }
    async function draw() {
        if (disposed) return;
        const requested = ++paintEpoch; paints++;
        busy(true); let prepared;
        try {
            if (controller.current().opening) {
                await releaseDisplay();
                if (disposed || requested !== paintEpoch) return;
                toolbar.replaceChildren(); thread.replaceChildren(); historyHost.hidden = true; historyHost.replaceChildren();
                const state = controller.current();
                if (state.pending) {
                    const effects = state.pending.phase === 'effects-failed';
                    const retry = button(effects ? text.retryEffects : text.retrySave, retryPending);
                    retry.dataset.recordRetry = 'true'; toolbar.appendChild(retry);
                } else if (state.opening.phase === 'failed') {
                    toolbar.appendChild(button(text.retryOpen, () => act(() => openConversation(state.opening.key), { paint: false })));
                }
                return;
            }
            if (prepareDisplay) prepared = await controller.prepareDisplay(prepareDisplay);
            if (disposed || requested !== paintEpoch) { if (prepared?.dispose) await prepared.dispose(); return; }
            if (display) await releaseDisplay();
            if (disposed || requested !== paintEpoch) { if (prepared?.dispose) await prepared.dispose(); return; }
            display = prepared || null;
            if (display && (typeof display.renderFragments !== 'function' || typeof display.dispose !== 'function')) throw new TypeError('Prepared display renderer and disposer required');
            const state = controller.current(); toolbar.replaceChildren(); thread.replaceChildren();
            const earlier = button(text.earlier, () => act(() => controller.loadEarlier()));
            const latest = button(text.latest, () => act(() => openConversation(state.conversation.key), { paint: false }));
            earlier.disabled = !state.window?.hasEarlier || !!state.draft || !!state.pending;
            latest.disabled = !state.window?.hasNewer || !!state.draft || !!state.pending;
            toolbar.append(earlier, latest);
            if (state.pending) {
                const effects = state.pending.phase === 'effects-failed';
                toolbar.appendChild(button(effects ? text.retryEffects : text.retrySave, retryPending));
            }
            if (!state.rows.length) {
                const empty = doc.createElement('p'); empty.textContent = state.window?.total ? text.noVisible : text.empty; thread.appendChild(empty);
            }
            for (const row of state.rows) {
                const parts = (display?.renderFragments || renderFragments)({ row, body: row.body }), template = doc.createElement('template');
                if (!parts || typeof parts.bubbleHtml !== 'string') throw new TypeError('Display formatter must provide a message bubble');
                template.innerHTML = renderConversationMessageRow({ ...parts, index: row.index, id: parts.messageDomId ?? row.metadata.data.id, isUser: row.metadata.data.role === 'user' }, { escapeHtml });
                const node = template.content.firstElementChild, actions = node.querySelector('.msg-actions'); bindings.set(node, row);
                if (!node.querySelector('.msg-bubble')) throw new TypeError('Display formatter must include .msg-bubble');
                if (row.body.deferred.length) {
                    const notice = doc.createElement('p'); notice.className = 'record-deferred-content'; notice.textContent = text.deferred;
                    notice.appendChild(button(text.loadBody, () => act(async () => showBody(await controller.readBody(bindings.get(node)), bindings.get(node)), { paint: false })));
                    node.querySelector('.msg-bubble').appendChild(notice);
                }
                const edit = button(text.edit, () => act(() => controller.beginEdit(bindings.get(node))), 'msg-action-btn edit-btn');
                edit.dataset.action = 'record-edit'; edit.disabled = !!state.pending || !!state.draft; actions.appendChild(edit);
                if (row.metadata.data.role === 'assistant') {
                    const history = button(text.history + ' (' + row.responseVersions.count + ')', () => act(async () => { await controller.openVersions(bindings.get(node)); historyVisible = true; }), 'msg-action-btn history-btn');
                    history.dataset.action = 'record-history'; history.disabled = !!state.pending || !!state.draft; actions.appendChild(history);
                }
                if (typeof controller.deleteMessage === 'function') {
                    const remove = button(text.delete, () => act(() => controller.deleteMessage(bindings.get(node))), 'msg-action-btn del-btn');
                    remove.dataset.action = 'record-delete'; remove.disabled = !!state.pending || !!state.draft; actions.appendChild(remove);
                }
                thread.appendChild(node);
                if (state.draft?.row === row) drawEditor(state, node);
            }
            drawHistory(state);
            if (display?.mount) await display.mount(thread);
        } catch (error) {
            if (display === prepared) await releaseDisplay();
            else if (prepared?.dispose) await prepared.dispose();
            throw error;
        } finally { paints--; busy(actionBusy || controller.current().busy); }
    }
    function synchronize() {
        if (disposed) return;
        const state = controller.current(), byIndex = new Map(state.rows.map(row => [row.index, row]));
        for (const node of thread.querySelectorAll('.ot-message')) {
            const row = byIndex.get(Number(node.dataset.mesid));
            if (row) bindings.set(node, row);
            for (const action of node.querySelectorAll('[data-action="record-edit"], [data-action="record-history"], [data-action="record-delete"]')) action.disabled = !row || !!state.pending || !!state.draft;
        }
        drawHistory(state);
        toolbar.querySelector('[data-record-retry]')?.remove();
        if (state.pending) {
            const effects = state.pending.phase === 'effects-failed';
            const retry = button(effects ? text.retryEffects : text.retrySave, retryPending);
            retry.dataset.recordRetry = 'true'; toolbar.appendChild(retry);
            status.textContent = effects ? text.savedEffectsFailed : text.failed;
        } else status.textContent = '';
        busy(actionBusy || state.busy);
    }
    function delegate(event) {
        const target = event.target.closest('button[data-action]');
        if (target && display?.handleAction && display.handlesAction?.(target.dataset.action)) {
            event.preventDefault(); event.stopPropagation();
            act(() => display.handleAction(target.dataset.action, target.dataset.frontendToken), { paint: false }); return;
        }
        const button = target, node = button?.closest('.ot-message'), row = node && bindings.get(node);
        if (!row || button.dataset.action.startsWith('record-') || button.parentElement !== node.querySelector('.msg-actions')) return;
        if (typeof onAction === 'function') act(() => onAction({ action: button.dataset.action, row, controller }));
    }
    async function openConversation(key, { focusIndex } = {}) {
        if (disposed) throw new Error('Conversation pane is closed');
        const request = ++navigationEpoch; paintEpoch++; busy(true); status.textContent = ''; bodyHost.hidden = true; bodyHost.replaceChildren();
        try {
            await controller.open(key, { focusIndex, beforeOpen: async () => {
                await releaseDisplay(); thread.replaceChildren(); toolbar.replaceChildren(); historyHost.hidden = true; historyHost.replaceChildren();
            } });
            if (request === navigationEpoch) { historyVisible = false; await draw(); }
        } catch (error) {
            if (request === navigationEpoch) {
                report(error);
                if (!controller.current().busy && controller.current().opening) try { await draw(); } catch (drawError) { report(drawError); }
            }
            throw error;
        } finally { busy(actionBusy || controller.current().busy); }
    }
    thread.addEventListener('click', delegate);
    return Object.freeze({
        open: openConversation,
        refresh: draw, synchronize,
        async close() {
            paintEpoch++; await controller.close(); disposed = true; navigationEpoch++; await releaseDisplay();
            thread.removeEventListener('click', delegate); container.replaceChildren(); historyHost.replaceChildren(); bodyHost.replaceChildren();
        }
    });
}

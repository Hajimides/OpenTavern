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
    renderFragments, prepareDisplay, renderBody, actionIcons = {}, onAction, onError = () => {} } = {}) {
    if (!controller?.open || !container?.ownerDocument || (typeof renderFragments !== 'function' && typeof prepareDisplay !== 'function') || typeof renderBody !== 'function') {
        throw new TypeError('Controller, container and explicit display formatters required');
    }
    const doc = container.ownerDocument, text = { ...defaults };
    function updateLabels() { Object.assign(text, defaults, typeof labels === 'function' ? labels() : labels); }
    updateLabels();
    const toolbar = doc.createElement('div'), status = doc.createElement('p'), thread = doc.createElement('div');
    toolbar.className = 'record-history-controls'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    thread.className = 'record-message-window'; container.replaceChildren(toolbar, status, thread);
    const historyHost = historyContainer || doc.createElement('section'), bodyHost = bodyContainer || doc.createElement('section');
    if (!historyContainer) container.appendChild(historyHost);
    if (!bodyContainer) container.appendChild(bodyHost);
    historyHost.hidden = true; bodyHost.hidden = true;
    let disposed = false, historyVisible = false, actionBusy = false, navigationEpoch = 0;
    const bindings = new WeakMap();
    const displays = new Map(), rendered = new Map();
    let paintEpoch = 0, paints = 0;
    function visible(host, value) {
        host.hidden = !value;
        if (host.tagName === 'DIALOG') {
            if (value && !host.open) host.showModal();
            else if (!value && host.open) host.close();
        }
    }
    const closeHistory = () => { historyVisible = false; visible(historyHost, false); };
    const closeBody = () => { visible(bodyHost, false); bodyHost.replaceChildren(); };
    historyHost.addEventListener('close', () => { historyVisible = false; });
    function iconButton(name, label, action, className, count) {
        const node = button(label, action, className);
        node.title = label; node.setAttribute('aria-label', label);
        if (actionIcons[name]) {
            node.innerHTML = actionIcons[name];
            if (count !== undefined) {
                const badge = doc.createElement('span'); badge.className = 'msg-history-count'; badge.textContent = String(count); node.appendChild(badge);
            }
        }
        return node;
    }
    function closeButton(action) {
        const node = button(text.close, action, 'record-close'); node.dataset.modalClose = 'true'; return node;
    }
    function scrollAnchor() {
        const top = container.getBoundingClientRect().top;
        const node = [...thread.children].find(node => node.getBoundingClientRect().bottom > top);
        return node ? { index: node.dataset.mesid, offset: node.getBoundingClientRect().top - top } : null;
    }
    function restoreAnchor(anchor) {
        const node = anchor && [...thread.children].find(node => node.dataset.mesid === anchor.index);
        if (node) container.scrollTop += node.getBoundingClientRect().top - container.getBoundingClientRect().top - anchor.offset;
    }
    async function releaseDisplay() {
        const previous = [...displays.keys()]; displays.clear(); rendered.clear();
        await Promise.all(previous.map(display => display.dispose()));
    }
    async function releaseRows(records) {
        for (const record of records) {
            rendered.delete(record.row); record.node.remove();
            if (!record.owner) continue;
            const rows = displays.get(record.owner);
            if (!rows) continue;
            rows.delete(record.sourceRow);
            if (!rows.size || !record.owner.disposeRows) { displays.delete(record.owner); await record.owner.dispose(); }
            else await record.owner.disposeRows([record.sourceRow]);
        }
    }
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
    async function act(work, { paint = true, sync = false } = {}) {
        if (disposed || actionBusy) return;
        actionBusy = true; busy(true); status.textContent = '';
        try { await work(); }
        catch (error) { report(error); }
        finally {
            actionBusy = false; busy(controller.current().busy);
            if (!disposed && !controller.current().busy) try { if (paint) await draw(); else if (sync) synchronize(); } catch (error) { report(error); }
        }
    }
    function retryPending() {
        const pending = controller.current().pending, effects = pending?.phase === 'effects-failed';
        act(() => (effects ? controller.retryEffects() : controller.retrySave()).finally(synchronize), { paint: pending?.kind !== 'variables' });
    }
    async function showBody(row) {
        const html = await controller.prepareBody(row, renderBody);
        bodyHost.replaceChildren(closeButton(closeBody));
        const article = doc.createElement('article'); article.innerHTML = html;
        bodyHost.appendChild(article); bodyHost.setAttribute('aria-label', text.preview); visible(bodyHost, true);
    }
    function drawHistory(state) {
        if (!historyVisible || !state.history) { visible(historyHost, false); historyHost.replaceChildren(); return; }
        const page = state.history;
        historyHost.replaceChildren(closeButton(closeHistory));
        historyHost.setAttribute('aria-label', text.history);
        const heading = doc.createElement('h3'); heading.textContent = text.history; historyHost.appendChild(heading);
        const controls = doc.createElement('div'), size = 50;
        const previous = button(text.previous, () => act(() => controller.openVersions(page.row, { offset: Math.max(0, page.offset - size), limit: size }), { paint: false, sync: true }));
        const next = button(text.next, () => act(() => controller.openVersions(page.row, { offset: page.offset + page.items.length, limit: size }), { paint: false, sync: true }));
        previous.disabled = page.offset === 0; next.disabled = page.offset + page.items.length >= page.total;
        controls.className = 'record-history-controls';
        controls.append(previous, next); historyHost.appendChild(controls);
        for (const version of page.items) {
            const entry = doc.createElement('article'); entry.className = 'record-version-row'; entry.dataset.versionIndex = String(version.index);
            const title = doc.createElement('span'); title.textContent = String(version.index + 1) + ' / ' + page.total; entry.appendChild(title);
            entry.appendChild(button(text.preview, () => act(async () => showBody(version), { paint: false })));
            const use = button(text.useVersion, () => act(() => controller.switchVersion(version)));
            use.disabled = !!state.pending || version.index === page.row.metadata.data.activeResponseVersion;
            entry.appendChild(use); historyHost.appendChild(entry);
        }
        visible(historyHost, true);
    }
    function drawEditor(state, node) {
        const draft = state.draft, form = doc.createElement('div'), textarea = doc.createElement('textarea'), actions = doc.createElement('div');
        form.className = 'msg-edit-form'; textarea.className = 'msg-edit-textarea'; actions.className = 'msg-edit-actions';
        textarea.value = draft.content; textarea.setAttribute('aria-label', text.editorLabel); textarea.readOnly = !!state.pending;
        const user = draft.row.metadata.data.role === 'user';
        const save = button(user ? text.regenerate : text.save, () => submit(user ? 'regenerate' : 'save-only'), 'msg-edit-btn primary');
        const only = user ? button(text.saveOnly, () => submit('save-only'), 'msg-edit-btn') : null;
        const cancel = button(text.cancel, () => { act(() => controller.cancelEdit()); }, 'msg-edit-btn');
        function enabled() { save.disabled = !!state.pending || !textarea.value.trim(); if (only) only.disabled = save.disabled; }
        function submit(mode) { if (actionBusy || save.disabled) return; act(() => controller.saveEdit({ mode })); }
        textarea.addEventListener('input', () => { controller.updateDraft(textarea.value); enabled(); });
        textarea.addEventListener('keydown', event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(user ? 'regenerate' : 'save-only'); }
            else if (event.key === 'Escape' && !state.pending && !actionBusy) { event.preventDefault(); act(() => controller.cancelEdit()); }
        });
        cancel.disabled = !!state.pending; actions.appendChild(cancel); if (only) actions.appendChild(only); actions.appendChild(save);
        form.append(textarea, actions); node.querySelector('.msg-bubble').replaceChildren(form); enabled();
        if (!state.pending) { textarea.focus(); textarea.setSelectionRange(textarea.value.length, textarea.value.length); }
    }
    async function draw({ force = false } = {}) {
        if (disposed) return;
        updateLabels();
        const anchor = scrollAnchor();
        const requested = ++paintEpoch; paints++;
        busy(true); let prepared;
        try {
            if (controller.current().opening) {
                await releaseDisplay();
                if (disposed || requested !== paintEpoch) return;
                toolbar.replaceChildren(); thread.replaceChildren(); visible(historyHost, false); historyHost.replaceChildren();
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
            const state = controller.current(), wanted = new Set(state.rows);
            const lastMain = state.rows.filter(row => row.metadata.data.role === 'assistant' && row.metadata.data.stage !== 'second').at(-1);
            let removed = [...rendered.values()].filter(record => force || !wanted.has(record.row) ||
                record.draft !== (record.row === state.draft?.row) || record.lastMain !== (record.row === lastMain));
            // Older/custom formatters own one indivisible resource bundle.
            if ([...displays.keys()].some(owner => !owner.disposeRows || !owner.resourceUsage)) removed = [...rendered.values()];
            const removedSet = new Set(removed), kept = new Set([...rendered.values()].filter(record => !removedSet.has(record)).map(record => record.row));
            const missing = state.rows.filter(row => !kept.has(row)), retainedResources = { bytes: 0, frames: 0 };
            for (const [owner] of displays) {
                const sources = [...rendered.values()].filter(record => record.owner === owner && kept.has(record.row)).map(record => record.sourceRow);
                if (sources.length && owner.resourceUsage) {
                    const usage = owner.resourceUsage(sources); retainedResources.bytes += usage.bytes; retainedResources.frames += usage.frames;
                }
            }
            if (prepareDisplay && missing.length) prepared = await controller.prepareDisplay(input => prepareDisplay({ ...input, rows: missing, allRows: input.rows, retainedResources }));
            if (disposed || requested !== paintEpoch) { if (prepared?.dispose) await prepared.dispose(); return; }
            if (prepared && (typeof prepared.renderFragments !== 'function' || typeof prepared.dispose !== 'function')) throw new TypeError('Prepared display renderer and disposer required');
            // Keep already mounted nodes in place. Moving an iframe through a
            // fragment or replaceChildren would reload it even if its row survived.
            await releaseRows(removed);
            if (disposed || requested !== paintEpoch) { if (prepared?.dispose) await prepared.dispose(); return; }
            if (prepared) displays.set(prepared, new Set(missing));
            toolbar.replaceChildren();
            for (const node of [...thread.children]) if (!node.classList.contains('ot-message')) node.remove();
            const earlier = button(text.earlier, () => act(() => controller.loadEarlier()));
            const latest = button(text.latest, () => act(() => openConversation(state.conversation.key), { paint: false }));
            earlier.disabled = !state.window?.hasEarlier || !!state.draft || !!state.pending;
            latest.disabled = !state.window?.hasNewer || !!state.draft || !!state.pending;
            toolbar.append(earlier, latest);
            if (!state.rows.length) {
                const empty = doc.createElement('p'); empty.textContent = state.window?.total ? text.noVisible : text.empty; thread.appendChild(empty);
            }
            let position = thread.firstChild;
            for (const row of state.rows) {
                const existing = rendered.get(row);
                if (existing) {
                    if (state.draft?.row === row) drawEditor(state, existing.node);
                    position = existing.node.nextSibling; continue;
                }
                const parts = (prepared?.renderFragments || renderFragments)({ row, body: row.body }), template = doc.createElement('template');
                if (!parts || typeof parts.bubbleHtml !== 'string') throw new TypeError('Display formatter must provide a message bubble');
                template.innerHTML = renderConversationMessageRow({ ...parts, index: row.index, id: parts.messageDomId ?? row.metadata.data.id, isUser: row.metadata.data.role === 'user' }, { escapeHtml });
                const node = template.content.firstElementChild, actions = node.querySelector('.msg-actions'); bindings.set(node, row);
                if (!node.querySelector('.msg-bubble')) throw new TypeError('Display formatter must include .msg-bubble');
                if (row.body.deferred.length) {
                    const notice = doc.createElement('p'); notice.className = 'record-deferred-content'; notice.textContent = text.deferred;
                    notice.appendChild(button(text.loadBody, () => act(async () => showBody(bindings.get(node)), { paint: false })));
                    node.querySelector('.msg-bubble').appendChild(notice);
                }
                const edit = iconButton('edit', text.edit, () => act(() => controller.beginEdit(bindings.get(node))), 'msg-action-btn edit-btn');
                edit.dataset.action = 'record-edit'; edit.disabled = !!state.pending || !!state.draft; actions.appendChild(edit);
                if (row.metadata.data.role === 'assistant') {
                    const history = iconButton('history', text.history + ' (' + row.responseVersions.count + ')', () => act(async () => { await controller.openVersions(bindings.get(node)); historyVisible = true; }, { paint: false, sync: true }), 'msg-action-btn history-btn', row.responseVersions.count);
                    history.dataset.action = 'record-history'; history.disabled = !!state.pending || !!state.draft; actions.appendChild(history);
                }
                if (typeof controller.deleteMessage === 'function') {
                    const remove = iconButton('delete', text.delete, () => act(() => controller.deleteMessage(bindings.get(node))), 'msg-action-btn del-btn');
                    remove.dataset.action = 'record-delete'; remove.disabled = !!state.pending || !!state.draft; actions.appendChild(remove);
                }
                thread.insertBefore(node, position);
                rendered.set(row, { row, sourceRow: row, node, owner: prepared || null, draft: row === state.draft?.row, lastMain: row === lastMain });
                if (state.draft?.row === row) drawEditor(state, node);
            }
            synchronize();
            if (prepared?.mount) await prepared.mount(thread);
            restoreAnchor(anchor);
        } catch (error) {
            if (prepared) {
                displays.delete(prepared);
                for (const [row, record] of rendered) if (record.owner === prepared) { record.node.remove(); rendered.delete(row); }
                if (prepared.dispose) await prepared.dispose();
            }
            throw error;
        } finally { paints--; busy(actionBusy || controller.current().busy); }
    }
    function synchronize() {
        if (disposed) return;
        const state = controller.current(), byIndex = new Map(state.rows.map(row => [row.index, row]));
        for (const node of thread.querySelectorAll('.ot-message')) {
            const row = byIndex.get(Number(node.dataset.mesid));
            if (row) {
                const old = bindings.get(node), record = rendered.get(old);
                if (record && old !== row) { rendered.delete(old); record.row = row; rendered.set(row, record); }
                bindings.set(node, row);
            }
            for (const action of node.querySelectorAll('[data-action="record-edit"], [data-action="record-history"], [data-action="record-delete"]')) action.disabled = !row || !!state.pending || !!state.draft;
        }
        const navigation = toolbar.querySelectorAll('.record-history-controls > button');
        if (navigation[0]) navigation[0].disabled = !state.window?.hasEarlier || !!state.draft || !!state.pending;
        if (navigation[1]) navigation[1].disabled = !state.window?.hasNewer || !!state.draft || !!state.pending;
        drawHistory(state);
        toolbar.querySelector('[data-record-retry]')?.remove();
        if (state.pending) {
            const effects = state.pending.phase === 'effects-failed';
            const retry = button(effects ? text.retryEffects : text.retrySave, retryPending);
            retry.dataset.recordRetry = 'true'; toolbar.appendChild(retry);
            status.textContent = effects ? text.savedEffectsFailed : text.failed;
        }
        busy(actionBusy || state.busy);
    }
    function delegate(event) {
        const target = event.target.closest('button[data-action]');
        const ownerRow = bindings.get(target?.closest('.ot-message')), display = rendered.get(ownerRow)?.owner;
        if (target && display?.handleAction && display.handlesAction?.(target.dataset.action)) {
            event.preventDefault(); event.stopPropagation();
            act(() => display.handleAction(target.dataset.action, target.dataset.frontendToken), { paint: false }); return;
        }
        const button = target, node = button?.closest('.ot-message'), row = node && bindings.get(node);
        if (!row || button.dataset.action.startsWith('record-') || button.parentElement !== node.querySelector('.msg-actions')) return;
        if (typeof onAction === 'function') act(() => onAction({ action: button.dataset.action, row, controller }), { paint: !['copy', 'speak'].includes(button.dataset.action) });
    }
    async function openConversation(key, { focusIndex, preserveScroll = false } = {}) {
        if (disposed) throw new Error('Conversation pane is closed');
        const anchor = preserveScroll ? scrollAnchor() : null;
        const request = ++navigationEpoch; paintEpoch++; busy(true); status.textContent = ''; closeBody();
        try {
            await controller.open(key, { focusIndex, beforeOpen: async () => {
                await releaseDisplay(); thread.replaceChildren(); toolbar.replaceChildren(); visible(historyHost, false); historyHost.replaceChildren();
            } });
            if (request === navigationEpoch) {
                historyVisible = false; await draw();
                if (anchor) restoreAnchor(anchor);
                else container.scrollTop = container.scrollHeight;
            }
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
        refresh: () => draw({ force: true }), synchronize,
        async close() {
            paintEpoch++; await controller.close(); disposed = true; navigationEpoch++; await releaseDisplay();
            thread.removeEventListener('click', delegate); closeHistory(); closeBody();
            container.replaceChildren(); historyHost.replaceChildren(); bodyHost.replaceChildren();
        }
    });
}

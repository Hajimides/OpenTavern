import { RecordValue as V, recordString, recordStringWindows, recordStringsEqual, firstTruthy } from './record-value.mjs';

// Run before group speaker selection, which may inspect a recovered assistant.
// Calling this again during the history pass is safe: successful recovery removes
// the pending marker. Keep references rather than spreading an unbounded list.
export async function restoreRecordPendingRegeneration(conv) {
    let list = await conv.get('messages');
    if (list?.kind !== 'array') list = V.value([]);
    const pending = await conv.get('_pendingResponseRegeneration');
    const pendingMessages = await pending?.get('messages');
    if (pendingMessages?.kind === 'array') {
        const messages = await list.items();
        const index = await pending.get('insertIndex');
        const number = !index ? NaN : Number(await (index.kind === 'scalar' ? index.native() : (await recordString(index)).native()));
        const insertAt = Math.max(0, Math.min(number || 0, messages.length));
        const recovered = (await pendingMessages.items()).map(item => item.clone());
        list = V.value(messages.slice(0, insertAt).concat(recovered, messages.slice(insertAt)));
        await conv.delete('_pendingResponseRegeneration');
    }
    await conv.set('messages', list);
    return list;
}

// Restore-time history normalization, in the same order as normalizeConversationSteps.
// Headers/group migration must run first; summary recovery runs afterward. Text
// and historical snapshots stay as immutable references throughout this pass.
// syncActiveVersions also applies syncActiveResponseVersion to every assistant
// message afterwards, as the page does before exporting.
export async function normalizeRecordMessageHistory(conv, { makeId = () => crypto.randomUUID(), now = () => Date.now(), signal, yieldAfterMs = 8,
    yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0)), syncActiveVersions = false } = {}) {
    if (!Number.isFinite(yieldAfterMs) || yieldAfterMs < 0) throw new RangeError('Invalid normalization yield budget');
    let deadline = performance.now() + yieldAfterMs;
    async function checkpoint() {
        check();
        if (performance.now() >= deadline) { await yieldToHost(); check(); deadline = performance.now() + yieldAfterMs; }
    }
    const check = () => { if (signal?.aborted) throw new DOMException('History normalization cancelled', 'AbortError'); };
    const native = async value => value ? value.native() : undefined;
    const truthy = async value => value ? value.truthy() : false;
    const field = (value, key) => value ? value.get(key) : undefined;
    const scalarNative = async value => value?.kind === 'scalar' ? native(value) : undefined;
    const number = async value => !value ? NaN : value.kind !== 'scalar' ? Number(await (await recordString(value)).native()) : Number(await native(value));
    const literal = V.value;
    const empty = () => literal('');
    if (!(conv instanceof V) || conv.kind !== 'object') throw new TypeError('Expected conversation object');
    check();
    const list = await restoreRecordPendingRegeneration(conv);
    const messages = await list.items();
    const positions = new Map(messages.map((msg, i) => [msg, i]));
    const roles = new Map(), stages = new Map(), byId = new Map(), linked = new Map(), userBefore = [];
    const idKey = async value => value?.kind === 'scalar' ? native(value) : value;
    function addIndex(map, key, position) {
        if (!map.has(key)) map.set(key, []);
        const values = map.get(key);
        if (!values.length || values[values.length - 1] < position) { values.push(position); return; }
        let low = 0, high = values.length;
        while (low < high) { const middle = (low + high) >>> 1; if (values[middle] < position) low = middle + 1; else high = middle; }
        if (values[low] !== position) values.splice(low, 0, position);
    }
    let previousUser = null;
    for (let i = 0; i < messages.length; i++) {
        await checkpoint(); const msg = messages[i];
        const role = await scalarNative(await field(msg, 'role')), stage = await scalarNative(await field(msg, 'stage'));
        roles.set(msg, role); stages.set(msg, stage); userBefore[i] = previousUser;
        if (role === 'user') previousUser = msg;
        addIndex(byId, await idKey(await field(msg, 'id')), i);
        if (role === 'assistant' && stage === 'second') addIndex(linked, await idKey(await field(msg, 'parentId')), i);
    }
    async function ensureIdentity(msg, stage) {
        if (!msg || !await msg.truthy()) return;
        if (!await truthy(await msg.get('id'))) {
            await msg.set('id', makeId());
            if (positions.has(msg)) addIndex(byId, await idKey(await msg.get('id')), positions.get(msg));
        }
        if (stage && await stage.truthy() && !await truthy(await msg.get('stage'))) {
            await msg.set('stage', stage);
            stages.set(msg, await native(stage));
        }
    }
    // Avoid eager makeId/now calls: their ordering is observable in migrated ids.
    async function idOrNew(value) { return await truthy(value) ? value : literal(makeId()); }
    async function timeOrNow(...values) {
        for (const value of values) if (await truthy(value)) return value;
        return literal(now());
    }
    async function userRecord(record, fallbackTime) {
        if (await record.type() === 'string') return literal({ id: makeId(), content: record, createdAt: fallbackTime || now() });
        if (record.kind === 'scalar' || !await record.has('content')) return null;
        const createdAt = await number(await timeOrNow(await record.get('createdAt'), await record.get('editedAt'), literal(fallbackTime)));
        return literal({ id: await idOrNew(await record.get('id')),
            content: await recordString(await firstTruthy(await record.get('content'), empty())),
            createdAt: Number.isFinite(createdAt) ? createdAt : now() });
    }
    async function ensureUsers(msg) {
        if (roles.get(msg) !== 'user') return [];
        await ensureIdentity(msg);
        let fallback = await number(await timeOrNow(await msg.get('createdAt'), await conv.get('updated'), await conv.get('created')));
        if (!Number.isFinite(fallback)) fallback = now();
        if (!await truthy(await msg.get('createdAt'))) await msg.set('createdAt', fallback);
        let source = await msg.get('userVersions');
        if (source?.kind !== 'array' || !(await source.items()).length) source = await msg.get('editHistory');
        const versions = [];
        for (const record of source?.kind === 'array' ? await source.items() : []) {
            await checkpoint(); const value = await userRecord(record, fallback); if (value) versions.push(value);
        }
        let active = await number(await msg.get('activeUserVersion'));
        if (Number.isInteger(active) && active >= 0 && active < versions.length) {
            await versions[active].set('content', await recordString(await firstTruthy(await msg.get('content'), await versions[active].get('content'), empty())));
        } else {
            const current = await recordString(await firstTruthy(await msg.get('content'), empty()));
            active = -1;
            for (let i = 0; i < versions.length; i++) {
                await checkpoint(); if (await recordStringsEqual(await versions[i].get('content'), current, { signal, checkpoint })) { active = i; break; }
            }
            if (active < 0) { versions.push(literal({ id: makeId(), content: current, createdAt: fallback })); active = versions.length - 1; }
        }
        await msg.set('userVersions', literal(versions)); await msg.set('activeUserVersion', active);
        await msg.set('content', versions[active] ? await versions[active].get('content') : await recordString(await firstTruthy(await msg.get('content'), empty())));
        await msg.delete('editHistory');
        const editedAt = await msg.get('editedAt');
        if (editedAt && await editedAt.type() !== 'null') {
            const value = await number(editedAt);
            if (Number.isFinite(value)) await msg.set('editedAt', value); else await msg.delete('editedAt');
        }
        return versions;
    }
    async function snapshot(msg, includeVersions = false) {
        const result = literal({});
        // JSON data normally has object messages. Match Object.keys for legacy
        // array/string records as well, rather than silently dropping them.
        async function* entries() {
            if (msg?.kind === 'scalar' && await msg.type() === 'string') {
                let index = 0;
                for await (const window of recordStringWindows(msg)) {
                    check();
                    for (let i = 0; i < window.length; i++) yield [String(index++), literal(window[i])];
                }
            } else if (msg) yield* await msg.fields();
        }
        for await (const [key, value] of entries()) {
            if (key === 'responseVersions' || key === 'activeResponseVersion' || key.startsWith('_')) continue;
            await result.set(key, value.clone());
        }
        if (includeVersions && msg) {
            const versions = await msg.get('responseVersions');
            if (versions?.kind === 'array') await result.set('responseVersions', versions.clone());
            const active = await msg.get('activeResponseVersion');
            if (Number.isInteger(await scalarNative(active))) await result.set('activeResponseVersion', active.clone());
        }
        return result;
    }
    async function linkedMessages(msg) {
        await ensureIdentity(msg, literal('main'));
        const key = await idKey(await msg.get('id'));
        // JS strict equality never matches NaN, unlike a Map's SameValueZero.
        return typeof key === 'number' && Number.isNaN(key) ? [] : (linked.get(key) || []).map(i => messages[i]);
    }
    async function userLink(msg) {
        let anchor = positions.get(msg);
        const parent = await msg.get('parentId');
        if (stages.get(msg) === 'second' && await truthy(parent)) {
            const key = await idKey(parent);
            if (!(typeof key === 'number' && Number.isNaN(key)) && byId.get(key)?.length) anchor = byId.get(key)[0];
        }
        const user = userBefore[anchor];
        if (!user) return null;
        const versions = await ensureUsers(user), active = await number(await user.get('activeUserVersion'));
        if (!versions[active]) return null;
        return { userMessageId: await user.get('id'), userVersionId: await versions[active].get('id'), userContent: await versions[active].get('content') };
    }
    async function responseRecord(record, msg) {
        if (await record.type() === 'string') {
            const message = await snapshot(msg); await message.set('content', record);
            return literal({ id: makeId(), createdAt: now(), message, linkedMessages: [] });
        }
        if (record.kind === 'scalar') record = literal({});
        const existing = await record.get('message');
        const message = await snapshot(existing && existing.kind !== 'scalar' ? existing : msg);
        const id = await idOrNew(await record.get('id'));
        const createdAt = await number(await timeOrNow(await record.get('createdAt'), await record.get('created')));
        const linkedRecords = await record.get('linkedMessages'), children = [];
        if (linkedRecords?.kind === 'array') for (const child of await linkedRecords.items()) children.push(await snapshot(child, true));
        const normalized = literal({ id, createdAt, message, linkedMessages: children });
        for (const key of ['userMessageId', 'userVersionId']) {
            const value = await record.get(key); if (await truthy(value)) await normalized.set(key, await recordString(value));
        }
        if (await record.has('userContent')) await normalized.set('userContent', await recordString(await firstTruthy(await record.get('userContent'), empty())));
        return normalized;
    }
    async function ensureResponses(msg) {
        await ensureIdentity(msg, await firstTruthy(await msg.get('stage'), literal('main')));
        const current = await msg.get('responseVersions'), source = current?.kind === 'array' ? await current.items() : [];
        let versions = [], active;
        if (!source.length) {
            const id = makeId();
            const createdAt = await timeOrNow(await msg.get('createdAt'), await conv.get('updated'), await conv.get('created'));
            const message = await snapshot(msg), children = [];
            if (stages.get(msg) !== 'second') for (const child of await linkedMessages(msg)) children.push(await snapshot(child, true));
            const record = literal({ id, createdAt, message, linkedMessages: children });
            const link = await userLink(msg);
            if (link) for (const [key, value] of Object.entries(link)) await record.set(key, value);
            versions = [record]; active = 0;
        } else {
            for (const record of source) { await checkpoint(); versions.push(await responseRecord(record, msg)); }
            active = await number(await msg.get('activeResponseVersion'));
            if (!Number.isInteger(active) || active < 0 || active >= versions.length) active = versions.length - 1;
        }
        await msg.set('responseVersions', literal(versions)); await msg.set('activeResponseVersion', active);
    }
    for (const msg of messages) {
        await checkpoint(); if (!await msg.truthy()) continue;
        await ensureIdentity(msg);
        if (roles.get(msg) === 'assistant') {
            const swipes = await msg.get('swipes');
            if (swipes?.kind === 'array') {
                const choices = [];
                for (const item of await swipes.items()) if (await item.type() === 'string') choices.push(item);
                if (choices.length) {
                    let active = await number(await msg.get('swipe_id'));
                    if (!Number.isInteger(active) || active < 0 || active >= choices.length) active = 0;
                    await msg.set('swipes', literal(choices)); await msg.set('swipe_id', active); await msg.set('content', choices[active]);
                } else { await msg.delete('swipes'); await msg.delete('swipe_id'); }
            }
            await ensureResponses(msg);
        }
        if (roles.get(msg) === 'user') await ensureUsers(msg);
    }
    // In message order, so a parent's linked snapshots carry the second-stage
    // versions created above.
    if (syncActiveVersions) for (const msg of messages) {
        await checkpoint();
        if (!await msg.truthy() || roles.get(msg) !== 'assistant') continue;
        const versions = await msg.get('responseVersions');
        const active = versions?.kind === 'array' ? (await versions.items())[await number(await msg.get('activeResponseVersion'))] : undefined;
        if (!active) continue;
        await active.set('message', await snapshot(msg));
        const children = [];
        if (stages.get(msg) !== 'second') for (const child of await linkedMessages(msg)) children.push(await snapshot(child, true));
        await active.set('linkedMessages', literal(children));
    }
    // Preserve original favorite values (the old filter normalizes only its key).
    const favorites = await conv.get('favoriteMessageIds'), seen = new Set(), live = new Set(), kept = [];
    for (const msg of messages) {
        await checkpoint();
        if (!await msg.truthy() || roles.get(msg) === 'system') continue;
        for (const key of ['id', 'messageId']) {
            const value = await msg.get(key);
            if (await truthy(value)) live.add(await (await recordString(value)).native());
        }
    }
    if (favorites?.kind === 'array') for (const item of await favorites.items()) {
        await checkpoint();
        const key = await (await recordString(await firstTruthy(item, empty()))).native();
        if (!key || seen.has(key)) continue;
        seen.add(key); if (live.has(key)) kept.push(item);
    }
    await conv.set('favoriteMessageIds', literal(kept));
    check(); return conv;
}

import { RecordValue as V, recordString } from './record-value.mjs';
import { restoreRecordPendingRegeneration } from './record-message-history.mjs';

// Matches the header/group part of normalizeConversationSteps. Card bodies and
// message bodies remain immutable references; only names and control fields are
// decoded. Run history normalization after this pass, then summary recovery.
export async function normalizeRecordConversationHeader(conv, {
    makeId = () => crypto.randomUUID(), now = () => Date.now(), signal,
    yieldAfterMs = 8, yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0))
} = {}) {
    if (!(conv instanceof V) || conv.kind !== 'object') throw new TypeError('Expected conversation object');
    if (!Number.isFinite(yieldAfterMs) || yieldAfterMs < 0) throw new RangeError('Invalid normalization yield budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Header normalization cancelled', 'AbortError'); };
    let deadline = performance.now() + yieldAfterMs;
    async function checkpoint() {
        check();
        if (performance.now() >= deadline) { await yieldToHost(); check(); deadline = performance.now() + yieldAfterMs; }
    }
    const field = async (value, key) => value?.get(key);
    const truthy = async value => !!value && await value.truthy();
    const scalar = async value => value?.kind === 'scalar' ? value.native() : undefined;
    const text = async value => (await recordString(value)).native();
    async function key(character) {
        const name = await field(character, 'name');
        if (!await truthy(name)) return '';
        // The legacy registry requires a string name (it calls .trim directly).
        if (await name.type() !== 'string') throw Object.assign(new TypeError('Character name must be a string'), { code: 'RECORD_INVALID_CONVERSATION' });
        return (await name.native()).trim().toLowerCase();
    }
    async function addedAt(member) {
        const added = await field(member, 'addedAt');
        if (await truthy(added)) return added;
        const created = await conv.get('created');
        return await truthy(created) ? created : V.value(now());
    }
    async function memberCharacter(member) {
        const character = await field(member, 'character');
        return await truthy(character) ? character : member;
    }
    check();
    const messages = await restoreRecordPendingRegeneration(conv);
    if (!await conv.has('group')) await conv.set('group', null);
    let group = await conv.get('group');
    let members = await field(group, 'members');
    if (!await truthy(group) || members?.kind !== 'array') {
        const participants = await conv.get('participants'), characters = await conv.get('characters');
        const legacy = participants?.kind === 'array' ? await participants.items() : characters?.kind === 'array' ? await characters.items() : [];
        const character = await conv.get('character');
        const items = await truthy(character) ? [V.value({ character })].concat(legacy) : legacy;
        const seen = new Set(), migrated = [];
        for (let i = 0; i < items.length; i++) {
            await checkpoint();
            const item = items[i], card = await memberCharacter(item), registryKey = await key(card);
            if (!registryKey || seen.has(registryKey)) continue;
            seen.add(registryKey);
            const order = await field(item, 'order');
            migrated.push(V.value({ character: card.clone(), muted: await truthy(await field(item, 'muted')),
                order: await order?.type() === 'number' ? order : i, addedAt: await addedAt(item) }));
        }
        if (migrated.length === 1) await conv.set('character', await migrated[0].get('character'));
        else if (migrated.length >= 2) {
            group = V.value({ members: migrated }); await conv.set('group', group);
        }
        members = await field(group, 'members');
    }
    if (await truthy(group) && members?.kind === 'array') {
        const seen = new Set(), normalized = [], originals = await members.items();
        for (let i = 0; i < originals.length; i++) {
            await checkpoint();
            const member = originals[i], character = await memberCharacter(member), registryKey = await key(character);
            if (!registryKey || seen.has(registryKey)) continue;
            seen.add(registryKey);
            // Object.assign({}, member) retains wrapper metadata, including array
            // indices; do not clone or materialize a character's large fields.
            const next = V.value({});
            if (await truthy(await field(member, 'character'))) {
                for (const [name, value] of await member.fields()) await next.set(name, value);
            }
            await next.set('character', character);
            await next.set('muted', await truthy(await field(member, 'muted')));
            await next.set('order', i); // Original index, including gaps after deduplication.
            await next.set('addedAt', await addedAt(member));
            normalized.push(next);
        }
        await group.set('members', normalized);
        if (normalized.length === 1) {
            await conv.set('character', await normalized[0].get('character')); await conv.set('group', null);
        } else if (!normalized.length) await conv.set('group', null);
        else {
            await conv.set('character', null);
            if (!await truthy(await group.get('id'))) await group.set('id', makeId());
            if (!await truthy(await group.get('name'))) {
                const names = [];
                for (const member of normalized) names.push(await scalar(await (await member.get('character')).get('name')));
                await group.set('name', names.join(' + '));
            }
            const strategy = await group.get('replyStrategy');
            if (!await truthy(strategy) || await scalar(strategy) === 'list_order') await group.set('replyStrategy', 'sticky');
            if (!await truthy(await group.get('generationMode'))) await group.set('generationMode', 'switch');
            const activeName = await group.get('activeSpeakerName');
            const storedName = await truthy(activeName) ? (await text(activeName)).trim() : '';
            const available = new Map();
            for (const member of normalized) {
                await checkpoint();
                if (await truthy(await member.get('muted'))) continue;
                const character = await member.get('character');
                available.set(await key(character), character);
            }
            let active = available.get(storedName.toLowerCase());
            if (!active && !storedName && available.size) {
                const history = await messages.items();
                for (let i = history.length - 1; i >= 0; i--) {
                    await checkpoint();
                    const msg = history[i];
                    if (await scalar(await msg.get('role')) !== 'assistant' || await scalar(await msg.get('stage')) === 'second') continue;
                    const speaker = await msg.get('speaker');
                    if (!await truthy(speaker)) continue;
                    const name = await speaker.type() === 'string' ? speaker : await speaker.get('name');
                    const match = await truthy(name) ? (await text(name)).trim().toLowerCase() : '';
                    active = available.get(match);
                    if (active) break;
                }
            }
            if (!active) active = available.values().next().value;
            await group.set('activeSpeakerName', active ? await active.get('name') : '');
            if (!storedName && active) await conv.set('_nextGroupSpeaker', active);
        }
    }
    await conv.set('schemaVersion', 2);
    await conv.delete('characters'); await conv.delete('participants');
    if (await conv.has('worldInfoActivationOverride')) {
        const override = await scalar(await conv.get('worldInfoActivationOverride'));
        if (override !== 'constant' && override !== 'off') await conv.delete('worldInfoActivationOverride');
    }
    check();
    return conv;
}

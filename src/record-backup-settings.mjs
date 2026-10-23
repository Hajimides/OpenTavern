import { RecordValue as V, recordString } from './record-value.mjs';
import { recordJsonText } from './record-summary.mjs';

function checkpoints({ signal, yieldAfterMs = 8, yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0)) } = {}) {
    if (!Number.isFinite(yieldAfterMs) || yieldAfterMs < 0) throw new RangeError('Invalid settings yield budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Settings restoration cancelled', 'AbortError'); };
    let deadline = performance.now() + yieldAfterMs;
    check();
    return async () => {
        check();
        if (performance.now() >= deadline) { await yieldToHost(); check(); deadline = performance.now() + yieldAfterMs; }
    };
}
const scalar = async value => value?.kind === 'scalar' ? value.native() : undefined;
const truthy = async value => !!value && await value.truthy();
async function fingerprint(value, checkpoint) {
    let length = 0, hash = 2166136261;
    for await (const part of recordJsonText(value, { checkpoint })) {
        length += part.length;
        for (let i = 0; i < part.length; i++) hash = Math.imul(hash ^ part.charCodeAt(i), 16777619);
    }
    return length + ':' + (hash >>> 0);
}
async function equal(left, right, checkpoint) {
    const a = recordJsonText(left, { checkpoint })[Symbol.asyncIterator]();
    const b = recordJsonText(right, { checkpoint })[Symbol.asyncIterator]();
    let av = '', bv = '', adone = false, bdone = false;
    try {
        for (;;) {
            await checkpoint();
            if (!av && !adone) { const next = await a.next(); av = next.value || ''; adone = !!next.done; }
            if (!bv && !bdone) { const next = await b.next(); bv = next.value || ''; bdone = !!next.done; }
            if (adone || bdone) return adone === bdone && !av && !bv;
            const count = Math.min(av.length, bv.length);
            if (av.slice(0, count) !== bv.slice(0, count)) return false;
            av = av.slice(count); bv = bv.slice(count);
        }
    } finally { await a.return(); await b.return(); }
}

// Local entries remain in their original order, including legacy malformed local
// entries. Incoming entries must be objects; IDs win, otherwise content excluding
// id is compared exactly in JSON property order. Hashes only select candidates.
export async function mergeRecordRegexScripts(local, incoming, options = {}) {
    const checkpoint = checkpoints(options), list = local?.kind === 'array' ? (await local.items()).slice() : [];
    const ids = new Set(), content = new Map();
    async function inspect(script) {
        const id = await script.get('id');
        const idText = !id || await id.type() === 'null' || await id.type() === 'undefined' ? '' : await (await recordString(id)).native();
        const view = script.clone(); await view.delete('id');
        return { id: idText, view, hash: await fingerprint(view, checkpoint) };
    }
    function remember(entry) {
        if (entry.id !== '') ids.add(entry.id);
        if (!content.has(entry.hash)) content.set(entry.hash, []);
        content.get(entry.hash).push(entry.view);
    }
    for (const script of list) { await checkpoint(); if (script.kind === 'object') remember(await inspect(script)); }
    let added = 0;
    for (const script of incoming?.kind === 'array' ? await incoming.items() : []) {
        await checkpoint();
        if (script.kind !== 'object') continue;
        const entry = await inspect(script);
        if (entry.id !== '') { if (ids.has(entry.id)) continue; }
        else {
            let found = false;
            for (const previous of content.get(entry.hash) || []) {
                if (await equal(previous, entry.view, checkpoint)) { found = true; break; }
            }
            if (found) continue;
        }
        remember(entry); list.push(script); added++;
    }
    return { list: V.value(list), added };
}

// worldBookIds is the set of truthy books in the resulting local-first merge.
// Independent preset import remains outside this resolver, matching the page.
export async function mergeRecordBackupSettings(local, incoming, {
    apiKeys = false, globalRegex = false, worldBookIds = new Set(), ...options
} = {}) {
    const checkpoint = checkpoints(options), next = V.value({});
    if (local?.kind !== 'object') local = V.value({});
    if (incoming?.kind !== 'object') throw new TypeError('Expected backup settings');
    for (const [key, value] of await local.fields()) { await checkpoint(); await next.set(key, value); }
    for (const [key, value] of await incoming.fields()) { await checkpoint(); await next.set(key, value); }
    async function keep(key) {
        const value = await local.get(key);
        if (!value || await value.type() === 'undefined') await next.delete(key);
        else await next.set(key, value);
    }
    await keep('sillyTavernPresetLibrary'); await keep('sillyTavernPreset');
    if (!apiKeys) for (const key of ['apiKey', 'summarizeApiKey', 'ttsApiKey', 'saveApiKey', 'saveTtsApiKey']) await keep(key);
    for (const key of ['regexScripts', 'regexScriptsEnabled', 'regexScriptsPrompted']) await keep(key);
    const merged = await mergeRecordRegexScripts(await local.get('regexScripts'), await incoming.get('regexScripts'), options);
    if (merged.added) {
        await next.set('regexScripts', merged.list);
        if (await scalar(await local.get('regexScriptsEnabled')) !== true) {
            await next.set('regexScriptsEnabled', globalRegex === true); await next.set('regexScriptsPrompted', true);
        }
    }
    const bookIds = [], seen = new Set();
    for (const source of [await local.get('globalWorldBookIds'), await incoming.get('globalWorldBookIds')]) {
        for (const entry of source?.kind === 'array' ? await source.items() : []) {
            await checkpoint();
            const id = await scalar(entry);
            if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,80}$/i.test(id) || seen.has(id) || !worldBookIds.has(id)) continue;
            seen.add(id); bookIds.push(id);
        }
    }
    await next.set('globalWorldBookIds', bookIds);
    await next.set('backupIncludeApiKeys', await truthy(await local.get('backupIncludeApiKeys')));
    return next;
}

export async function compareRecordBackupRegex({ incoming, incomingScripts, local, localSettings, signal }) {
    const localScripts = localSettings?.kind === 'object' ? await local.tree.get(localSettings, 'regexScripts') : null;
    const left = localScripts ? V.from(local.reader, localScripts, { sanitize: true }) : V.value([]);
    const right = V.from(incoming.reader, incomingScripts, { sanitize: true });
    return (await mergeRecordRegexScripts(left, right, { signal })).added;
}

export function createRecordBackupSettingsResolver({ apiKeys = false, globalRegex = false } = {}) {
    return async function resolveSettings({ writer, plan, signal }) {
        const localRef = plan.local && await plan.local.field('settings');
        const local = localRef?.kind === 'object' ? V.from(plan.local.reader, localRef, { sanitize: true }) : V.value({});
        const incoming = V.from(plan.incoming.reader, plan.settings, { sanitize: true });
        const books = plan.local ? await plan.local.map('worldBooks', { truthyOnly: true }) : new Map();
        const worldBookIds = new Set(books.keys());
        for (const book of plan.worldBooks) worldBookIds.add(book.id);
        const merged = await mergeRecordBackupSettings(local, incoming, { apiKeys, globalRegex, worldBookIds, signal });
        return merged.emit(writer);
    };
}

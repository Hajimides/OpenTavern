import { createJsonRecordTreeWriter } from './json-record-tree.mjs';
import { RecordArrayDraft } from './record-array-draft.mjs';

const omitted = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);
const fail = message => Object.assign(new Error(message), { code: 'RECORD_PATCH_INVALID' });
const kind = value => value === null || typeof value !== 'object' ? 'scalar' : Array.isArray(value) ? 'array' : 'object';

// Capture JSON containers before any asynchronous IO. Text is immutable and is
// shared; structuredClone would duplicate large changed fields needlessly.
function capture(value, ancestors = new Set(), depth = 0, arrayItem = false) {
    if (value === undefined) { if (arrayItem) return null; throw fail('Use remove to delete a field'); }
    if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'object' || depth >= 256 || ancestors.has(value)) throw fail('Patch values must be acyclic JSON data');
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw fail('Patch values must be plain JSON containers');
    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            const result = [];
            for (let i = 0; i < value.length; i++) {
                const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
                if (descriptor && !('value' in descriptor)) throw fail('Patch values cannot contain accessors');
                result.push(capture(descriptor?.value, ancestors, depth + 1, true));
            }
            return result;
        }
        const result = {};
        for (const key of Object.keys(value)) {
            if (omitted.has(key)) continue;
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (!descriptor || !('value' in descriptor)) throw fail('Patch values cannot contain accessors');
            if (descriptor.value === undefined) continue;
            Object.defineProperty(result, key, { value: capture(descriptor.value, ancestors, depth + 1), enumerable: true });
        }
        return result;
    } finally { ancestors.delete(value); }
}
function path(value) {
    if (!Array.isArray(value) || !value.length || value.length > 256 || value.some(key =>
        typeof key !== 'string' && !(Number.isSafeInteger(key) && key >= 0) || typeof key === 'string' && omitted.has(key))) {
        throw fail('Expected a nonempty safe field/index path');
    }
    return value.slice();
}

export function captureRecordSnapshotValue(value) { return capture(value); }

export function captureRecordSnapshotEdits(operations) {
    if (!Array.isArray(operations)) throw fail('Expected patch operations');
    return operations.map(edit => {
        if (!edit || !['set', 'remove', 'splice', 'copy'].includes(edit.op)) throw fail('Unknown patch operation');
        const result = { op: edit.op, path: path(edit.path) };
        if (edit.op === 'set') result.value = capture(edit.value);
        if (edit.op === 'copy') result.from = path(edit.from);
        if (edit.op === 'splice') {
            if (!Number.isSafeInteger(edit.index) || edit.index < 0 || !Number.isSafeInteger(edit.deleteCount) || edit.deleteCount < 0 || !Array.isArray(edit.items)) throw fail('Invalid array splice');
            result.index = edit.index; result.deleteCount = edit.deleteCount; result.items = capture(edit.items);
        }
        return result;
    });
}

// Shared sequential copy/splice semantics for persistence and precommit reads.
export async function createRecordSnapshotDraft(snapshot, operations, { signal, maxNodes = Infinity, maxMetadataBytes = 1024 * 1024 } = {}) {
    const check = () => { if (signal?.aborted) throw new DOMException('Snapshot draft cancelled', 'AbortError'); };
    check();
    if (maxNodes !== Infinity && (!Number.isSafeInteger(maxNodes) || maxNodes < 1 || maxNodes > 1000000)) throw new RangeError('Invalid draft node budget');
    const edits = captureRecordSnapshotEdits(operations);
    let nodes = 0, metadataRemaining = maxMetadataBytes;
    function own(node) { if (++nodes > maxNodes) throw Object.assign(fail('Draft node budget exceeded'), { code: 'RECORD_READ_BUDGET' }); return node; }
    const sourced = handle => own({ handle, kind: handle.kind, dirty: false, children: null });
    const literal = value => own({ value, kind: kind(value), dirty: true, children: null });
    const loadItem = async (source, index) => { check(); return sourced(await snapshot.field(source, index)); };
    const root = sourced(snapshot.root);
    async function expand(node) {
        check();
        if (node.kind === 'scalar') throw fail('Cannot traverse a scalar');
        if (node.children) return;
        if (node.kind === 'object') {
            const children = new Map();
            if (node.handle) {
                if (Number.isFinite(maxNodes)) {
                    if (metadataRemaining < 1) throw Object.assign(fail('Draft metadata budget exceeded'), { code: 'RECORD_READ_BUDGET' });
                    const entries = await snapshot.objectEntries(node.handle, { maxEntries: maxNodes - nodes, maxBytes: metadataRemaining, signal });
                    metadataRemaining -= entries.bytesRead;
                    for (const { key, handle } of entries.items) children.set(key, sourced(handle));
                } else for (const key of await snapshot.fields(node.handle)) { check(); children.set(key, sourced(await snapshot.field(node.handle, key))); }
            } else for (const [key, value] of Object.entries(node.value)) children.set(key, literal(value));
            node.children = children;
        } else if (node.handle) {
            const count = await snapshot.arrayLength(node.handle);
            node.children = new RecordArrayDraft(count ? [{ source: node.handle, offset: 0, count }] : []);
        } else node.children = new RecordArrayDraft([{ items: node.value.map(literal) }]);
    }
    async function child(node, key) {
        if (node.kind === 'array') {
            if (!Number.isSafeInteger(key) || key < 0 || key >= node.children.length) throw fail('Array index does not exist; use splice to append');
            return node.children.get(key, loadItem);
        }
        if (typeof key !== 'string') throw fail('Object paths require string keys');
        return node.children.get(key);
    }
    async function locate(parts, dirty) {
        let node = root;
        for (const key of parts) {
            await expand(node); if (dirty) node.dirty = true;
            node = await child(node, key);
            if (!node) throw fail('Patch parent does not exist');
        }
        return node;
    }
    function clone(node) {
        return own({ ...node, children: !node.children ? null : node.kind === 'array' ? node.children.clone(clone)
            : new Map(Array.from(node.children, ([key, value]) => [key, clone(value)])) });
    }
    for (const edit of edits) {
        check();
        // Capture the source at this operation's point in time. Later edits must
        // not mutate a response-history snapshot copied from the current message.
        const copied = edit.op === 'copy' ? clone(await locate(edit.from, false)) : null;
        if (edit.op === 'splice') {
            const node = await locate(edit.path, true); await expand(node);
            if (node.kind !== 'array' || edit.index > node.children.length || edit.deleteCount > node.children.length - edit.index) throw fail('Splice range does not exist');
            node.children.splice(edit.index, edit.deleteCount, edit.items.map(literal));
            node.dirty = true; continue;
        }
        const parent = await locate(edit.path.slice(0, -1), true); await expand(parent); parent.dirty = true;
        const key = edit.path.at(-1);
        await child(parent, key); // Validate object key / existing array index.
        if (edit.op === 'remove') {
            if (parent.kind !== 'object') throw fail('Use splice to remove array items');
            parent.children.delete(key);
        } else if (parent.kind === 'array') parent.children.splice(key, 1, [copied || literal(edit.value)]);
        else parent.children.set(key, copied || literal(edit.value));
    }
    return { root, expand, child, loadItem, literal, check };
}

// Sequential explicit operations, like editing a JSON document. They never infer
// deletion from fields omitted by readFields or from a page not currently loaded.
// The result is sealed only; caller publishes and then replaces its pinned view.
export async function stageRecordSnapshotPatch(store, snapshot, operations, { signal, now = Date.now(), inherit = true, writerId = '' } = {}) {
    const check = () => { if (signal?.aborted) throw new DOMException('Snapshot patch cancelled', 'AbortError'); };
    check();
    if (!Number.isFinite(now)) throw fail('Invalid save timestamp');
    const edits = captureRecordSnapshotEdits(operations);
    if (!edits.length) { await snapshot.fields(snapshot.root); return { unchanged: true, head: snapshot.head, stage: null }; }
    const { root, expand, loadItem, literal } = await createRecordSnapshotDraft(snapshot, edits, { signal });
    await expand(root);
    if (root.children.get('conversations')?.kind !== 'object') throw fail('Snapshot requires a conversation dictionary');
    root.dirty = true;
    root.children.set('lastSaved', literal(now));
    // The control head is authoritative; do not perpetuate a legacy main's tuple.
    root.children.delete('storageCommit');
    check();
    const stage = await snapshot.fork(store, { inherit, writerId });
    const writer = createJsonRecordTreeWriter(stage, { signal });
    async function emit(node) {
        check();
        if (!node.dirty && node.handle) return snapshot.project(writer, node.handle, { inherit: !!stage.baseGenerationId });
        if (node.kind === 'scalar') return writer.value(node.value);
        await expand(node);
        if (node.kind === 'array') {
            if (!stage.baseGenerationId) return writer.array((async function* () {
                for await (const item of node.children.values(loadItem)) yield await emit(item);
            })());
            return writer.arrayRanges((async function* () {
                for (const part of node.children.parts) {
                    if (part.items) {
                        if (!part.items.length) continue;
                        const source = await writer.array((async function* () { for (const item of part.items) yield await emit(item); })());
                        yield { source, offset: 0, count: part.items.length };
                    } else yield { source: await snapshot.project(writer, part.source, { inherit: true }), offset: part.offset, count: part.count };
                }
            })());
        }
        return writer.object((async function* () {
            for (const [key, value] of node.children) { if (!omitted.has(key)) yield { key, child: await emit(value) }; }
        })());
    }
    try {
        const ref = await emit(root), result = await writer.finish(ref); check();
        return { stage, ...result, unchanged: false };
    } catch (failure) {
        try { await stage.discard(); } catch (cleanupError) { failure.cleanupError = cleanupError; }
        throw failure;
    }
}

import { createJsonRecordTreeReader, RECORD_PACK_BUDGET } from './json-record-tree.mjs';
import { createFullBackupByteStream } from './full-backup-stream.mjs';
const SCALAR_BYTES = 256 * 1024 * 1024;
const emittedStrings = new WeakMap();
const omittedKeys = new Set(['__proto__', 'prototype', 'constructor', 'mvuSnapshot', 'mvuSwipeSnapshots', '_mvuRuntime', 'streamingDraft']);

// Mutable normalization views contain record references, not whole message text.
// Reading fields loads only container edges. Snapshots clone these small views;
// unchanged text remains immutable and is shared by the destination writer.
export class RecordValue {
    constructor({ reader, tree, ref, value, kind }) {
        this.reader = reader; this.tree = tree; this.ref = ref;
        this.kind = ref?.kind || kind;
        this.literal = value;
        this.loaded = !ref;
        this.children = null;
        this.scalarType = undefined;
    }
    static from(reader, ref, { sanitize = false } = {}) {
        const value = new RecordValue({ reader, tree: createJsonRecordTreeReader(reader), ref });
        value.sanitize = sanitize; return value;
    }
    static value(value) {
        if (value instanceof RecordValue) return value;
        const kind = value !== null && typeof value === 'object' ? Array.isArray(value) ? 'array' : 'object' : 'scalar';
        const result = new RecordValue({ value, kind });
        if (kind !== 'scalar') {
            result.children = new Map(Object.entries(value).map(([key, item]) => [key, RecordValue.value(item)]));
            result.literal = undefined;
        }
        return result;
    }
    static stringParts(parts) {
        const value = new RecordValue({ kind: 'scalar' });
        value.loaded = false; value.parts = parts; value.scalarType = 'string'; return value;
    }
    child(ref) {
        const value = new RecordValue({ reader: this.reader, tree: this.tree, ref });
        value.sanitize = this.sanitize; return value;
    }
    async fields() {
        if (this.children) return this.children;
        if (this.kind === 'scalar') return new Map();
        this.children = new Map();
        if (this.kind === 'object') {
            for await (const { key, child } of this.tree.properties(this.ref)) {
                if (this.sanitize && omittedKeys.has(key)) continue;
                this.children.set(key, this.child(child));
            }
        } else if (this.kind === 'array') {
            for await (const { key, child } of this.tree.members(this.ref)) this.children.set(String(key), this.child(child));
        }
        return this.children;
    }
    async get(key) { return (await this.fields()).get(String(key)); }
    async has(key) { return (await this.fields()).has(String(key)); }
    async set(key, value) {
        if (this.kind === 'scalar') return;
        (await this.fields()).set(String(key), value instanceof RecordValue ? value : RecordValue.value(value));
    }
    async delete(key) { (await this.fields()).delete(String(key)); }
    async items() { return this.kind === 'array' ? Array.from(await this.fields()).filter(([key]) => /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < 4294967295).map(([, value]) => value) : []; }
    async native() {
        if (this.kind === 'scalar') {
            if (!this.loaded) {
                if (this.parts) {
                    const pieces = []; let length = 0;
                    for await (const piece of recordStringWindows(this)) {
                        length += piece.length;
                        if (length > SCALAR_BYTES) throw new RangeError('Normalized string exceeds scalar budget');
                        pieces.push(piece);
                    }
                    this.literal = pieces.join('');
                } else this.literal = await this.tree.materialize(this.ref, { maxBytes: SCALAR_BYTES });
                this.loaded = true;
            }
            return this.literal;
        }
        const result = this.kind === 'array' ? [] : {};
        for (const [key, value] of await this.fields()) Object.defineProperty(result, key,
            { value: await value.native(), enumerable: true, writable: true, configurable: true });
        return result;
    }
    async type() {
        if (this.kind !== 'scalar') return 'object';
        if (this.loaded) return this.literal === null ? 'null' : typeof this.literal;
        if (this.scalarType) return this.scalarType;
        const stream = this.tree.scalarChunks(this.ref)[Symbol.asyncIterator]();
        try {
            const first = await stream.next();
            if (first.done) throw new Error('Missing scalar token');
            const byte = first.value[0];
            this.scalarType = byte === 34 ? 'string' : byte === 110 ? 'null' : byte === 116 || byte === 102 ? 'boolean' : 'number';
            return this.scalarType;
        } finally { await stream.return(); }
    }
    async truthy() {
        if (this.kind !== 'scalar') return true;
        if (await this.type() === 'string' && !this.loaded) {
            if (this.parts) { for await (const piece of recordStringWindows(this)) if (piece.length) return true; return false; }
            return (await this.reader.recordInfo(this.ref.node)).bytes > 2;
        }
        return !!await this.native();
    }
    clone() {
        const result = new RecordValue({ reader: this.reader, tree: this.tree, ref: this.ref, value: this.literal, kind: this.kind });
        result.loaded = this.loaded; result.scalarType = this.scalarType; result.parts = this.parts;
        result.sanitize = this.sanitize;
        if (this.children) result.children = new Map(Array.from(this.children, ([key, value]) => [key, value.clone()]));
        return result;
    }
    async emit(writer) {
        if (this.ref && !this.children) return writer.copy(this.reader, this.ref);
        if (this.kind !== 'scalar' && writer.pack) {
            // A small rebuilt subtree is one pack rather than a record per
            // value; stored scalars keep their exact bytes.
            const item = await this.packItem({ remaining: RECORD_PACK_BUDGET });
            const ref = item && await writer.pack(item);
            if (ref) return ref;
        }
        if (this.kind === 'scalar') {
            if (!this.parts) return writer.value(this.literal);
            if (!emittedStrings.has(writer)) emittedStrings.set(writer, new WeakMap());
            const strings = emittedStrings.get(writer);
            if (!strings.has(this.parts)) strings.set(this.parts, writer.scalar(this.bytes()));
            return strings.get(this.parts);
        }
        if (this.kind === 'array') {
            const self = this;
            return writer.array((async function* () { for (const child of await self.items()) yield await child.emit(writer); })());
        }
        const self = this;
        return writer.object((async function* () {
            for (const [key, child] of await self.fields()) {
                if (omittedKeys.has(key)) continue;
                yield { key, child: await child.emit(writer) };
            }
        })());
    }
    // The subtree as a writer.pack item, or null once it exceeds the budget.
    // An unchanged container is read without loading it into this view.
    async packItem(budget) {
        const collect = async (chunks, limit) => {
            const parts = []; let length = 0;
            for await (const chunk of chunks) { length += chunk.byteLength; if (length > limit) return null; parts.push(chunk); }
            const bytes = new Uint8Array(length); let offset = 0;
            for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
            return bytes;
        };
        if (this.kind === 'scalar') {
            let bytes;
            if (this.parts || this.ref) bytes = await collect(this.bytes(), budget.remaining);
            else {
                const text = JSON.stringify(this.literal);
                bytes = text === undefined ? null : new TextEncoder().encode(text);
            }
            if (!bytes?.byteLength || (budget.remaining -= bytes.byteLength + 20) < 0) return null;
            return { kind: 'scalar', bytes };
        }
        const entries = [];
        if ((budget.remaining -= 24) < 0) return null;
        const add = async (key, child) => {
            if ((budget.remaining -= 12 + new TextEncoder().encode(JSON.stringify(key)).byteLength) < 0) return false;
            const item = await child.packItem(budget);
            if (item) entries.push({ key, child: item });
            return !!item;
        };
        if (this.ref && !this.children) {
            const source = this.kind === 'object' ? this.tree.properties(this.ref) : this.tree.members(this.ref);
            for await (const { key, child } of source) {
                if (this.kind === 'object' && omittedKeys.has(key)) continue;
                if (!await add(this.kind === 'array' ? entries.length : key, this.child(child))) return null;
            }
        } else if (this.kind === 'array') {
            for (const child of await this.items()) if (!await add(entries.length, child)) return null;
        } else {
            for (const [key, child] of await this.fields()) {
                if (omittedKeys.has(key)) continue;
                if (!await add(key, child)) return null;
            }
        }
        return { kind: this.kind, entries };
    }
    bytes() {
        if (this.kind !== 'scalar') throw new TypeError('Expected scalar');
        if (!this.parts) return this.ref ? this.tree.scalarChunks(this.ref) : createFullBackupByteStream(this.literal);
        const self = this;
        return (async function* () {
            const encoder = new TextEncoder(); let bytes = 2;
            yield encoder.encode('"');
            for await (const piece of recordStringWindows(self)) {
                const chunk = encoder.encode(JSON.stringify(piece).slice(1, -1)); bytes += chunk.length;
                if (bytes > SCALAR_BYTES) throw new RangeError('Normalized string exceeds scalar budget');
                if (chunk.length) yield chunk;
            }
            yield encoder.encode('"');
        })();
    }
}

// Decode a validated JSON string into small UTF-16 windows. Equality compares
// decoded text, so alternate escapes and lone surrogates retain JSON semantics.
export async function* recordStringWindows(value, width = 4096) {
    if (!Number.isInteger(width) || width < 1 || width > 4096) throw new RangeError('Invalid string window');
    if (await value.type() !== 'string') throw new TypeError('Expected string record');
    if (value.loaded) {
        for (let n = 0; n < value.literal.length; n += width) yield value.literal.slice(n, n + width);
        return;
    }
    if (value.parts) {
        let output = '';
        for await (const piece of value.parts()) {
            output += piece;
            while (output.length >= width) { yield output.slice(0, width); output = output.slice(width); }
        }
        if (output) yield output;
        return;
    }
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    let started = false, ended = false, escaped = false, unicode = '', remaining = 0, output = '';
    function consume(text) {
        let added = '';
        for (const char of text) {
            if (!started) { if (char !== '"') throw new Error('Invalid string token'); started = true; continue; }
            if (ended) throw new Error('Trailing string token');
            if (remaining) {
                if (!/[0-9a-f]/i.test(char)) throw new Error('Invalid unicode escape');
                unicode += char; remaining--;
                if (!remaining) added += String.fromCharCode(parseInt(unicode, 16));
            } else if (escaped) {
                escaped = false;
                if (char === 'u') { remaining = 4; unicode = ''; }
                else if (Object.hasOwn(escapes, char)) added += escapes[char];
                else throw new Error('Invalid string escape');
            } else if (char === '\\') escaped = true;
            else if (char === '"') ended = true;
            else { if (char.charCodeAt(0) < 32) throw new Error('Invalid string character'); added += char; }
        }
        return added;
    }
    for await (const chunk of value.bytes()) {
        output += consume(decoder.decode(chunk, { stream: true }));
        while (output.length >= width) { yield output.slice(0, width); output = output.slice(width); }
    }
    output += consume(decoder.decode());
    if (!ended || escaped || remaining) throw new Error('Truncated string token');
    if (output) yield output;
}

export async function recordStringsEqual(left, right, { signal, checkpoint } = {}) {
    const a = recordStringWindows(left)[Symbol.asyncIterator](), b = recordStringWindows(right)[Symbol.asyncIterator]();
    try {
        for (;;) {
            if (signal?.aborted) throw new DOMException('String comparison cancelled', 'AbortError');
            if (checkpoint) await checkpoint();
            const av = await a.next(), bv = await b.next();
            if (signal?.aborted) throw new DOMException('String comparison cancelled', 'AbortError');
            if (av.done || bv.done) return av.done === bv.done;
            if (av.value !== bv.value) return false;
        }
    } finally { await a.return(); await b.return(); }
}
export async function recordString(value) {
    if (!value) return RecordValue.value('undefined');
    if (await value.type() === 'string') return value;
    if (value.kind === 'object') {
        if (await value.has('toString')) throw Object.assign(new TypeError('Cannot convert object to primitive value'), { code: 'RECORD_INVALID_CONVERSATION' });
        return RecordValue.value('[object Object]');
    }
    if (value.kind === 'array') {
        const snapshot = value.clone();
        return RecordValue.stringParts(async function* () {
            let first = true;
            for (const item of await snapshot.items()) {
                if (!first) yield ','; first = false;
                if (await item.type() === 'null' || await item.type() === 'undefined') continue;
                yield* recordStringWindows(await recordString(item));
            }
        });
    }
    return RecordValue.value(String(await value.native()));
}
export async function firstTruthy(...values) {
    for (const value of values) if (value && await value.truthy()) return value;
    return RecordValue.value('');
}

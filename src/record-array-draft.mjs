// A mutable edit list over immutable array ranges. Only touched items become
// nodes in memory; insertion/deletion splits ranges instead of loading the tail.
export class RecordArrayDraft {
    constructor(parts = []) { this.parts = parts; this.length = parts.reduce((total, part) => total + this.size(part), 0); }
    size(part) { return part.items ? part.items.length : part.count; }
    check(index, count = 1) {
        if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(count) || count < 0 || index > this.length || count > this.length - index) throw new RangeError('Array range does not exist');
    }
    slice(start, end) {
        const result = []; let cursor = 0;
        for (const part of this.parts) {
            const size = this.size(part), left = Math.max(start - cursor, 0), right = Math.min(end - cursor, size);
            if (left < right) result.push(part.items ? { items: part.items.slice(left, right) }
                : { source: part.source, offset: part.offset + left, count: right - left });
            cursor += size; if (cursor >= end) break;
        }
        return result;
    }
    splice(index, count, items) {
        this.check(index, count);
        const length = this.length - count + items.length;
        if (!Number.isSafeInteger(length)) throw new RangeError('Array is too large');
        const parts = this.slice(0, index).concat(items.length ? [{ items: items.slice() }] : [], this.slice(index + count, this.length));
        this.parts = [];
        for (const part of parts) {
            const previous = this.parts.at(-1);
            if (previous && !previous.items && !part.items && previous.source === part.source && previous.offset + previous.count === part.offset) previous.count += part.count;
            else this.parts.push(part);
        }
        this.length = length;
    }
    async get(index, load) {
        this.check(index); let cursor = 0;
        for (const part of this.parts) {
            const size = this.size(part);
            if (index < cursor + size) {
                if (part.items) return part.items[index - cursor];
                const node = await load(part.source, part.offset + index - cursor);
                this.splice(index, 1, [node]); return node;
            }
            cursor += size;
        }
    }
    clone(cloneItem) { return new RecordArrayDraft(this.parts.map(part => part.items ? { items: part.items.map(cloneItem) } : { ...part })); }
    async *values(load) {
        for (const part of this.parts) {
            if (part.items) yield* part.items;
            else for (let i = 0; i < part.count; i++) yield await load(part.source, part.offset + i);
        }
    }
}

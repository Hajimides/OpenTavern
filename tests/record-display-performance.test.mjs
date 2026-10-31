import assert from 'node:assert/strict';
import { createRecordConversationView } from '../src/record-conversation-view.mjs';
import { createRecordDisplayReadCache } from '../src/record-display-read-cache.mjs';

function fixture(count, role = i => i % 2 ? 'assistant' : 'user') {
    const identities = new WeakMap(), calls = { fields: 0, roles: 0, field: 0 };
    const handle = value => {
        if (value === undefined) return;
        if (value && typeof value === 'object') {
            if (!identities.has(value)) identities.set(value, { kind: Array.isArray(value) ? 'array' : 'object', value });
            return identities.get(value);
        }
        return { kind: 'scalar', value };
    };
    const messages = Array.from({ length: count }, (_, index) => ({ id: 'm' + index, role: role(index), content: 'message' }));
    const root = handle({ conversations: { chat: { id: 'chat', messages } }, settings: { flags: { enabled: true }, large: 'x'.repeat(1000) } });
    const size = value => Buffer.byteLength(JSON.stringify(value));
    const snapshot = { root,
        async field(parent, name) { calls.field++; return handle(parent.value[name]); },
        async arrayLength(parent) { return parent.value.length; },
        async arrayPage(parent, { offset, limit }) { return { offset, total: parent.value.length, items: parent.value.slice(offset, offset + limit).map(handle) }; },
        async readFields(parent, names, { maxBytes = 128 * 1024 } = {}) {
            calls.fields++; if (names.length === 1 && names[0] === 'role') calls.roles++;
            const present = names.filter(name => name in parent.value), data = Object.fromEntries(present.map(name => [name, parent.value[name]]));
            const bytesRead = present.reduce((sum, name) => sum + size(data[name]), 0);
            if (bytesRead > maxBytes) throw Object.assign(new Error('budget'), { code: 'RECORD_READ_BUDGET' });
            return { data: structuredClone(data), present: Object.freeze(present), bytesRead };
        },
        async scalarBytes(parent) { return size(parent.value); }, async read(parent) { return parent.value; }
    };
    const view = () => createRecordConversationView({ snapshot, revision: { revision: 0 }, release: async () => {} });
    return { snapshot, calls, messages, view };
}

for (const [total, window, before, bound] of [[1000, 50, 1000, 99], [1000, 150, 1000, 299], [1000, 50, 50, 1049]]) {
    const f = fixture(total), view = f.view();
    const rows = (await view.messagePage({ conversationKey: 'chat', limit: window, before })).items;
    for (const row of rows) assert.equal((await view.readRegexDepth(row)).depth, total - row.index - 1);
    assert.equal(f.calls.roles, bound, 'Each suffix role is read once, plus the selected roles');
    const sample = await view.readRegexDepth(rows[0]);
    await assert.rejects(view.readRegexDepth(rows[0], { maxBytes: sample.bytesRead - 1 }), { code: 'RECORD_READ_BUDGET' });
    await assert.rejects(view.readRegexDepth(rows[0], { maxScan: total - rows[0].index - 1 }), { code: 'RECORD_READ_BUDGET' });
    assert.deepEqual(await view.readRegexDepth(rows[0], { maxBytes: sample.bytesRead }), sample);
    await assert.rejects(view.readRegexDepth(rows[0], { signal: AbortSignal.abort() }), { name: 'AbortError' });
    const other = f.view(); await assert.rejects(other.readRegexDepth(rows[0]), { code: 'RECORD_FOREIGN_HANDLE' }); await other.release();
    await view.release(); await assert.rejects(view.readRegexDepth(rows[0]), { code: 'RECORD_CLOSED' });
}
{
    const f = fixture(300, i => i % 5 === 0 ? 'system' : i % 2 ? 'ASSISTANT' : 'user');
    f.messages[11].responseVersions = [{ id: 'old', message: { role: 'system', content: 'old' } }];
    const view = f.view(), rows = (await view.messagePage({ conversationKey: 'chat', limit: 200 })).items;
    for (const row of rows) {
        const expected = f.messages.slice(row.index + 1).filter(message => ['assistant', 'user'].includes(message.role.toLowerCase())).length;
        assert.equal((await view.readRegexDepth(row)).depth, expected, 'System messages and mixed-case roles retain depth semantics');
    }
    const row = await view.messageAt({ conversationKey: 'chat', index: 11 });
    await view.readRegexDepth(row);
    const old = (await view.versionPage(row)).items[0];
    await assert.rejects(view.readRegexDepth(old), { code: 'RECORD_NORMALIZATION_REQUIRED' }, 'Historical role is checked even with a cached suffix');
    await view.release();
}
{
    const f = fixture(1000), abort = new AbortController(), read = f.snapshot.readFields;
    f.snapshot.readFields = async (...args) => { const result = await read(...args); if (f.calls.roles === 10) abort.abort(); return result; };
    const view = f.view(), row = await view.messageAt({ conversationKey: 'chat', index: 0 });
    await assert.rejects(view.readRegexDepth(row, { signal: abort.signal }), { name: 'AbortError' });
    assert.equal((await view.readRegexDepth(row)).depth, 999, 'A cancelled scan cannot publish an incomplete suffix');
    await view.release();
}
{
    const f = fixture(1), cache = createRecordDisplayReadCache(f.snapshot, { maxEntries: 4, maxBytes: 4096, maxValueBytes: 512 });
    const reader = cache.reader, settings = await reader.field(reader.root, 'settings');
    assert.equal(await reader.field(reader.root, 'settings'), settings);
    const first = await reader.readFields(settings, ['flags']); first.data.flags.enabled = false;
    const reads = f.calls.fields;
    const second = await reader.readFields(settings, ['flags']);
    assert.equal(second.data.flags.enabled, true); assert.equal(f.calls.fields, reads);
    second.data.flags.enabled = false;
    assert.equal((await reader.readFields(settings, ['flags'])).data.flags.enabled, true);
    await assert.rejects(reader.readFields(settings, ['flags'], { maxBytes: 1 }), { code: 'RECORD_READ_BUDGET' });
    await reader.readFields(settings, ['large']); await reader.readFields(settings, ['large']);
    assert.equal(f.calls.fields, reads + 2, 'Large values are not retained');
    cache.clear(); await reader.readFields(settings, ['flags']); assert.equal(f.calls.fields, reads + 3);
    const tiny = createRecordDisplayReadCache(f.snapshot, { maxEntries: 1 });
    await tiny.reader.readFields(settings, ['flags']); await tiny.reader.readFields(settings, []);
    const before = f.calls.fields; await tiny.reader.readFields(settings, ['flags']);
    assert.equal(f.calls.fields, before + 1, 'Entry budget evicts earlier projections');
    const unusualDepth = f.calls.fields;
    await reader.readFields(settings, ['flags'], { maxDepth: Infinity });
    await reader.readFields(settings, ['flags'], { maxDepth: null });
    assert.equal(f.calls.fields, unusualDepth + 2, 'Noninteger depth options cannot alias a cached budget key');
}
console.log('Display performance: linear suffix scans, logical budgets, cancellation, version roles, bounded immutable projection reuse passed');

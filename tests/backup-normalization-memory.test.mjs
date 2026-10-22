import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '(');
    assert.ok(start >= 0);
    const next = html.indexOf('\nfunction ', start + 1);
    return html.slice(start, next);
}

// Exercise the actual snapshot builder used by response normalization. A large
// immutable content field must not be passed to either whole-value copying API.
let copies = 0;
const api = new Function('structuredClone', `
    ${extract('cloneJsonData')}
    ${extract('createResponseMessageSnapshot')}
    return { cloneJsonData, createResponseMessageSnapshot };
`)(value => {
    copies++;
    assert.notEqual(typeof value, 'string', 'text must not be cloned');
    return structuredClone(value);
});
const text = '中文😀"\\'.repeat(500000);
const message = { role: 'assistant', content: text, metadata: { values: [1, 2] },
    responseVersions: [{ message: { content: 'old' } }], activeResponseVersion: 0,
    _runtime: {}, absent: undefined };
const snapshot = api.createResponseMessageSnapshot(message);
assert.deepEqual(snapshot, { role: 'assistant', content: text, metadata: { values: [1, 2] } });
assert.equal(copies, 0, 'JSON metadata containers are copied without whole-value native cloning');
message.content = 'replacement';
message.metadata.values.push(3);
assert.equal(snapshot.content, text);
assert.deepEqual(snapshot.metadata.values, [1, 2]);
snapshot.metadata.values[0] = 99;
assert.equal(message.metadata.values[0], 1);

// Keep fallback semantics for non-string values, and preserve lone surrogates.
const fallback = new Function('structuredClone', 'JSON', `${extract('cloneJsonData')} return cloneJsonData;`)(undefined, {
    stringify(value) { assert.notEqual(typeof value, 'string'); return JSON.stringify(value); },
    parse: JSON.parse
});
for (const value of ['', '\ud800', '\udc00', text]) assert.equal(fallback(value), value);
assert.deepEqual(fallback({ nested: [1, null] }), { nested: [1, null] });
console.log('backup normalization: immutable text reuse and mutable metadata isolation passed');

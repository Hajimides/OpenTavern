import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('function cloneJsonData(');
const source = html.slice(start, html.indexOf('\nfunction ', start + 1));
for (const modern of [true, false]) {
    let fallbacks = 0;
    const runtime = vm.createContext({ structuredClone: modern ? value => { fallbacks++; return structuredClone(value); } : undefined });
    vm.runInContext(source, runtime);
    const large = 'nested text 😀'.repeat(100000);
    const original = { content: [{ type: 'text', text: large }], attachments: [{ dataUrl: large }], history: [] };
    original.history.push({ message: original.content });
    const cloned = runtime.cloneJsonData(original);
    assert.equal(cloned.content[0].text, large);
    assert.notEqual(cloned.content, original.content);
    assert.notEqual(cloned.attachments[0], original.attachments[0]);
    cloned.content[0].type = 'changed';
    assert.equal(original.content[0].type, 'text');
    if (modern) { assert.equal(cloned.history[0].message, cloned.content); assert.equal(fallbacks, 0); }
    const plain = { content: [{ text: large }], truth: true, number: 2, empty: null };
    runtime.cloneJsonData(plain);
    assert.equal(fallbacks, 0, 'JSON container copying does not invoke native whole-value cloning');
    const unsafe = JSON.parse('{"__proto__":{"polluted":true},"constructor":"data"}');
    const copied = runtime.cloneJsonData(unsafe);
    assert.equal(Object.hasOwn(copied, '__proto__'), true);
    assert.equal(copied.polluted, undefined);
    assert.equal(JSON.stringify(copied), JSON.stringify(unsafe));
    const special = { time: new Date(0), optional: undefined };
    assert.equal(JSON.stringify(runtime.cloneJsonData(special)), JSON.stringify(special));
    let reads = 0;
    const accessor = { get text() { reads++; return 'value'; } };
    assert.equal(runtime.cloneJsonData(accessor).text, 'value');
    assert.equal(reads, 1, 'fallback does not invoke accessors twice');
    const cycle = {}; cycle.self = cycle;
    if (modern) { const c = runtime.cloneJsonData(cycle); assert.equal(c.self, c); }
    else assert.throws(() => runtime.cloneJsonData(cycle), /circular/i);
}
console.log('JSON container clone: nested text, isolation, shared references, special values and safe keys passed');

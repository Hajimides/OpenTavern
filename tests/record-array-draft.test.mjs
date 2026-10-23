import assert from 'node:assert/strict';
import { RecordArrayDraft } from '../src/record-array-draft.mjs';
// Compare arbitrary sequential edits against native arrays, including copied
// snapshots whose later mutations must stay independent of the live draft.
let seed = 1701;
const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
const source = Array.from({ length: 100 }, (_, n) => ({ value: n }));
const draft = new RecordArrayDraft([{ source, offset: 0, count: source.length }]);
const expected = structuredClone(source), snapshots = [];
let loads = 0;
const load = async (source, index) => { loads++; return { ...source[index] }; };
for (let i = 0; i < 500; i++) {
    if (i % 31 === 0) snapshots.push([draft.clone(item => ({ ...item })), structuredClone(expected)]);
    if (expected.length && random(3) === 0) {
        const index = random(expected.length);
        (await draft.get(index, load)).value += 1000; expected[index].value += 1000;
    } else {
        const index = random(expected.length + 1), count = random(expected.length - index + 1);
        const values = Array.from({ length: random(5) }, () => ({ value: random(10000) }));
        draft.splice(index, count, values.map(item => ({ ...item }))); expected.splice(index, count, ...values);
    }
    assert.equal(draft.length, expected.length);
    const actual = []; for await (const item of draft.values(load)) actual.push(item);
    assert.deepEqual(actual, expected);
}
for (const [snapshot, expected] of snapshots) {
    const actual = []; for await (const item of snapshot.values(load)) actual.push(item);
    assert.deepEqual(actual, expected);
}
const huge = new RecordArrayDraft([{ source, offset: 0, count: 100000000 }]);
const before = loads;
huge.splice(100000000, 0, [{ value: 'tail' }]); huge.splice(1, 99999998, []);
assert.equal(huge.length, 3); assert.equal(huge.parts.length, 3); assert.equal(loads, before);
assert.throws(() => huge.splice(4, 0, []), RangeError);
assert.throws(() => huge.splice(0, 4, []), RangeError);
await assert.rejects(() => huge.get(3, load), RangeError);
console.log('Range drafts: 500 native-array differential edits, copy isolation, huge unloaded splice and strict bounds passed');

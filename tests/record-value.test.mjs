import assert from 'node:assert/strict';
import { RecordValue, recordStringWindows, recordStringsEqual, recordString, firstTruthy } from '../src/record-value.mjs';
const encoder = new TextEncoder();
function stored(text, width = 17) {
    const bytes = encoder.encode(text); let reads = 0;
    const reader = { generationId: 'fake', recordInfo: async () => ({ bytes: bytes.length }),
        async *readRecord() { reads++; for (let n = 0; n < bytes.length; n += width) yield bytes.subarray(n, n + width); } };
    const value = RecordValue.from(reader, { node: 'json:0000000000000001', kind: 'scalar' });
    return { value, reads: () => reads };
}
async function text(value, width) { let result = ''; for await (const part of recordStringWindows(value, width)) result += part; return result; }
const cases = ['', '正常😀é', '\ud800\udc00', '\ud800x\udc00', '"\\\n\t\r\b\f\u0000',
    'x'.repeat(4095) + '😀' + 'z'.repeat(4095), '前'.repeat(8193)];
for (const value of cases) for (const size of [1, 2, 3, 7, 4096]) {
    const raw = stored(JSON.stringify(value), size).value;
    assert.equal(await text(raw, size), value);
    assert.ok(await recordStringsEqual(raw, RecordValue.value(value)));
    assert.equal(raw.loaded, false, 'comparison decoded the whole string');
    assert.ok(!await recordStringsEqual(raw, RecordValue.value(value + 'x')));
    assert.equal(await raw.truthy(), !!value);
}
assert.ok(await recordStringsEqual(stored('"\\u4f60\\u597d\\ud83d\\ude00\\/"', 1).value, stored('"你好😀/"', 2).value));
for (const value of [0, false, null, 1, true, -0, 1.25]) {
    const raw = stored(JSON.stringify(value), 1).value;
    assert.equal(await raw.truthy(), !!value);
    assert.equal(await (await recordString(raw)).native(), String(value));
}
const large = stored(JSON.stringify('你'.repeat(300000)), 240 * 1024).value;
const array = RecordValue.value([large, null, { ignored: large }, [true, 0, '', ['end']]]);
const converted = await recordString(array);
assert.equal(await text(converted), '你'.repeat(300000) + ',,[object Object],true,0,,end');
assert.equal(large.loaded, false, 'array String conversion materialized a large member');
const bytes = []; for await (const chunk of converted.bytes()) bytes.push(chunk);
assert.equal(JSON.parse(Buffer.concat(bytes).toString('utf8')), '你'.repeat(300000) + ',,[object Object],true,0,,end');
const cloned = array.clone(); await array.set(0, 'changed');
assert.equal(await text(await recordString(cloned)), '你'.repeat(300000) + ',,[object Object],true,0,,end');
const field = RecordValue.value({ nested: { n: 1 }, array: ['a'] }), copy = field.clone();
await (await field.get('nested')).set('n', 2);
assert.equal((await copy.native()).nested.n, 1);
await (await field.get('array')).set('id', 'ignored-non-index');
assert.equal(JSON.stringify((await field.native()).array), '["a"]');
const untouched = stored('"text"').value; assert.equal(await untouched.get('role'), undefined);
assert.equal(untouched.children, null, 'property lookup modified a scalar view');
assert.equal(await (await firstTruthy(RecordValue.value(0), RecordValue.value(''), RecordValue.value('yes'))).native(), 'yes');
for (const width of [0, -1, 4097, NaN]) await assert.rejects(text(RecordValue.value('x'), width), RangeError);
for (const raw of ['"unterminated', '"\\x"', '"\\u12x4"']) await assert.rejects(text(stored(raw, 1).value));
console.log('Record normalization views: bounded decoded equality, escapes, scalar truthiness, lazy array coercion and independent metadata snapshots passed');

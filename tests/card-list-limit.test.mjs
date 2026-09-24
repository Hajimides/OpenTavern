/**
 * Character card list limit stays inside 1..100. The Pages function file
 * still only matches /api/cards, so /api/card remains the deployed 404.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'functions', 'api', 'card.js'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    let open = source.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') depth += 1;
        else if (source[i] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error('Unbalanced function ' + name);
}

const context = { String, Number };
vm.createContext(context);
vm.runInContext(extractFunction('normalizeCardListLimit'), context);

assert.equal(context.normalizeCardListLimit(undefined), 30);
assert.equal(context.normalizeCardListLimit(null), 30);
assert.equal(context.normalizeCardListLimit(''), 30);
assert.equal(context.normalizeCardListLimit('foo'), 30);
assert.equal(context.normalizeCardListLimit('0'), 30);
assert.equal(context.normalizeCardListLimit('-1'), 30);
assert.equal(context.normalizeCardListLimit('101'), 30);
assert.equal(context.normalizeCardListLimit('1.5'), 30);
assert.equal(context.normalizeCardListLimit('1'), 1);
assert.equal(context.normalizeCardListLimit('100'), 100);
assert.equal(context.normalizeCardListLimit('30'), 30);

assert.match(source, /normalizeCardListLimit\(url\.searchParams\.get\('limit'\)\)/);
assert.match(source, /LIMIT \?/);
assert.match(source, /pathname === '\/api\/cards'/);
assert.match(source, /url\.pathname\.match\(\/\^\\\/api\\\/cards\\\/\(\\d\+\)\$\/\)/);
assert.doesNotMatch(source, /pathname === '\/api\/card'(?!s)/);

console.log('card-list-limit: all assertions passed');

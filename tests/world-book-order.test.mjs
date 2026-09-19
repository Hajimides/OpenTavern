import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const brace = source.indexOf('{', start);
    let depth = 0;
    for (let i = brace; i < source.length; i++) {
        if (source[i] === '{') depth++;
        if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    throw new Error('Unclosed function ' + name);
}

const context = {
    state: { worldBooks: {}, worldBookOrder: [], conversations: {}, characters: {} },
    console,
    Date,
    Math,
    JSON
};
vm.createContext(context);
[
    'ensureWorldBookOrder',
    'moveWorldBookInOrder',
    'getOrderedWorldBooks',
    'createNewWorldBook',
    'forgetWorldBook'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});
vm.runInContext('function forEachKnownCharacter(fn) { Object.values(state.characters || {}).forEach(fn); }', context);
vm.runInContext('function dismissCharacterWorldBook() {}', context);

function ids(list) {
    return Array.from(list || []).join(',');
}
function names(books) {
    return Array.from(books || []).map(function(book) { return book.name; }).join(',');
}

const first = context.createNewWorldBook('Alpha');
const second = context.createNewWorldBook('Beta');
assert.equal(ids(context.state.worldBookOrder), second.id + ',' + first.id, 'new books go to the front');
assert.equal(names(context.getOrderedWorldBooks()), 'Beta,Alpha');

context.state.worldBookOrder = null;
assert.equal(ids(context.ensureWorldBookOrder()), first.id + ',' + second.id, 'missing order hydrates from object key insertion order');

context.state.worldBooks = { a: { id: 'a', name: 'A', entries: {} }, b: { id: 'b', name: 'B', entries: {} }, c: { id: 'c', name: 'C', entries: {} } };
context.state.worldBookOrder = ['a', 'b', 'c'];
assert.equal(context.moveWorldBookInOrder('b', 1), true);
assert.equal(ids(context.state.worldBookOrder), 'a,c,b');
assert.equal(context.moveWorldBookInOrder('a', -1), false, 'first item cannot move up');
assert.equal(context.moveWorldBookInOrder('b', 1), false, 'last item cannot move down');

context.state.worldBookOrder = ['a', 'b', 'c'];
assert.equal(context.moveWorldBookInOrder('a', 1, { filteredIds: ['a', 'c'] }), true);
assert.equal(ids(context.state.worldBookOrder), 'c,b,a', 'filtered move keeps unlisted books in place');

context.state.worldBooks.gone = { id: 'gone', name: 'Gone', entries: {} };
context.state.worldBookOrder = ['gone', 'a', 'missing', 'b'];
assert.equal(context.forgetWorldBook('gone'), true);
assert.equal(Object.prototype.hasOwnProperty.call(context.state.worldBooks, 'gone'), false);
assert.equal(context.state.worldBookOrder.indexOf('gone'), -1);
assert.equal(ids(context.ensureWorldBookOrder()), 'a,b,c');

const persistStart = source.indexOf('function persistState(immediate)');
const persistEnd = source.indexOf('function ', persistStart + 'function persistState'.length);
assert.match(source.slice(persistStart, persistEnd > persistStart ? persistEnd : persistStart + 800), /worldBookOrder:\s*state\.worldBookOrder/);
assert.match(source, /function renderWorldBookList\(filter\)[\s\S]*getOrderedWorldBooks\(filter\)/);
assert.match(source, /world-book-up-btn/);
assert.match(source, /world-book-down-btn/);

console.log('world-book-order: ok / all assertions passed');

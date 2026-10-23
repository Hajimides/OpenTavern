import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { inlineRecordModules } from '../scripts/inline-record-modules.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-record-linker-'));
try {
    fs.writeFileSync(path.join(directory, 'dependency.mjs'), `
const hidden = 5;
export const value = 3;
export function read() { return hidden; }
export async function* sequence() { yield value; yield hidden; }
`);
    fs.writeFileSync(path.join(directory, 'entry.mjs'), `import { value as shared, read, sequence } from './dependency.mjs';
const value = 7, hidden = 11;
export function report() { return { values: [shared, value, hidden, read()], text: '</script>' }; }
export async function values() { const out = []; for await (const value of sequence()) out.push(value); return out; }
export class Model { name() { return 'record'; } }
`);
    const esm = await import(pathToFileURL(path.join(directory, 'entry.mjs')).href);
    const source = inlineRecordModules(directory, 'entry.mjs');
    assert.ok(!source.includes('</script>'), 'Inline script delimiter must be escaped');
    const context = vm.createContext({ window: {} }); vm.runInContext(source, context);
    const linked = context.window.OpenTavernRecords;
    assert.equal(JSON.stringify(linked.report()), JSON.stringify(esm.report()));
    assert.equal(JSON.stringify(await linked.values()), JSON.stringify(await esm.values()));
    assert.equal(new linked.Model().name(), new esm.Model().name());
    assert.ok(Object.isFrozen(linked));
    assert.ok(!Object.hasOwn(context, 'hidden') && !Object.hasOwn(context, 'modules'), 'Module bindings escaped their scopes');
    fs.writeFileSync(path.join(directory, 'cycle-a.mjs'), "import { b } from './cycle-b.mjs';\nexport const a = 1;\n");
    fs.writeFileSync(path.join(directory, 'cycle-b.mjs'), "import { a } from './cycle-a.mjs';\nexport const b = 2;\n");
    assert.throws(() => inlineRecordModules(directory, 'cycle-a.mjs'), /Circular/);
    fs.writeFileSync(path.join(directory, 'unsupported.mjs'), "export * from './dependency.mjs';\n");
    assert.throws(() => inlineRecordModules(directory, 'unsupported.mjs'), /Unsupported/);
    fs.writeFileSync(path.join(directory, 'outside.mjs'), "import { value } from '../outside.mjs';\n");
    assert.throws(() => inlineRecordModules(directory, 'outside.mjs'), /Unsupported/);
    console.log('Record application linker matches native ESM scopes, aliases, async generators and inline escaping');
} finally { fs.rmSync(directory, { recursive: true, force: true }); }

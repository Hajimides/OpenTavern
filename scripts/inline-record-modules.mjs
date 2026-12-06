import { readFileSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';

// Small static linker for this repository's named-export modules. Each module
// keeps its own lexical scope; reject unsupported syntax instead of emitting a
// subtly different program. The distributable remains one offline HTML file.
export function inlineRecordModules(sourceDirectory, entry = 'record-application.mjs', globalName = 'window.OpenTavernRecords') {
    const root = resolve(sourceDirectory), linked = new Set(), visiting = new Set(), output = [];
    function visit(name) {
        if (linked.has(name)) return;
        if (visiting.has(name)) throw Error('Circular record module dependency: ' + name);
        visiting.add(name);
        const filename = resolve(root, name);
        if (relative(root, filename).startsWith('..')) throw Error('Record module outside source directory');
        let source = readFileSync(filename, 'utf8');
        const imports = [];
        source = source.replace(/^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"];?\r?\n/gm, (_, names, specifier) => {
            if (!specifier.startsWith('./')) throw Error('Unsupported record import: ' + specifier);
            const dependency = relative(root, resolve(dirname(filename), specifier));
            visit(dependency);
            const bindings = names.split(',').map(name => {
                const match = name.trim().match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
                if (!match) throw Error('Unsupported record import binding: ' + name);
                return match[1] + (match[2] ? ': ' + match[2] : '');
            });
            imports.push('const { ' + bindings.join(', ') + ' } = modules[' + JSON.stringify(dependency) + '];'); return '';
        });
        const exports = [];
        source = source.replace(/^export\s+((?:async\s+)?function\*?|class|const|let)\s+([A-Za-z_$][\w$]*)/gm, (_, declaration, name) => {
            exports.push(name); return declaration + ' ' + name;
        });
        if (/^(?:import|export)\s/m.test(source)) throw Error('Unsupported record module declaration: ' + name);
        output.push('modules[' + JSON.stringify(name) + '] = (function() {\n' + imports.join('\n') + '\n' + source.trim() +
            '\nreturn Object.freeze({ ' + exports.join(', ') + ' });\n})();');
        visiting.delete(name); linked.add(name);
    }
    visit(entry);
    return ["(function() {\n'use strict';\nconst modules = Object.create(null);", ...output,
        globalName + ' = modules[' + JSON.stringify(entry) + '];\n})();'].join('\n').replace(/<\/script/gi, '<\\/script');
}

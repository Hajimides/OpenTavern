/**
 * The web page loads Tailwind, DOMPurify, marked, json5 and js-yaml from its own origin.
 * cdn.tailwindcss.com and jsdelivr are often unreachable in mainland China, which left the
 * page unstyled, so no host-page script may come from another origin. The Android sync
 * script must still find and rewrite every tag. If DOMPurify still fails to load, assistant
 * HTML is shown as escaped text, never as live HTML.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const syncSource = fs.readFileSync(path.join(root, 'mobile', 'scripts', 'sync-www.mjs'), 'utf8');

const head = source.slice(0, source.indexOf('</head>'));
const scriptSrcs = [...head.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m => m[1]);
const expected = ['tailwindcss.js', 'purify.min.js', 'marked.min.js', 'json5.min.js', 'js-yaml.min.js'];

assert.deepEqual(scriptSrcs, expected.map(file => './mobile/vendor/' + file),
    'the head loads exactly the five vendor scripts, same-origin and in order');
for (const src of scriptSrcs) {
    assert.ok(!/^(?:https?:)?\/\//i.test(src), 'no cross-origin head script: ' + src);
    const file = path.join(root, src);
    assert.ok(fs.existsSync(file), 'vendor file exists: ' + src);
    assert.ok(fs.statSync(file).size > 1000, 'vendor file is not empty: ' + src);
}
assert.ok(!/<link\b[^>]*\bhref=["'](?:https?:)?\/\//i.test(head), 'no cross-origin stylesheet in the head');

// sync-www.mjs rewrites ./mobile/vendor/X to ./vendor/X for the APK.
for (const file of expected) {
    const escaped = file.replace(/[.]/g, '\\.');
    assert.ok(syncSource.includes(`\\.\\/mobile\\/vendor\\/${escaped}`),
        'sync-www.mjs has a rewrite pattern for ' + file);
    assert.ok(syncSource.includes(`localTag: '<script src="./vendor/${file}"></script>'`),
        'sync-www.mjs rewrites ' + file + ' to ./vendor/');
}

// The APK copy of Tailwind must match the version the page was built against.
assert.match(fs.readFileSync(path.join(root, 'mobile', 'vendor', 'tailwindcss.js'), 'utf8'), /"3\.4\.17"/,
    'vendored Tailwind Play script is 3.4.17');
assert.match(fs.readFileSync(path.join(root, 'mobile', 'vendor', 'purify.min.js'), 'utf8'), /DOMPurify 3\.2\.6/,
    'vendored DOMPurify is 3.2.6');

// Without DOMPurify every assistant render path falls back to escaped text.
function extractFunction(name) {
    // The last declaration wins inside the app script (escapeHtml is declared twice).
    const start = source.lastIndexOf('\nfunction ' + name + '(') + 1;
    assert.ok(start > 0, 'Missing function ' + name);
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

const payload = '<img src=x onerror="window.__otXss=1">';
const vmContext = vm.createContext({
    window: { marked: { parse: raw => raw, use() {} } },
    optionsHtml: '',
    renderOptionsXml: () => vmContext.optionsHtml,
    highlightDialogue: text => text,
    highlightDialogueInRenderedHtml: html => html,
    normalizeRenderedMessageLayout: html => html,
    extractFrontendSource: raw => raw,
    htmlWidgetNeedsScript: () => true,
    renderFrontendFramePlaceholder: () => '<iframe srcdoc="' + payload + '"></iframe>'
});
['escapeHtml', 'sanitizeRenderedMessageHtml', 'renderAssistantMarkdownHtml', 'renderAssistantHtmlWidget']
    .forEach(name => vm.runInContext(extractFunction(name), vmContext));

const markdown = vmContext.renderAssistantMarkdownHtml('Hi ' + payload);
vmContext.optionsHtml = '<div>' + payload + '</div>';
const options = vmContext.renderAssistantMarkdownHtml('<options></options>');
const widget = vmContext.renderAssistantHtmlWidget('<script>1</script>', {});
for (const [name, html] of Object.entries({ markdown, options, widget })) {
    assert.ok(!/</.test(html), name + ' is escaped without DOMPurify: ' + html);
    assert.match(html, /&lt;/, name + ' keeps the text visible');
}

console.log('self-hosted vendor scripts: ok');

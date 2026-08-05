import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testDir, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(start, next).trim();
}

const functionSource = [
    'escapeHtml',
    'highlightDialogue',
    'highlightDialogueInRenderedHtml',
    'normalizeRenderedMessageLayout',
    'sanitizeRenderedMessageHtml',
    'renderAssistantContent'
].map(extractFunction).join('\n\n');

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ path: path.join(root, 'mobile', 'vendor', 'purify.min.js') });
    await page.addScriptTag({ path: path.join(root, 'mobile', 'vendor', 'marked.min.js') });

    const results = await page.evaluate((functions) => {
        window.formatMessage = (text) => String(text || '');
        window.extractAndScopeStyles = (text) => ({ text, styles: '' });
        window.extractFrontendSource = () => null;
        window.renderOptionsXml = () => '';
        window.eval(functions + '\nwindow.__renderAssistantContent = renderAssistantContent;');

        function inspect(markdown) {
            const container = document.createElement('div');
            container.innerHTML = window.__renderAssistantContent(markdown, {});
            return {
                html: container.innerHTML,
                highlights: Array.from(container.querySelectorAll('.dialogue-highlight')).map((node) => node.textContent),
                codeHighlights: container.querySelectorAll('code .dialogue-highlight, pre .dialogue-highlight').length,
                strongText: container.querySelector('strong')?.textContent || ''
            };
        }

        function measure(markdown) {
            const legacy = document.createElement('div');
            const current = document.createElement('div');
            [legacy, current].forEach((container) => {
                container.style.cssText = 'box-sizing:border-box;width:900px;padding:13px 16px;font-size:16px;line-height:1.72;white-space:pre-wrap';
                document.body.appendChild(container);
            });
            legacy.innerHTML = highlightDialogue(markdown);
            current.innerHTML = window.__renderAssistantContent(markdown, {});
            return {
                legacyHeight: legacy.getBoundingClientRect().height,
                currentHeight: current.getBoundingClientRect().height,
                currentHtml: current.innerHTML
            };
        }

        return {
            normal: inspect('**旁白** 「你好」 and “世界”'),
            multiple: inspect('「第一句」 / 「第二句」 / “third”'),
            multiline: inspect('“第一行\n第二行” and 「**强调**对白」'),
            code: inspect('`「行内代码」`\n\n```text\n“围栏代码”\n```'),
            unmatched: inspect('「未闭合 and “also open'),
            layout: measure('第一段\n\n第二段\n\n第三段')
        };
    }, functionSource);

    assert.deepEqual(results.normal.highlights, ['「你好」', '“世界”']);
    assert.equal(results.normal.strongText, '旁白');
    assert.deepEqual(results.multiple.highlights, ['「第一句」', '「第二句」', '“third”']);
    assert.deepEqual(results.multiline.highlights, ['“第一行第二行”', '「强调对白」']);
    assert.match(results.multiline.html, /dialogue-highlight[^>]*>“第一行<br>第二行”/);
    assert.match(results.multiline.html, /dialogue-highlight[^>]*>「<strong>强调<\/strong>对白」/);
    assert.deepEqual(results.code.highlights, []);
    assert.equal(results.code.codeHighlights, 0);
    assert.deepEqual(results.unmatched.highlights, []);
    assert.match(results.normal.html, /class="dialogue-highlight"/);
    assert.equal(results.layout.currentHeight, results.layout.legacyHeight);
    assert.equal(results.layout.currentHtml, '第一段\n\n第二段\n\n第三段');
} finally {
    await browser.close();
}

console.log('dialogue-highlighting: all assertions passed');

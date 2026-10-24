import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { displayMacroFunctions } from './helpers/display-macro-functions.mjs';
const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = source.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    const end = /\n(?:async )?function /.exec(source.slice(start + 10)); assert.ok(end, name);
    return source.slice(start, start + 10 + end.index);
}
const names = ['escapeHtml', 'highlightDialogue', 'highlightDialogueInRenderedHtml', 'normalizeRenderedMessageLayout',
    'sanitizeRenderedMessageHtml', 'isAssistantHtmlFenceLanguage', 'isFrontendHtmlDocument', 'looksLikeHtmlFragment',
    'htmlWidgetNeedsScript', 'extractHtmlWidgetBody', 'sanitizeInlineWidgetHtml', 'splitAssistantMessageSegments',
    'extractFrontendSource', 'getMessageDomId', 'sanitizeCardCss', 'scopeCssText', 'extractAndScopeStyles',
    'displayResourceLimit', 'createExplicitMessageHtmlBudget', 'renderOptionsXml', 'renderAssistantMarkdownHtml',
    'renderAssistantHtmlWidget', 'renderAssistantContent'];
const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage(); await page.setContent('<!doctype html><body></body>');
    await page.addScriptTag({ path: new URL('../mobile/vendor/purify.min.js', import.meta.url).pathname });
    await page.addScriptTag({ path: new URL('../mobile/vendor/marked.min.js', import.meta.url).pathname });
    const result = await page.evaluate(functions => {
        window.eval(functions);
        const check = (value, message) => { if (!value) throw Error(message); };
        function rejects(work, code) { let error; try { work(); } catch (e) { error = e; }
            check(error?.code === code || error?.name === code, 'Expected ' + code + ', got ' + (error?.code || error?.name)); }
        // This callback verifies the frame boundary, not a migrated runtime/RPC.
        const frames = [];
        function frame(source, opts) { frames.push({ source, ...opts }); return '<div class="ot-frontend-frame-placeholder" data-ot-frontend-token="test-frame"></div><script>bad()</script>'; }
        const base = { depth: 0, isEdit: false, messageRole: 'assistant', processingPhase: 'display', sourcePlacement: 2,
            regexEnvironment: { scripts: [], characterName: 'Card', userName: 'Reader', rewriteReplacement: text => text,
                replacePlaceholders: text => text, renderEmptyMatch: () => '' },
            renderEnvironment: { messageDomId: 'm_1', renderFrame: frame } };
        function render(text, overrides = {}) { return renderAssistantContent(text, { ...base, renderEnvironment: { ...base.renderEnvironment, ...overrides } }); }
        const samples = [
            '**Bold** 「hello」 and “world”\n\nNext paragraph',
            '`「code」`\n\n```text\nnot HTML\n```',
            '- one\n- two\n\n| A | B |\n|---|---|\n| x | y |',
            '<options><option><title>A</title><description>「choose」</description></option></options>',
            '<style>body{color:red} .a,.b{position:fixed;z-index:99;background:url(https://invalid)}</style>words',
            '<!doctype html><html><head><style>p{color:red}</style></head><body><p>hi</p></body></html>',
            'Before\n\n```html\n<div class="card"><details><summary>Hi</summary>😀</details></div>\n```\n\nAfter',
            '<div class="card"><svg><circle r="3"/></svg><img src="x"></div>',
            '<style>@keyframes fade {from{opacity:0}to{opacity:1}} .a{animation:fade 1s}</style>text',
            '<style>html, ,body,:root,.a,{color:red}</style>text',
            '<div class="card">one</div>\n\n<div class="other">two</div>',
            '```html\n<script>window.x=1</script>\n```',
            'plain <img src=x onerror="bad()">'
        ];
        window.state = { settings: { userName: 'Reader' } }; window.getEnabledRegexScripts = () => [];
        window.isGroupChat = () => false;
        window.renderFrontendFramePlaceholder = (source, context, opts) => frame(source, { ...opts, messageDomId: 'm_1' });
        const expected = samples.map(text => renderAssistantContent(text, { msg: { id: 'm:1' }, actualIdx: 0 }));
        for (const name of ['state', 'getEnabledRegexScripts', 'renderFrontendFramePlaceholder', 'getMessageDomId']) {
            Object.defineProperty(window, name, { configurable: true, get() { throw Error('Implicit HTML dependency: ' + name); } });
        }
        samples.forEach((text, index) => check(render(text) === expected[index], 'HTML differential ' + index + ' changed'));
        const hostile = { ...base };
        for (const name of ['msg', 'conv', 'character']) Object.defineProperty(hostile, name, { enumerable: true, get() { throw Error('Read legacy ' + name); } });
        check(renderAssistantContent('<style>p{color:red}</style>hello', hostile).includes('[data-message-id="m_1"]'), 'Explicit CSS scope missing');
        const scripted = '```html\n<script>bad()</script>\n```';
        check(!render(scripted).includes('<script>'), 'Frame sanitizer bypassed');
        check(frames.at(-1).messageDomId === 'm_1', 'Frame identity missing');
        const rewrite = { ...base, regexEnvironment: { ...base.regexEnvironment,
            scripts: [{ findRegex: 'HELLO', replaceString: scripted, placement: [2] }] } };
        renderAssistantContent('HELLO', rewrite); check(frames.at(-1).autorun === true, 'Regex rewrite hint lost');
        rejects(() => render('123456', { maxInputCodeUnits: 5 }), 'RECORD_READ_BUDGET');
        rejects(() => render('**bold** '.repeat(20), { maxHtmlCodeUnits: 200 }), 'RECORD_READ_BUDGET');
        rejects(() => render('<style>' + Array.from({ length: 20 }, (_, i) => '.s' + i).join(',') + '{color:red}</style>x', { maxHtmlCodeUnits: 300 }), 'RECORD_READ_BUDGET');
        rejects(() => render('<style>.a,.b,.c{color:red}</style>x', { maxStyleSteps: 2 }), 'RECORD_READ_BUDGET');
        rejects(() => render('<style>p{color:red}</style>x\n\n<div class="a">a</div>\nmore', { maxSegments: 2 }), 'RECORD_READ_BUDGET');
        rejects(() => render('A\n```html\n<div>a</div>\n```\nB\n```html\n<div>b</div>\n```', { maxSegments: 3 }), 'RECORD_READ_BUDGET');
        rejects(() => render(scripted, { renderFrame: () => Promise.resolve('later') }), 'TypeError');
        rejects(() => render(scripted, { renderFrame: () => 'x'.repeat(201), maxHtmlCodeUnits: 200 }), 'RECORD_READ_BUDGET');
        rejects(() => render(scripted, { renderFrame: () => { throw Error('Runtime unavailable'); } }), 'Error');
        rejects(() => render('x', { messageDomId: '\" onclick=x' }), 'TypeError');
        rejects(() => render('x', { renderFrame: null }), 'TypeError');
        rejects(() => renderAssistantContent('x', { regexEnvironment: base.regexEnvironment }), 'TypeError');
        rejects(() => renderAssistantContent('x', { renderEnvironment: base.renderEnvironment }), 'TypeError');
        const fixed = Object.freeze({ ...base, renderEnvironment: Object.freeze({ ...base.renderEnvironment, maxStyleSteps: 3 }) });
        const css = '<style>.a{color:red}</style>text';
        check(renderAssistantContent(css, fixed) === renderAssistantContent(css, fixed), 'Repeated render shared style budget');
        const mixed = '<div class="a">hello</div> middle <div class="b">world</div>';
        const single = render('<div class="a">hello</div>');
        rejects(() => render(mixed, { maxHtmlCodeUnits: single.length + 5 }), 'RECORD_READ_BUDGET');
        const savedPurify = window.DOMPurify, savedMarked = window.marked;
        window.DOMPurify = null; check(render('<unsafe>').includes('&lt;unsafe&gt;'), 'Fallback did not escape text');
        rejects(() => render('<'.repeat(60), { maxHtmlCodeUnits: 100 }), 'RECORD_READ_BUDGET'); window.DOMPurify = savedPurify;
        window.marked = null; check(render('「fallback」').includes('dialogue-highlight'), 'Markdown fallback changed'); window.marked = savedMarked;
        return { comparisons: samples.length, frameCalls: frames.length, explicitDependencies: true };
    }, displayMacroFunctions({ regex: true }) + '\n' + names.map(extract).join('\n'));
    console.log('Record message HTML: actual Markdown/DOMPurify parity, scoped styles, output/segment budgets and explicit frame boundary passed', JSON.stringify(result));
} finally { await browser.close(); }

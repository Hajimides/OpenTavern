import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'path';
import vm from 'node:vm';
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

assert.match(source, /function splitAssistantMessageSegments\(/);
assert.match(source, /ot-inline-html-widget/);
assert.match(source, /data-ot-frontend-autorun/);
assert.match(source, /presetHasEnabledRegexScripts/);
assert.match(source, /状态面板\|角色状态面板\|fox_selc/);

const vmContext = {
    console,
    JSON,
    String,
    Number,
    Array,
    Object,
    RegExp,
    Date,
    state: { settings: { userName: 'Tester', sillyTavernPreset: null } },
    isGroupChat: () => false,
    getCurrentSpeakerCharacter: conv => conv && conv.character,
    replaceMvuPromptMacros: text => text
};
vm.createContext(vmContext);
const placementStart = source.indexOf('var REGEX_SOURCE_PLACEMENTS =');
const placementEnd = source.indexOf('function normalizeRegexSourcePlacement', placementStart);
vm.runInContext(source.slice(placementStart, placementEnd), vmContext);
[
    'getCharacterRegexScripts',
    'characterHasRegexScripts',
    'normalizeRegexSourcePlacement',
    'getRegexScriptPlacements',
    'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase',
    'getRegexScriptFindSource',
    'getRegexScriptReplacement',
    'getRegexScriptDisplayName',
    'buildRegexScriptPattern',
    'regexScriptNumericBound',
    'regexScriptMatchesDepth',
    'expandRegexReplacement',
    'sillyTavernMacroOpenToken',
    'sillyTavernMacroCloseToken',
    'replacePlaceholders',
    'getSillyTavernPresetPromptContent',
    'resolveSillyTavernCharacterFieldOwner',
    'resolveSillyTavernCharacterPromptText',
    'getEnabledRegexScripts',
    'applyRegexScripts',
    'stripMvuControlBlocks',
    'formatMessage',
    'isAssistantHtmlFenceLanguage',
    'isFrontendHtmlDocument',
    'looksLikeHtmlFragment',
    'htmlWidgetNeedsScript',
    'extractHtmlWidgetBody',
    'splitAssistantMessageSegments',
    'extractFrontendSource'
].forEach(name => vm.runInContext(extractFunction(name), vmContext));

function loadPresetRegex(fileName) {
    const data = JSON.parse(fs.readFileSync(path.join(root, 'tests', 'fixtures', fileName), 'utf8'));
    return {
        name: fileName,
        regexScripts: data.extensions.regex_scripts,
        regexScriptsEnabled: true
    };
}

const dual = loadPresetRegex('status-panel-preset.json');
const fox = loadPresetRegex('selection-panel-preset.json');

vmContext.state.settings.sillyTavernPreset = dual;
const panelRaw = '她抬起头。\n\n<状态面板>\n<诗词意境>床前明月光</诗词意境>\n<当前播放>晴天</当前播放>\n</状态面板>';
const panelFormatted = vmContext.formatMessage(
    panelRaw,
    { processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0 }
);
assert.match(panelFormatted, /她抬起头/);
assert.match(panelFormatted, /<!DOCTYPE html>/i);
assert.match(panelFormatted, /```html|```/);
const panelSegments = vmContext.splitAssistantMessageSegments(panelFormatted);
assert.equal(panelSegments[0].type, 'text');
assert.match(panelSegments[0].value, /她抬起头/);
assert.equal(panelSegments.some(seg => seg.type === 'widget'), true);
assert.equal(vmContext.htmlWidgetNeedsScript(panelSegments.find(seg => seg.type === 'widget').value), true);

const aftertalkRaw = '正文结束。\n<aftertalk>\n今天过得很平静。\n</aftertalk>';
const aftertalkFormatted = vmContext.formatMessage(
    aftertalkRaw,
    { processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0 }
);
assert.match(aftertalkFormatted, /<details/i);
assert.equal(vmContext.htmlWidgetNeedsScript(aftertalkFormatted), false);
assert.equal(
    vmContext.splitAssistantMessageSegments(aftertalkFormatted).some(seg => seg.type === 'widget' && /<details/i.test(seg.value)),
    true
);

vmContext.state.settings.sillyTavernPreset = fox;
const selcFormatted = vmContext.formatMessage(
    '故事结束。\n<fox_selc>\nA. 上前询问\nB. 转身离开\nC. 沉默观察\nD. 拿出信物\n</fox_selc>',
    { processingPhase: 'display', sourcePlacement: 'AI_OUTPUT', depth: 0 }
);
assert.match(selcFormatted, /故事结束/);
assert.match(selcFormatted, /<!DOCTYPE html>/i);
const selcSegments = vmContext.splitAssistantMessageSegments(selcFormatted);
assert.match(selcSegments[0].value, /故事结束/);
assert.equal(selcSegments.some(seg => seg.type === 'widget'), true);

const statusBarHtml = [
    '<style>',
    '.compact-bar-final { display: flex; flex-wrap: wrap; gap: 8px; }',
    '.st-item { display: block; }',
    '.theme-orange { --c-main: #F4A261; --c-bg: #FFF6EE; }',
    '.st-btn { color: white; background-color: var(--c-main); }',
    '.st-content { background-color: var(--c-bg); color: #333; }',
    '.st-icon { width: 13px; height: 13px; fill: currentColor; }',
    '</style>',
    '',
    '<div class="compact-bar-final">',
    '    <!-- 地点 -->',
    '    <details class="st-item theme-orange">',
    '        <summary class="st-btn">',
    '            <svg class="st-icon" viewBox="0 0 24 24"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/></svg>',
    '            地点',
    '        </summary>',
    '        <div class="st-content">京都大学 吉田南1号馆 社团招新摊位</div>',
    '    </details>',
    '',
    '    <!-- 时间 -->',
    '    <details class="st-item theme-green">',
    '        <summary class="st-btn">时间</summary>',
    '        <div class="st-content">2017年4月9日</div>',
    '    </details>',
    '</div>'
].join('\n');
const mixedStatus = '她抬起头。\n\n' + statusBarHtml;
const statusSegs = vmContext.splitAssistantMessageSegments(mixedStatus);
assert.equal(statusSegs.some(seg => seg.type === 'text' && /她抬起头/.test(seg.value)), true);
assert.equal(statusSegs.some(seg => seg.type === 'widget' && /st-item/.test(seg.value)), true);
assert.equal(vmContext.htmlWidgetNeedsScript(statusBarHtml), false);
assert.equal(vmContext.looksLikeHtmlFragment(statusBarHtml), true);
assert.equal(vmContext.looksLikeHtmlFragment('<状态面板>\n内容\n</状态面板>'), false);

const openingFence = '```\n<head><script type="module"></script></head><body><style>.st-hero{color:red}</style><div class="st-hero">开局可视化</div><script>!function(){console.log(1)}()</script></body>\n```';
const openingSegs = vmContext.splitAssistantMessageSegments(openingFence);
assert.equal(openingSegs.some(seg => seg.type === 'widget'), true);
assert.equal(vmContext.htmlWidgetNeedsScript(openingSegs.find(seg => seg.type === 'widget').value), true);
assert.doesNotMatch(openingSegs.find(seg => seg.type === 'widget').value, /```/);
assert.equal(vmContext.isFrontendHtmlDocument(openingSegs.find(seg => seg.type === 'widget').value), true);

const functionSource = [
    'escapeHtml',
    'highlightDialogue',
    'highlightDialogueInRenderedHtml',
    'normalizeRenderedMessageLayout',
    'sanitizeRenderedMessageHtml',
    'isAssistantHtmlFenceLanguage',
    'isFrontendHtmlDocument',
    'looksLikeHtmlFragment',
    'htmlWidgetNeedsScript',
    'extractHtmlWidgetBody',
    'sanitizeInlineWidgetHtml',
    'splitAssistantMessageSegments',
    'extractFrontendSource',
    'getMessageDomId',
    'sanitizeCardCss',
    'scopeCssText',
    'extractAndScopeStyles',
    'renderAssistantMarkdownHtml',
    'renderAssistantHtmlWidget',
    'renderAssistantContent'
].map(extractFunction).join('\n\n');

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ path: path.join(root, 'mobile', 'vendor', 'purify.min.js') });
    await page.addScriptTag({ path: path.join(root, 'mobile', 'vendor', 'marked.min.js') });

    const results = await page.evaluate(({ functions, fixtures }) => {
        window.formatMessage = (text) => String(text || '');
        window.renderOptionsXml = () => '';
        window.renderFrontendFramePlaceholder = (source, context, options) =>
            '<div class="ot-frontend-frame-placeholder" data-ot-frontend-autorun="' + (options && options.autorun ? '1' : '0') + '">FRAME</div>';
        window.eval(functions);
        window.formatMessage = (text) => {
            if (text === fixtures.panelRaw) return fixtures.panelFormatted;
            if (text === fixtures.aftertalkRaw) return fixtures.aftertalkFormatted;
            return String(text || '');
        };

        function inspect(label, raw) {
            const rendered = window.renderAssistantContent(raw, { msg: { id: 'm1' }, actualIdx: 0 });
            const box = document.createElement('div');
            box.className = 'mes';
            box.setAttribute('data-message-id', 'm1');
            box.innerHTML = '<div class="msg-bubble" style="white-space:pre-wrap">' + rendered + '</div>';
            document.body.appendChild(box);
            const visible = box.cloneNode(true);
            Array.from(visible.querySelectorAll('style, script')).forEach((n) => n.remove());
            const visibleText = (visible.textContent || '').replace(/\s+/g, ' ');
            const btn = box.querySelector('.st-btn');
            const result = {
                label,
                detailsCount: box.querySelectorAll('details').length,
                stItemCount: box.querySelectorAll('details.st-item').length,
                summaryText: Array.from(box.querySelectorAll('summary')).map((n) => n.textContent.replace(/\s+/g, ' ').trim()),
                widgetCount: box.querySelectorAll('.ot-inline-html-widget').length,
                placeholder: box.querySelector('.ot-frontend-frame-placeholder'),
                autorun: box.querySelector('[data-ot-frontend-autorun="1"]') ? true : false,
                preCount: box.querySelectorAll('pre').length,
                fontCount: box.querySelectorAll('font').length,
                svgCount: box.querySelectorAll('svg').length,
                commentVisible: /<!--/.test(visibleText),
                rawDetailsVisible: /<details class=/.test(visibleText),
                storyKept: /她抬起头|正文|旁白|故事结束/.test(visibleText),
                textPreview: visibleText.slice(0, 180),
                htmlPreview: rendered.replace(/\s+/g, ' ').slice(0, 240),
                stBtnBg: btn ? window.getComputedStyle(btn).backgroundColor : ''
            };
            box.remove();
            return result;
        }

        return {
            details: inspect('direct details', '旁白。\n<details open><summary>状态栏</summary>\n好感度: 80\n</details>'),
            font: inspect('font details', '<details><summary><font color="orange">狐神抚的留言</font></summary>hello</details>'),
            fence: inspect('html fence mixed', '正文旁白。\n\n```html\n<!DOCTYPE html><html><head><style>.x{color:red}</style></head><body><div class="bar">状态栏</div></body></html>\n```'),
            aftertalk: inspect('aftertalk details', fixtures.aftertalkRaw),
            panel: inspect('regex html document', fixtures.panelRaw),
            escapedXml: inspect('raw xml panel', '<状态面板>\n<诗词意境>床前明月光</诗词意境>\n</状态面板>'),
            stItem: inspect('indented st-item status bar', fixtures.mixedStatus),
            opening: inspect('unlabeled head/body fence', fixtures.openingFence)
        };
    }, {
        functions: functionSource,
        fixtures: {
            panelRaw,
            panelFormatted,
            aftertalkRaw,
            aftertalkFormatted,
            mixedStatus,
            openingFence
        }
    });

    assert.equal(results.details.detailsCount, 1);
    assert.deepEqual(results.details.summaryText, ['状态栏']);
    assert.equal(results.details.preCount, 0);
    assert.match(results.details.textPreview, /好感度: 80/);

    assert.equal(results.font.fontCount, 1);
    assert.equal(results.font.detailsCount, 1);

    assert.equal(results.fence.preCount, 0, 'html fences must not stay as escaped code blocks');
    assert.ok(results.fence.widgetCount >= 1 || results.fence.placeholder, 'fenced HTML should render as a widget');
    assert.equal(results.fence.storyKept, true);

    assert.equal(results.aftertalk.detailsCount, 1);
    assert.match(results.aftertalk.textPreview, /今天过得很平静/);
    assert.equal(results.aftertalk.preCount, 0);

    assert.equal(results.panel.storyKept, true, 'regex HTML documents must keep surrounding story text');
    assert.equal(results.panel.preCount, 0);
    assert.equal(results.panel.autorun, true);
    assert.ok(results.panel.placeholder);

    assert.match(results.escapedXml.htmlPreview, /&lt;状态面板&gt;/);

    assert.equal(results.stItem.preCount, 0, 'indented status-bar HTML must not render as a code block');
    assert.equal(results.stItem.stItemCount, 2);
    assert.ok(results.stItem.widgetCount >= 1);
    assert.equal(results.stItem.commentVisible, false);
    assert.equal(results.stItem.rawDetailsVisible, false);
    assert.match(results.stItem.textPreview, /地点/);
    assert.match(results.stItem.textPreview, /京都大学/);
    assert.equal(results.stItem.storyKept, true);
    assert.ok(results.stItem.svgCount >= 1, 'status-bar svg icons should survive sanitizer');
    assert.match(results.stItem.stBtnBg, /244,\s*162,\s*97/, 'theme-orange chip should use the card accent');

    assert.equal(results.opening.preCount, 0, 'unlabeled HTML fences must not stay as escaped code blocks');
    assert.ok(results.opening.placeholder, 'scripted opening widget should use the frontend trust placeholder');
} finally {
    await browser.close();
}

console.log('preset-status-bar-render: all assertions passed');

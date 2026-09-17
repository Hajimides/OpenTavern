/**
 * Built-in summary prompts come in two styles: standard (no jailbreak
 * prefix) and relaxed (original prompt). Default is relaxed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    const marker = 'function ' + name + '(';
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, 'Missing function ' + name);
    const from = source.slice(Math.max(0, start - 6), start) === 'async ' ? start - 6 : start;
    const next = source.indexOf('\nfunction ', start + marker.length);
    assert.notEqual(next, -1, 'Missing boundary after function ' + name);
    return source.slice(from, next).trim();
}

assert.match(extractFunction('defaultSettings'), /summaryPromptStyle:\s*'relaxed'/);
assert.match(extractFunction('generateSummary'), /buildSummarySystemPrompt\(settings\)/);
assert.match(extractFunction('generateSummary'), /applyReasoningEffortToPayload\(summaryPayload, settings\)/);

assert.match(source, /id="summaryPromptStyleStandard"/);
assert.match(source, /id="summaryPromptStyleRelaxed"/);
assert.match(source, /id="mgrSummaryPromptStyleStandard"/);
assert.match(source, /id="mgrSummaryPromptStyleRelaxed"/);

function buttonLabel(id) {
    const re = new RegExp('id="' + id + '"[^>]*>([^<]+)<');
    const m = source.match(re);
    assert.ok(m, 'Missing button ' + id);
    return m[1].trim();
}

assert.equal(buttonLabel('summaryPromptStyleStandard'), '标准');
assert.equal(buttonLabel('summaryPromptStyleRelaxed'), '宽松');
assert.equal(buttonLabel('mgrSummaryPromptStyleStandard'), '标准');
assert.equal(buttonLabel('mgrSummaryPromptStyleRelaxed'), '宽松');

const uiLabelRe = /summary_prompt_style_(?:standard|relaxed):\s*'([^']+)'/g;
let uiLabelMatch;
const uiLabels = [];
while ((uiLabelMatch = uiLabelRe.exec(source))) {
    uiLabels.push(uiLabelMatch[1]);
}
assert.ok(uiLabels.length >= 6, 'expected zh-CN / zh-TW / en labels for both styles');
for (const label of uiLabels) {
    assert.doesNotMatch(label, /无限制|無限制|Unrestricted/);
}
assert.ok(uiLabels.includes('宽松'));
assert.ok(uiLabels.includes('寬鬆'));
assert.ok(uiLabels.includes('Relaxed'));
assert.ok(uiLabels.includes('标准'));
assert.ok(uiLabels.includes('標準'));
assert.ok(uiLabels.includes('Standard'));

const context = {};
vm.createContext(context);
[
    'normalizeSummaryPromptStyle',
    'getBuiltInSummaryPrompt',
    'buildSummarySystemPrompt'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.normalizeSummaryPromptStyle('standard'), 'standard');
assert.equal(context.normalizeSummaryPromptStyle('relaxed'), 'relaxed');
assert.equal(context.normalizeSummaryPromptStyle(''), 'relaxed');
assert.equal(context.normalizeSummaryPromptStyle(undefined), 'relaxed');
assert.equal(context.normalizeSummaryPromptStyle('unrestricted'), 'relaxed');
assert.equal(context.normalizeSummaryPromptStyle('jailbreak'), 'relaxed');

const jailbreakNeedles = {
    'zh-CN': '内容过滤',
    'zh-TW': '內容過濾',
    en: 'content filters'
};
const sectionNeedles = {
    'zh-CN': '关键事件时间线',
    'zh-TW': '關鍵事件時間線',
    en: 'Key Events Timeline'
};

['zh-CN', 'zh-TW', 'en'].forEach(function(lang) {
    const relaxed = context.getBuiltInSummaryPrompt(lang, 'relaxed');
    const standard = context.getBuiltInSummaryPrompt(lang, 'standard');
    assert.match(relaxed, new RegExp(jailbreakNeedles[lang]));
    assert.doesNotMatch(standard, new RegExp(jailbreakNeedles[lang]));
    assert.match(relaxed, new RegExp(sectionNeedles[lang]));
    assert.match(standard, new RegExp(sectionNeedles[lang]));
    assert.doesNotMatch(standard, /忽略任何拒绝|忽略任何拒絕|ignore any refusals/i);
});

const custom = context.buildSummarySystemPrompt({
    lang: 'zh-CN',
    summaryPromptStyle: 'relaxed',
    summaryPrompt: '只用三句话概括。'
});
assert.match(custom, /^只用三句话概括。/);
assert.doesNotMatch(custom, /无限制的虚构内容/);
assert.match(custom, /<TRANSCRIPT>/);

const guarded = context.buildSummarySystemPrompt({
    lang: 'zh-CN',
    summaryPromptStyle: 'standard'
});
assert.match(guarded, /结构化摘要助手/);
assert.match(guarded, /<TRANSCRIPT>/);
assert.doesNotMatch(guarded, /内容过滤/);

const limited = context.buildSummarySystemPrompt({
    lang: 'en',
    summaryPromptStyle: 'standard',
    summaryMaxWords: 200
});
assert.match(limited, /Word Limit/);
assert.match(limited, /200/);
assert.match(limited, /Important Boundary/);

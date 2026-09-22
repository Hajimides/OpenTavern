/**
 * One-click API presets (DeepSeek / Zhipu / Xiaomi MiMo) must fill the documented
 * endpoints and keep chat/models URL normalization correct.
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

assert.match(source, /onclick="applyMainApiPreset\('zhipu'\)"/);
assert.match(source, /onclick="applySummarizeApiPreset\('zhipu'\)"/);
assert.match(source, /id="onboardingZhipuBtn"[^>]*data-onboarding-api-preset="zhipu"/);
assert.match(source, /onclick="applyMainApiPreset\('mimo'\)"/);
assert.match(source, /onclick="applySummarizeApiPreset\('mimo'\)"/);
assert.match(source, /id="onboardingMimoBtn"[^>]*data-onboarding-api-preset="mimo"/);
assert.match(source, /endpoint:\s*'https:\/\/open\.bigmodel\.cn\/api\/paas\/v4\/chat\/completions'/);
assert.match(source, /model:\s*'glm-4\.7-flash'/);
assert.match(source, /endpoint:\s*'https:\/\/api\.xiaomimimo\.com\/v1'/);
assert.match(source, /model:\s*'mimo-v2\.6-flash'/);

const presetStart = source.indexOf('// ==================== API Presets');
const presetEnd = source.indexOf('// ==================== API 连接测试');
assert.ok(presetStart >= 0 && presetEnd > presetStart, 'Missing API preset block');
const presetIife = source.slice(presetStart, presetEnd);

function field(value = '') {
    return { value };
}

function applyPreset(key, fields) {
    const document = {
        getElementById(id) {
            return fields[id] || null;
        }
    };
    const ctx = { window: {}, document };
    ctx.window = ctx;
    vm.runInNewContext(presetIife + '\napplyMainApiPreset(' + JSON.stringify(key) + ');', ctx);
    return fields;
}

const zhipu = applyPreset('zhipu', {
    apiEndpoint: field(''),
    modelName: field('gpt-4o'),
    onboardingApiEndpoint: field(''),
    onboardingModelName: field('')
});
assert.equal(zhipu.apiEndpoint.value, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
assert.equal(zhipu.onboardingApiEndpoint.value, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
assert.equal(zhipu.modelName.value, 'glm-4.7-flash');
assert.equal(zhipu.onboardingModelName.value, 'glm-4.7-flash');

const switched = applyPreset('zhipu', {
    apiEndpoint: field('https://api.deepseek.com'),
    modelName: field('deepseek-v4-flash')
});
assert.equal(switched.apiEndpoint.value, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
assert.equal(switched.modelName.value, 'glm-4.7-flash');

const customKept = applyPreset('zhipu', {
    apiEndpoint: field('https://api.deepseek.com'),
    modelName: field('my-custom-model')
});
assert.equal(customKept.modelName.value, 'my-custom-model');

const mimo = applyPreset('mimo', {
    apiEndpoint: field(''),
    modelName: field('glm-4.7-flash'),
    onboardingApiEndpoint: field('https://api.deepseek.com'),
    onboardingModelName: field('deepseek-v4-flash')
});
assert.equal(mimo.apiEndpoint.value, 'https://api.xiaomimimo.com/v1');
assert.equal(mimo.onboardingApiEndpoint.value, 'https://api.xiaomimimo.com/v1');
assert.equal(mimo.modelName.value, 'mimo-v2.6-flash');
assert.equal(mimo.onboardingModelName.value, 'mimo-v2.6-flash');

const summarizeFields = {
    summarizeApiEndpoint: field(''),
    summarizeModel: field('deepseek-chat')
};
const summarizeCtx = {
    window: {},
    document: {
        getElementById(id) {
            return summarizeFields[id] || null;
        }
    }
};
summarizeCtx.window = summarizeCtx;
vm.runInNewContext(presetIife + '\napplySummarizeApiPreset("zhipu");', summarizeCtx);
assert.equal(summarizeFields.summarizeApiEndpoint.value, 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
assert.equal(summarizeFields.summarizeModel.value, 'glm-4.7-flash');
vm.runInNewContext(presetIife + '\napplySummarizeApiPreset("mimo");', summarizeCtx);
assert.equal(summarizeFields.summarizeApiEndpoint.value, 'https://api.xiaomimimo.com/v1');
assert.equal(summarizeFields.summarizeModel.value, 'mimo-v2.6-flash');

const ctx = {};
vm.runInNewContext(
    extractFunction('normalizeApiEndpoint') + '\n' + extractFunction('deriveModelsEndpoint'),
    ctx
);

assert.equal(
    ctx.normalizeApiEndpoint('https://open.bigmodel.cn/api/paas/v4/chat/completions'),
    'https://open.bigmodel.cn/api/paas/v4/chat/completions'
);
assert.equal(
    ctx.normalizeApiEndpoint('https://open.bigmodel.cn/api/paas/v4'),
    'https://open.bigmodel.cn/api/paas/v4/chat/completions'
);
assert.equal(
    ctx.deriveModelsEndpoint('https://open.bigmodel.cn/api/paas/v4/chat/completions'),
    'https://open.bigmodel.cn/api/paas/v4/models'
);
assert.equal(
    ctx.deriveModelsEndpoint('https://open.bigmodel.cn/api/paas/v4'),
    'https://open.bigmodel.cn/api/paas/v4/models'
);
assert.equal(
    ctx.normalizeApiEndpoint('https://api.xiaomimimo.com/v1'),
    'https://api.xiaomimimo.com/v1/chat/completions'
);
assert.equal(
    ctx.deriveModelsEndpoint('https://api.xiaomimimo.com/v1'),
    'https://api.xiaomimimo.com/v1/models'
);

console.log('api-presets: ok');

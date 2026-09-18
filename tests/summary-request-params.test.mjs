/**
 * Summary request payload: unlimited max_tokens is 32768, and
 * temperature comes from settings.summaryTemperature (default 0.3).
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

assert.match(extractFunction('defaultSettings'), /summaryTemperature:\s*0\.3/);
assert.match(extractFunction('generateSummary'), /resolveSummaryMaxTokens\(settings\)/);
assert.match(extractFunction('generateSummary'), /normalizeSummaryTemperature\(settings\.summaryTemperature\)/);
assert.match(extractFunction('generateSummary'), /temperature:\s*summaryTemperature/);
assert.doesNotMatch(extractFunction('generateSummary'), /6144/);
assert.doesNotMatch(extractFunction('generateSummary'), /temperature:\s*0\.3/);
assert.match(source, /id="summaryTemperature"/);
assert.match(source, /id="summaryTempVal"/);

const context = {
    state: { settings: {} },
    defaultSettings: function() {
        return { summaryTemperature: 0.3, summaryMaxWords: 0 };
    }
};
vm.createContext(context);
[
    'resolveSummaryMaxTokens',
    'normalizeSummaryTemperature',
    'ensureSummaryRequestSettings'
].forEach(function(name) {
    vm.runInContext(extractFunction(name), context);
});

assert.equal(context.resolveSummaryMaxTokens({ summaryMaxWords: 0 }), 32768);
assert.equal(context.resolveSummaryMaxTokens({}), 32768);
assert.equal(context.resolveSummaryMaxTokens({ summaryMaxWords: 200 }), 1536);
assert.equal(context.resolveSummaryMaxTokens({ summaryMaxWords: 20000 }), 32768);

assert.equal(context.normalizeSummaryTemperature(undefined), 0.3);
assert.equal(context.normalizeSummaryTemperature(''), 0.3);
assert.equal(context.normalizeSummaryTemperature(0), 0);
assert.equal(context.normalizeSummaryTemperature('1.15'), 1.15);
assert.equal(context.normalizeSummaryTemperature(-1), 0);
assert.equal(context.normalizeSummaryTemperature(3), 2);

context.ensureSummaryRequestSettings();
assert.equal(context.state.settings.summaryTemperature, 0.3);

context.state.settings.summaryTemperature = '1.5';
context.ensureSummaryRequestSettings();
assert.equal(context.state.settings.summaryTemperature, 1.5);

console.log('summary-request-params.test.mjs: ok');

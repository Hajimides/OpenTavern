import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as phase2 from '../../src/prompt-phase2.mjs';
const html = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
function extract(name) {
    const start = html.indexOf('function ' + name + '('); assert.ok(start >= 0, name);
    return html.slice(start, html.indexOf('\nfunction ', start + 1));
}
export function normalizeLegacyRecordSummaries(value, initialSequence = 0) {
    let sequence = initialSequence;
    const runtime = { makeId: () => 'new-' + ++sequence, OpenTavernPromptPhase2: phase2, input: structuredClone(value), recovered: false };
    vm.createContext(runtime);
    vm.runInContext(['isSafeStorageId', 'rekeyUnsafeSummaryIds', 'getValidSummaryCoverage', 'markStaleSummaries'].map(extract).join('\n') + `
        if (Array.isArray(input.summaries)) {
            rekeyUnsafeSummaryIds([input]);
            input.summaries.forEach(function(summary) { if (summary && !summary.status) summary.status = 'unverified'; });
            recovered = OpenTavernPromptPhase2.recoverSummaryCoverage(input);
            markStaleSummaries(input);
        }
    `, runtime);
    return { result: JSON.parse(JSON.stringify(runtime.input)), sequence, recovered: runtime.recovered };
}

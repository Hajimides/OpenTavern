const fail = (code, message) => Object.assign(new Error(message), { code });
function positive(value, maximum, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid ' + name);
}

// Rows buildSecondStageRecentContextMessages reads. preparePromptAssembly runs
// it on a cloned conversation, so the first-stage object is never found by
// identity: "previous main" is the last main assistant row, its linked second
// stage output (by parentId) and the last user row of the whole history.
export async function readRecordSecondStageContext(snapshot, conversation, { maxScan = 100000, maxBytes = 32 * 1024 * 1024, signal } = {}) {
    positive(maxScan, 10000000, 'second-stage scan limit');
    positive(maxBytes, 256 * 1024 * 1024, 'second-stage read budget');
    const check = () => { if (signal?.aborted) throw new DOMException('Second-stage context cancelled', 'AbortError'); };
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    let bytesRead = 0, scanned = 0;
    async function read(handle, names) {
        check(); if (bytesRead >= maxBytes) throw fail('RECORD_READ_BUDGET', 'Second-stage context exceeds budget');
        const result = await snapshot.readFields(handle, names, { maxBytes: maxBytes - bytesRead });
        bytesRead += result.bytesRead; return result.data;
    }
    async function* backwards() {
        let before = await snapshot.arrayLength(history);
        while (before > 0) {
            const offset = Math.max(0, before - 200), page = await snapshot.arrayPage(history, { offset, limit: before - offset });
            for (let i = page.items.length - 1; i >= 0; i--) {
                check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Second-stage scan limit exceeded');
                const item = page.items[i];
                if (item.kind === 'object') yield item;
                else if (item.kind !== 'scalar') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message requires normalization');
            }
            before = offset;
        }
    }
    let main = null, user = null;
    for await (const item of backwards()) {
        const data = await read(item, ['role', 'stage']);
        if (!main && data.role === 'assistant' && data.stage !== 'second') main = item;
        if (!user && data.role === 'user') user = item;
        if (main && user) break;
    }
    let second = null;
    // ensureMessageIdentity gives an id-less row a fresh id, which no
    // second-stage row can reference.
    const mainId = main ? (await read(main, ['id'])).id : undefined;
    if (mainId) {
        for await (const item of backwards()) {
            const data = await read(item, ['role', 'stage', 'parentId']);
            if (data.role === 'assistant' && data.stage === 'second' && data.parentId === mainId) { second = item; break; }
        }
    }
    const content = async item => item ? Object.freeze({ content: (await read(item, ['content'])).content }) : null;
    const result = { previousMain: await content(main), previousSecond: await content(second), currentUser: await content(user) };
    check(); return Object.freeze({ ...result, scanned, bytesRead });
}

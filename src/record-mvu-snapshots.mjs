import { createFullBackupByteStream } from './full-backup-stream.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
function positive(value, maximum, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid ' + name);
}

// Replay prepared MVU state from a pinned record snapshot. Never initialize MVU
// during a read or materialize an entire conversation/swipe array. The callbacks
// are the application's real pure MVU interpreter, not a partial legacy conv.
export function readRecordMvuSnapshots(snapshot, conversation, options) {
    return readSnapshots(snapshot, conversation, options);
}

// A replacement is a complete manual checkpoint. Its earlier history cannot
// affect subsequent snapshots, so the write planner replays only its suffix.
export function replayRecordMvuReplacement(snapshot, conversation, options, replacement) {
    return readSnapshots(snapshot, conversation, options, replacement);
}

// Explicit initialization replays from a supplied seed without requiring an
// existing MVU record. Ordinary reads still reject uninitialized conversations.
export function replayRecordMvuInitialization(snapshot, conversation, options, initial) {
    return readSnapshots(snapshot, conversation, options, undefined, { data: initial });
}

export function replayRecordMvuDeletion(snapshot, conversation, options, excludedIndices) {
    if (!Array.isArray(excludedIndices) || excludedIndices.some(index => !Number.isSafeInteger(index) || index < 0)) throw new TypeError('Invalid MVU deletion indices');
    return readSnapshots(snapshot, conversation, options, undefined, undefined, new Set(excludedIndices));
}

async function readSnapshots(snapshot, conversation, { indices, includeCurrent = false, allowEmpty = false, normalizeData, applyContent,
    maxScan = 10000, maxReadBytes = 64 * 1024 * 1024, maxFieldBytes = 8 * 1024 * 1024,
    maxStateBytes = 2 * 1024 * 1024, maxOutputBytes = 16 * 1024 * 1024, signal } = {}, replacement, initialization, deletion) {
    if (!Array.isArray(indices) || indices.length > 200 || indices.some(i => !Number.isSafeInteger(i) || i < 0)) throw new TypeError('Expected at most 200 message indices');
    if (typeof allowEmpty !== 'boolean') throw new TypeError('Invalid prepared MVU state');
    if (typeof includeCurrent !== 'boolean') throw new TypeError('Invalid current MVU request');
    if (typeof normalizeData !== 'function' || typeof applyContent !== 'function') throw new TypeError('MVU interpreter required');
    positive(maxScan, 1000000, 'MVU scan limit'); positive(maxReadBytes, 256 * 1024 * 1024, 'MVU read budget');
    positive(maxFieldBytes, 64 * 1024 * 1024, 'MVU field budget'); positive(maxStateBytes, 64 * 1024 * 1024, 'MVU state budget');
    positive(maxOutputBytes, 64 * 1024 * 1024, 'MVU output budget');
    // Capture the request before awaiting; caller mutation cannot expand work.
    const targets = [...new Set(indices)].sort((a, b) => a - b), wanted = new Set(targets);
    const check = () => { if (signal?.aborted) throw new DOMException('MVU read cancelled', 'AbortError'); };
    let bytesRead = 0, outputBytes = 0, scanned = 0;
    const states = [];
    const budget = () => {
        check(); if (bytesRead >= maxReadBytes) throw fail('RECORD_READ_BUDGET', 'MVU read budget exceeded');
        return Math.min(maxFieldBytes, maxReadBytes - bytesRead);
    };
    async function fields(handle, names) {
        const result = await snapshot.readFields(handle, names, { maxBytes: budget() });
        bytesRead += result.bytesRead; check(); return result.data;
    }
    async function scalar(handle) {
        if (handle?.kind !== 'scalar') throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU swipe requires a scalar');
        const maximum = budget(), size = await snapshot.scalarBytes(handle);
        if (size > maximum) throw fail('RECORD_READ_BUDGET', 'MVU scalar exceeds read budget');
        const value = await snapshot.read(handle, { maxBytes: maximum }); bytesRead += size; check(); return value;
    }
    function normalized(value) {
        const result = normalizeData(value);
        if (!plain(result) || typeof result.then === 'function') throw new TypeError('Synchronous MVU data required');
        return result;
    }
    async function measure(value, retain) {
        let size = 0; const pieces = [], decoder = retain ? new TextDecoder() : null;
        // Streaming JSON measures escaping, Unicode and nested containers without
        // first allocating a complete serialized state. Selected states are cloned.
        for await (const chunk of createFullBackupByteStream(value, { signal, chunkBytes: 4096 })) {
            size += chunk.byteLength;
            if (size > maxStateBytes || retain && size > maxOutputBytes - outputBytes) {
                throw fail('RECORD_READ_BUDGET', 'MVU state/output budget exceeded');
            }
            if (retain) pieces.push(decoder.decode(chunk, { stream: true }));
        }
        check();
        if (!retain) return;
        outputBytes += size; pieces.push(decoder.decode());
        return JSON.parse(pieces.join(''));
    }
    check();
    const history = await snapshot.field(conversation, 'messages');
    if (history?.kind !== 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Message history requires normalization');
    const count = await snapshot.arrayLength(history), last = targets.at(-1);
    if (last >= count) throw new RangeError('MVU message index does not exist');
    if (replacement && (!Number.isSafeInteger(replacement.index) || replacement.index < 0 || replacement.index >= count || targets.some(index => index < replacement.index))) throw new RangeError('Invalid MVU replacement checkpoint');
    const startIndex = replacement ? replacement.index + 1 : 0;
    if (!targets.length && !includeCurrent) return Object.freeze({ states: Object.freeze(states), scanned, bytesRead, outputBytes });
    let currentData, current;
    if (initialization) {
        current = normalized(initialization.data);
        if (includeCurrent) throw new TypeError('Initialization requires explicit historical targets');
    } else {
        const mvu = await snapshot.field(conversation, 'mvu');
        if (allowEmpty && !replacement && (!mvu || mvu.kind === 'scalar' && !(await fields(conversation, ['mvu'])).mvu)) {
            // Explicitly verified marker-free revision: legacy reads ignore
            // manual checkpoints until MVU is actually initialized.
            const empty = normalized(null);
            for (const index of targets) states.push(Object.freeze({ index, data: await measure(empty, true) }));
            const data = includeCurrent ? await measure(empty, true) : undefined;
            return Object.freeze({ states: Object.freeze(states), ...(includeCurrent ? { current: data } : {}), scanned, bytesRead, outputBytes });
        }
        if (mvu?.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Prepare MVU before reading historical variables');
        const version = await fields(mvu, ['version']);
        const initial = await snapshot.field(mvu, 'initial'), currentHandle = await snapshot.field(mvu, 'current');
        if (version.version !== 1 || initial?.kind !== 'object' || currentHandle?.kind !== 'object') {
            throw fail('RECORD_NORMALIZATION_REQUIRED', 'Prepare MVU before reading historical variables');
        }
        currentData = includeCurrent ? await measure(normalized((await fields(mvu, ['current'])).current), true) : undefined;
        current = targets.length ? normalized(replacement ? replacement.data : (await fields(mvu, ['initial'])).initial) : undefined;
    }
    if (last - startIndex >= maxScan) throw fail('RECORD_READ_BUDGET', 'MVU scan limit exceeded');
    if (targets.length) await measure(current, false);
    if (replacement && wanted.has(replacement.index)) states.push(Object.freeze({ index: replacement.index, data: await measure(current, true) }));
    for (let offset = startIndex; offset <= last; offset += 200) {
        check();
        const block = await snapshot.arrayPage(history, { offset, limit: Math.min(200, last + 1 - offset) });
        for (let n = 0; n < block.items.length; n++) {
            check(); const handle = block.items[n], index = offset + n; scanned++;
            if (deletion?.has(index)) {
                if (wanted.has(index)) states.push(Object.freeze({ index, data: await measure(current, true) }));
                continue;
            }
            if ((initialization || deletion) && handle.kind === 'scalar' && !await scalar(handle)) {
                if (wanted.has(index)) states.push(Object.freeze({ index, data: await measure(current, true) }));
                continue;
            }
            if (handle.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'MVU message requires normalization');
            const header = await fields(handle, ['role']);
            const manual = await snapshot.field(handle, 'mvuManualData');
            let swipeIndex = null, swipes;
            if (header.role === 'assistant' || manual) {
                swipes = await snapshot.field(handle, 'swipes');
                const length = swipes?.kind === 'array' ? await snapshot.arrayLength(swipes) : 0;
                if (length) {
                    const rawIndex = Number((await fields(handle, ['swipe_id'])).swipe_id);
                    swipeIndex = Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < length ? rawIndex : 0;
                }
            }
            if (header.role === 'assistant') {
                const content = swipeIndex === null ? (await fields(handle, ['content'])).content
                    : await scalar((await snapshot.arrayPage(swipes, { offset: swipeIndex, limit: 1 })).items[0]);
                const applied = applyContent(current, content);
                if (!plain(applied) || typeof applied.then === 'function' || !plain(applied.data)) throw new TypeError('Synchronous MVU result required');
                current = applied.data;
                // Bound intermediate growth even when a manual override follows.
                await measure(current, false);
            }
            if (manual) {
                const owner = swipeIndex === null ? undefined : (await fields(handle, ['mvuManualSwipeId'])).mvuManualSwipeId;
                if (swipeIndex === null || !Number.isInteger(owner) || owner === swipeIndex) {
                    const value = (await fields(handle, ['mvuManualData'])).mvuManualData;
                    if (value) { current = normalized(value); await measure(current, false); }
                }
            }
            if (wanted.has(index)) states.push(Object.freeze({ index, data: await measure(current, true) }));
        }
    }
    check(); return Object.freeze({ states: Object.freeze(states), ...(includeCurrent ? { current: currentData } : {}), scanned, bytesRead, outputBytes });
}

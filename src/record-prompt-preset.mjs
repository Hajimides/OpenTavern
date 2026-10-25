import { createFullBackupByteStream } from './full-backup-stream.mjs';
const fail = (code, message) => Object.assign(new Error(message), { code });

// Select one complete preset under a separate body budget. The library remains
// in the pinned snapshot; inactive preset bodies are never materialized.
export async function readRecordPromptPreset(snapshot, { maxMetadataBytes = 512 * 1024, maxPresetBytes = 8 * 1024 * 1024,
    maxOutputBytes = 16 * 1024 * 1024, maxRows = 10000, maxScan = 10000, preparePreset, signal } = {}) {
    for (const [value, maximum] of [[maxMetadataBytes, 64 * 1024 * 1024], [maxPresetBytes, 64 * 1024 * 1024],
        [maxOutputBytes, 64 * 1024 * 1024], [maxRows, 100000], [maxScan, 1000000]]) {
        if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError('Invalid preset read budget');
    }
    if (preparePreset !== undefined && typeof preparePreset !== 'function') throw new TypeError('Invalid preset preparation adapter');
    let metadataBytes = 0, presetBytes = 0, scanned = 0;
    const check = () => { if (signal?.aborted) throw new DOMException('Preset read cancelled', 'AbortError'); };
    async function fields(handle, names) {
        check(); if (metadataBytes >= maxMetadataBytes) throw fail('RECORD_READ_BUDGET', 'Preset metadata exceeds budget');
        const result = await snapshot.readFields(handle, names, { maxBytes: Math.min(16384, maxMetadataBytes - metadataBytes) });
        metadataBytes += result.bytesRead; check(); return result.data;
    }
    async function finish(status, handle, activeId = null, needsLibraryNormalization = false) {
        check(); let preset = null;
        if (handle) {
            const result = await snapshot.readWithStats(handle, { maxBytes: maxPresetBytes });
            presetBytes = result.bytesRead; preset = result.value;
        }
        let rows = 0, outputBytes = 0;
        if (preparePreset) {
            for (const value of [preset?.prompts, preset?.promptOrder, preset?.promptOrderGroups]) {
                if (Array.isArray(value)) rows += value.length;
            }
            if (rows > maxRows) throw fail('RECORD_READ_BUDGET', 'Preset row budget exceeded');
            for (const group of Array.isArray(preset?.promptOrderGroups) ? preset.promptOrderGroups : []) {
                check(); if (Array.isArray(group?.items)) rows += group.items.length;
                if (rows > maxRows) throw fail('RECORD_READ_BUDGET', 'Preset order row budget exceeded');
            }
            check(); preset = preparePreset(preset, status); check();
            if (!preset || typeof preset !== 'object' || Array.isArray(preset) || typeof preset.then === 'function') throw new TypeError('Preset adapter must synchronously return an object');
            for await (const chunk of createFullBackupByteStream(preset, { signal, chunkBytes: 4096 })) {
                outputBytes += chunk.byteLength;
                if (outputBytes > maxOutputBytes) throw fail('RECORD_READ_BUDGET', 'Prepared preset exceeds output budget');
            }
        }
        check(); return Object.freeze({ status, activeId, preset, needsLibraryNormalization, metadataBytes, presetBytes, scanned, rows, outputBytes });
    }
    check(); const settings = await snapshot.field(snapshot.root, 'settings');
    if (!settings) return finish('default');
    if (settings.kind !== 'object') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Settings require normalization');
    const library = await snapshot.field(settings, 'sillyTavernPresetLibrary');
    if (!library || library.kind === 'scalar' && !(await fields(settings, ['sillyTavernPresetLibrary'])).sillyTavernPresetLibrary) {
        const legacy = await snapshot.field(settings, 'sillyTavernPreset');
        if (legacy?.kind === 'array') throw fail('RECORD_NORMALIZATION_REQUIRED', 'Legacy array preset requires normalization');
        return legacy?.kind === 'object' ? finish('legacy', legacy, null, true) : finish('default', null, 'builtin', true);
    }
    if (library.kind !== 'object') return finish('unsupported');
    const header = await fields(library, ['version', 'activeId']), items = await snapshot.field(library, 'items');
    if (header.version !== 1 || items?.kind !== 'array') return finish('unsupported');
    const count = await snapshot.arrayLength(items), seen = new Set(); let active, builtin, duplicate = false;
    for (let offset = 0; offset < count; offset += 200) {
        const page = await snapshot.arrayPage(items, { offset, limit: Math.min(200, count - offset) });
        for (const item of page.items) {
            check(); if (++scanned > maxScan) throw fail('RECORD_READ_BUDGET', 'Preset library scan exceeds budget');
            if (item.kind !== 'object') return finish('unsupported');
            const preset = await snapshot.field(item, 'preset');
            if (preset?.kind !== 'object') return finish('unsupported');
            const { id } = await fields(item, ['id']);
            if (typeof id !== 'string' || !id || ['__proto__', 'constructor', 'prototype'].includes(id)) {
                throw fail('RECORD_NORMALIZATION_REQUIRED', 'Preset identity requires normalization');
            }
            duplicate ||= seen.has(id); seen.add(id);
            if (id === header.activeId && !active) active = preset;
            if (id === 'builtin' && !builtin) builtin = preset;
        }
    }
    const normalize = duplicate || !builtin || !active;
    return finish(active ? 'active' : 'default', active || builtin, active ? header.activeId : 'builtin', normalize);
}

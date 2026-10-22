import { createBackupReadCoordinator } from '../src/backup-read-coordinator.mjs';
/**
 * Regex scripts manager: global / preset / character lists, SillyTavern field normalization,
 * panel import, consent, list writes through the preset draft, and moves between lists.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extractFunction(name) {
    let start = source.indexOf('\nfunction ' + name + '(');
    if (start === -1) start = source.indexOf('\nasync function ' + name + '(');
    assert.notEqual(start, -1, 'Missing function ' + name);
    const ends = ['\nfunction ', '\nasync function ', '\nvar ']
        .map((marker) => source.indexOf(marker, start + 10))
        .filter((index) => index !== -1);
    return source.slice(start, Math.min(...ends)).trim();
}

function extractVar(name) {
    const match = source.match(new RegExp('\\nvar ' + name + ' = [\\s\\S]*?;\\r?\\n'));
    assert.ok(match, 'Missing var ' + name);
    return match[0].trim();
}

const FUNCTIONS = [
    'deferBackupRender',
    'isPlainObject', 'cloneJsonData', 'getCharacterRegexScripts', 'characterHasRegexScripts',
    'normalizeRegexSourcePlacement', 'getRegexScriptPlacements', 'regexScriptHasPlacement',
    'regexScriptMatchesProcessingPhase', 'getRegexScriptFindSource', 'getRegexScriptReplacement',
    'getRegexScriptDisplayName', 'buildRegexScriptPattern', 'regexScriptNumericBound', 'regexScriptMatchesDepth',
    'expandRegexReplacement', 'getEnabledRegexScripts', 'applyRegexScripts',
    'ensureRegexSettings', 'globalRegexScriptsActive', 'mergeRegexScriptFlags', 'normalizeRegexScriptFields',
    'regexScriptHasFind', 'regexScriptIsLegacyDisplayOnly', 'setRegexScriptDisabled', 'makeRegexScriptId',
    'regexScriptHasId', 'ensureRegexScriptIds', 'parseRegexScriptsForImport', 'buildRegexScriptExport',
    'regexScriptContentKey', 'mergeGlobalRegexScripts', 'getSillyTavernRegexScriptList', 'classifySillyTavernJson',
    'presetHasEnabledRegexScripts', 'contentNeedsStructuralHtml',
    'getCharacterRegistryKey', 'copyMissingCharacterArt', 'conversationCharacterFromRegistry', 'upsertCharacterInLibrary',
    'writeConversationCharacter',
    'getRegexListState', 'describeRegexList', 'confirmRegexListEnable', 'rerenderMessagesAfterRegexChange',
    'syncCharacterEditorRegexControls', 'commitRegexListChange', 'locateRegexScript', 'regexScriptRef',
    'moveRegexScriptToList', 'setRegexListEnabled', 'importRegexScriptsIntoList', 'updateRegexManagerOpenSummary'
];

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function makeRuntime(options = {}) {
    let idCounter = 0;
    const runtime = {
        backupAccessCoordinator: createBackupReadCoordinator(), backupDeferredRenders: new Map(),
        console: { warn() {}, log() {} },
        JSON, Object, Array, String, Number, Math, Date, Promise,
        crypto: { randomUUID: () => 'uuid-' + (++idCounter) },
        makeId: () => 'id-' + (++idCounter),
        t: (key) => key,
        dom: {},
        charEditorMode: 'conversation',
        replacePlaceholders: (text) => text,
        defaultSettings: () => ({ regexScripts: [], regexScriptsEnabled: false, regexScriptsPrompted: false }),
        state: {
            settings: Object.assign({ userName: 'U' }, options.settings || {}),
            characters: options.characters || {},
            isGenerating: false
        },
        library: options.library || { activeId: 'p1', items: [{ id: 'p1', preset: { name: 'P', regexScripts: [], regexScriptsEnabled: false } }] },
        readOnly: false,
        commitFails: false,
        pendingPresetDraft: null,
        conv: options.conv || null,
        alerts: [],
        confirms: [],
        confirmAnswers: options.confirmAnswers || [],
        persistCalls: 0,
        persistResult: true,
        renders: 0,
        presetCommits: 0,
        showGlassAlert(message) { runtime.alerts.push(message); return Promise.resolve(true); },
        showGlassConfirm(message) { runtime.confirms.push(message); return Promise.resolve(runtime.confirmAnswers.shift() === true); },
        persistState() { runtime.persistCalls++; return Promise.resolve(runtime.persistResult); },
        renderMessages() { runtime.renders++; },
        renderLibraryGrids() {},
        getActiveConv() { return runtime.conv; },
        isGroupChat(conv) { return !!(conv && conv.group && Array.isArray(conv.group.members) && conv.group.members.length >= 2); },
        getCurrentSpeakerCharacter(conv) { return conv.character; },
        presetLibraryIsReadOnly() { return runtime.readOnly; },
        getActiveSillyTavernPreset() {
            const lib = runtime.library;
            return (lib.items.find((item) => item.id === lib.activeId) || lib.items[0]).preset;
        },
        startPresetDraft() {
            if (runtime.readOnly || runtime.state.isGenerating || runtime.pendingPresetDraft) return null;
            runtime.pendingPresetDraft = { library: clone(runtime.library), status: 'editing' };
            return runtime.pendingPresetDraft;
        },
        editableSillyTavernPreset() {
            const draft = runtime.pendingPresetDraft;
            return draft.library.items.find((item) => item.id === draft.library.activeId).preset;
        },
        commitPresetDraft() {
            runtime.presetCommits++;
            const draft = runtime.pendingPresetDraft;
            if (runtime.commitFails) {
                draft.status = 'failed';
                return Promise.resolve(false);
            }
            runtime.library = draft.library;
            runtime.pendingPresetDraft = null;
            return Promise.resolve(true);
        },
        discardPresetDraft() { runtime.pendingPresetDraft = null; return true; }
    };
    vm.createContext(runtime);
    vm.runInContext([extractVar('REGEX_SOURCE_PLACEMENTS'), extractVar('REGEX_LIST_KINDS'), extractVar('regexManagerState')].join('\n'), runtime);
    vm.runInContext(FUNCTIONS.map(extractFunction).join('\n'), runtime);
    return runtime;
}

const display = (runtime, text, character) => runtime.applyRegexScripts(text, character || null,
    { processingPhase: 'display', sourcePlacement: 'AI_OUTPUT' });
const script = (name, find, replace, extra = {}) => Object.assign({ id: name, scriptName: name, findRegex: find, replaceString: replace, placement: [2] }, extra);

// ------------------------------------------------------------------ $N for groups that did not match
{
    const runtime = makeRuntime();
    const quoteScript = script('quote', '/^(\\S+)：(?:「(.*)」|“(.*)”)$/g', '[$1]$2$3');
    const character = { name: 'C', extensions: { regex_scripts: [quoteScript] }, regexScriptsEnabled: true };
    assert.equal(display(runtime, 'A：「hi」', character), '[A]hi', 'a group that did not match becomes empty, as in SillyTavern');
    assert.equal(display(runtime, 'A：“yo”', character), '[A]yo');
    character.extensions.regex_scripts = [script('range', '/x/g', '<$1|$9>')];
    assert.equal(display(runtime, 'x', character), '<0|$9>', '$N past the group count keeps its old behavior');
}

// ------------------------------------------------------------------ import shapes, aliases, skipped
{
    const runtime = makeRuntime();
    const single = runtime.parseRegexScriptsForImport({ scriptName: 'one', findRegex: 'a', replaceString: 'b', placement: [2] });
    assert.equal(single.scripts.length, 1);
    const array = runtime.parseRegexScriptsForImport([{ scriptName: 'x', findRegex: 'a' }, { scriptName: 'no find' }, 'junk']);
    assert.equal(array.scripts.length, 1);
    assert.equal(array.skipped, 2, 'objects without a find regex and non-objects are skipped and counted');
    assert.equal(runtime.parseRegexScriptsForImport({ regex_scripts: [{ findRegex: 'a' }] }).scripts.length, 1);
    assert.equal(runtime.parseRegexScriptsForImport({ scripts: [{ findRegex: 'a' }] }).scripts.length, 1);
    assert.equal(runtime.parseRegexScriptsForImport({ data: { regex_scripts: [{ findRegex: 'a' }, { findRegex: 'b' }] } }).scripts.length, 2);
    assert.equal(runtime.parseRegexScriptsForImport({ prompts: [] }), null, 'a preset file is not a regex file');
    assert.equal(runtime.parseRegexScriptsForImport([{ name: 'rp', regex: 'x', replacement: 'y' }]).scripts[0].scriptName, 'rp');
}

// ------------------------------------------------------------------ normalization table
{
    const runtime = makeRuntime();
    const rp = runtime.normalizeRegexScriptFields({
        name: 'rp', regex: 'cat', flags: 'i', replacement: 'DOG', enabled: false, placement: ['AI_OUTPUT'],
        substituteRegex: 2, custom: { keep: true }, trimStrings: 'a\nb'
    });
    assert.equal(rp.findRegex, '/cat/gi', 'separate flags fold into /pattern/flags with g added');
    assert.equal(rp.replaceString, 'DOG');
    assert.equal(rp.scriptName, 'rp');
    assert.equal(rp.disabled, true);
    for (const alias of ['regex', 'find', 'flags', 'replacement', 'replace', 'enabled', 'name']) {
        assert.equal(Object.prototype.hasOwnProperty.call(rp, alias), false, alias + ' is removed');
    }
    assert.equal(rp.substituteRegex, 2, 'substituteRegex is kept');
    assert.deepEqual(clone(rp.custom), { keep: true }, 'unknown fields are kept');
    assert.deepEqual(clone(rp.placement), [2]);
    assert.deepEqual(clone(rp.trimStrings), ['a', 'b']);
    assert.equal(runtime.mergeRegexScriptFlags('/cat/m', 'i'), '/cat/gim');
    assert.equal(runtime.mergeRegexScriptFlags('/cat/', ''), '/cat/', 'a find regex without extra flags is left alone');
    assert.equal(runtime.mergeRegexScriptFlags('cat', undefined), 'cat');
    const enabledTrue = runtime.normalizeRegexScriptFields({ findRegex: 'a', enabled: true, disabled: false, scriptName: 's' });
    assert.equal('enabled' in enabledTrue, false);
    assert.equal(enabledTrue.disabled, false);

    const imported = runtime.parseRegexScriptsForImport([{ id: 'old', scriptName: 's', findRegex: 'a', substituteRegex: 1, extra: 5 }]).scripts[0];
    assert.notEqual(imported.id, 'old', 'imports get a new id');
    assert.equal(imported.substituteRegex, 1);
    assert.equal(imported.extra, 5);

    const exported = runtime.buildRegexScriptExport({ id: 'k', name: 'n', regex: 'x', flags: 'i', replace: 'y' });
    assert.equal(exported.findRegex, '/x/gi');
    assert.equal(exported.replaceString, 'y');
    assert.equal(exported.id, 'k');
}

// ------------------------------------------------------------------ old enabled:false entries can be switched on
{
    const runtime = makeRuntime();
    const old = { scriptName: 'x', regex: 'cat', flags: 'i', replacement: 'DOG', enabled: false, placement: [2] };
    const character = { name: 'C', extensions: { regex_scripts: [old] }, regexScriptsEnabled: true };
    assert.equal(display(runtime, 'Cat', character), 'Cat');
    runtime.setRegexScriptDisabled(old, false);
    assert.equal(display(runtime, 'Cat', character), 'DOG', 'the panel toggle clears enabled:false');
}

// ------------------------------------------------------------------ placement 0 stays 0 and is counted
{
    const runtime = makeRuntime();
    const parsed = runtime.parseRegexScriptsForImport([{ scriptName: 'md', findRegex: 'a', placement: [0] }, { scriptName: 'ok', findRegex: 'b', placement: [0, 2] }]);
    assert.deepEqual(clone(parsed.scripts[0].placement), [0], 'placement 0 is not rewritten');
    assert.equal(parsed.legacyDisplayOnly, 1);
}

// ------------------------------------------------------------------ order: global, preset, character
{
    const runtime = makeRuntime({
        settings: { regexScripts: [script('g', 'x', 'G')], regexScriptsEnabled: true },
        library: { activeId: 'p1', items: [{ id: 'p1', preset: { regexScripts: [script('p', 'G', 'P')], regexScriptsEnabled: true } }] }
    });
    const character = { name: 'C', extensions: { regex_scripts: [script('c', 'P', 'C')] }, regexScriptsEnabled: true };
    assert.equal(display(runtime, 'x', character), 'C', 'global runs first, then preset, then character');
    runtime.state.settings.regexScriptsEnabled = false;
    assert.equal(display(runtime, 'x', character), 'x', 'a list whose switch is off is skipped as a whole');
    runtime.state.settings.regexScriptsEnabled = true;
    runtime.state.settings.regexScripts[0].disabled = true;
    assert.equal(display(runtime, 'x', character), 'x', 'a disabled script is skipped');
}

// ------------------------------------------------------------------ empty or off global list changes nothing
{
    const preset = { regexScripts: [script('p', 'a', 'b')], regexScriptsEnabled: true };
    const character = { name: 'C', extensions: { regex_scripts: [script('c', 'b', 'c')] }, regexScriptsEnabled: true };
    const before = makeRuntime({ settings: {}, library: { activeId: 'p1', items: [{ id: 'p1', preset }] } });
    const empty = makeRuntime({ settings: { regexScripts: [], regexScriptsEnabled: true }, library: { activeId: 'p1', items: [{ id: 'p1', preset }] } });
    const off = makeRuntime({ settings: { regexScripts: [script('g', 'a', 'zzz')], regexScriptsEnabled: false }, library: { activeId: 'p1', items: [{ id: 'p1', preset }] } });
    const expected = display(before, 'a a', character);
    assert.equal(display(empty, 'a a', character), expected);
    assert.equal(display(off, 'a a', character), expected);
}

// ------------------------------------------------------------------ streaming renders structurally when only global is on
{
    const runtime = makeRuntime({ settings: { regexScripts: [script('g', 'a', '<b>a</b>')], regexScriptsEnabled: true } });
    assert.equal(runtime.contentNeedsStructuralHtml('plain text', null), true);
    runtime.state.settings.regexScriptsEnabled = false;
    assert.equal(runtime.contentNeedsStructuralHtml('plain text', null), false);
}

// ------------------------------------------------------------------ ids are added on the first write only
{
    const list = [{ scriptName: 'a', findRegex: 'a' }, { id: 'keep', scriptName: 'b', findRegex: 'b' }];
    const runtime = makeRuntime({ settings: { regexScripts: list } });
    runtime.getRegexListState('global');
    assert.equal('id' in list[0], false, 'reading does not change data');
    await runtime.commitRegexListChange('global', () => {});
    assert.ok(list[0].id, 'the first write gives id-less entries an id');
    assert.equal(list[1].id, 'keep');
}

// ------------------------------------------------------------------ preset writes go through the draft
{
    const runtime = makeRuntime();
    runtime.pendingPresetDraft = { status: 'editing', library: clone(runtime.library) };
    assert.equal(runtime.getRegexListState('preset').writable, false);
    assert.equal(await runtime.commitRegexListChange('preset', (list) => { list.push(script('n', 'a', 'b')); }), false);
    assert.deepEqual(runtime.alerts, ['regex_reason_preset_pending'], 'an open preset edit makes the preset list read-only');
    assert.equal(runtime.presetCommits, 0);

    runtime.pendingPresetDraft = null;
    runtime.state.isGenerating = true;
    assert.equal(runtime.getRegexListState('preset').reason, 'regex_reason_preset_generating');
    runtime.state.isGenerating = false;
    runtime.readOnly = true;
    assert.equal(runtime.getRegexListState('preset').reason, 'regex_reason_preset_readonly');
    runtime.readOnly = false;

    assert.equal(await runtime.commitRegexListChange('preset', (list) => { list.push(script('n', 'a', 'b')); }), true);
    assert.equal(runtime.getActiveSillyTavernPreset().regexScripts.length, 1, 'the committed draft becomes the library');
    assert.equal(runtime.pendingPresetDraft, null);
}

// ------------------------------------------------------------------ moving out of the preset when its save fails keeps it there
{
    const runtime = makeRuntime({
        settings: { regexScripts: [] },
        library: { activeId: 'p1', items: [{ id: 'p1', preset: { regexScripts: [script('move-me', 'a', 'b')], regexScriptsEnabled: true } }] }
    });
    runtime.commitFails = true;
    const moved = await runtime.moveRegexScriptToList('preset', { id: 'move-me', index: 0 }, 'global');
    assert.equal(moved, false);
    assert.equal(runtime.getActiveSillyTavernPreset().regexScripts.length, 1, 'the source keeps the script when its save fails');
    assert.equal(runtime.state.settings.regexScripts.length, 1, 'the target was written first, so nothing is lost');
    assert.ok(runtime.alerts.includes('regex_move_failed'));
    assert.equal(runtime.state.settings.regexScriptsEnabled, false, 'moving never turns the target list on');
}

// ------------------------------------------------------------------ moving into the preset: target committed before the source changes
{
    const runtime = makeRuntime({ settings: { regexScripts: [{ scriptName: 'no id', findRegex: 'a' }] } });
    assert.equal(await runtime.moveRegexScriptToList('global', { id: null, index: 0 }, 'preset'), true);
    assert.equal(runtime.state.settings.regexScripts.length, 0);
    const presetScripts = runtime.getActiveSillyTavernPreset().regexScripts;
    assert.equal(presetScripts.length, 1);
    assert.ok(presetScripts[0].id, 'an id-less script gets an id when it moves');

    const failing = makeRuntime({ settings: { regexScripts: [script('g', 'a', 'b')] } });
    failing.commitFails = true;
    assert.equal(await failing.moveRegexScriptToList('global', { id: 'g', index: 0 }, 'preset'), false);
    assert.equal(failing.state.settings.regexScripts.length, 1, 'a failed preset save leaves the source alone');
}

// ------------------------------------------------------------------ character list: single chats only, same save path as the editor
{
    const group = makeRuntime({ conv: { character: { name: 'A' }, group: { members: [{}, {}] } } });
    assert.equal(group.getRegexListState('character').writable, false);
    assert.equal(group.getRegexListState('character').reason, 'regex_reason_group');
    assert.equal(makeRuntime({ conv: null }).getRegexListState('character').reason, 'regex_reason_no_character');

    const conv = { character: { name: 'Alice', extensions: {} }, messages: [] };
    const runtime = makeRuntime({ conv, characters: { alice: { name: 'Alice', avatar: 'data:image/png;base64,AAA', extensions: {} } } });
    runtime.confirmAnswers = [true];
    const ok = await runtime.importRegexScriptsIntoList('character', [{ scriptName: 's', findRegex: 'a', replaceString: 'b' }]);
    assert.equal(ok, true);
    assert.equal(runtime.confirms.length, 1, 'the switch was off, so the import asks');
    assert.equal(conv.character.extensions.regex_scripts.length, 1);
    assert.equal(conv.character.regexScriptsEnabled, true);
    assert.equal(conv.character.regexScriptsPromptEnabled, true, 'accepting turns display and prompt on');
    assert.equal(conv.character.regexScriptsPrompted, true);
    assert.equal(runtime.state.characters.alice.extensions.regex_scripts.length, 1, 'the library entry is updated');
    assert.equal(runtime.state.characters.alice.avatar, 'data:image/png;base64,AAA', 'library art is kept');
    assert.equal(conv.character.avatar, undefined, 'the conversation copy stays without data URLs');
}

// ------------------------------------------------------------------ consent table
{
    // Import into a list that is off asks every time; cancelling keeps it off and marks it asked.
    const runtime = makeRuntime({ settings: { regexScripts: [], regexScriptsEnabled: false, regexScriptsPrompted: true } });
    runtime.confirmAnswers = [false];
    assert.equal(await runtime.importRegexScriptsIntoList('global', [{ scriptName: 's', findRegex: 'a' }]), true);
    assert.equal(runtime.confirms.length, 1);
    assert.equal(runtime.state.settings.regexScriptsEnabled, false);
    assert.equal(runtime.state.settings.regexScripts.length, 1, 'scripts stay even when the list is left off');

    // Import into a list that is on does not ask and does not turn it off.
    runtime.state.settings.regexScriptsEnabled = true;
    assert.equal(await runtime.importRegexScriptsIntoList('global', [{ scriptName: 't', findRegex: 'b' }]), true);
    assert.equal(runtime.confirms.length, 1);
    assert.equal(runtime.state.settings.regexScriptsEnabled, true);

    // The switch asks only before the first time it is turned on.
    const fresh = makeRuntime({ settings: { regexScripts: [], regexScriptsEnabled: false, regexScriptsPrompted: false } });
    fresh.confirmAnswers = [false];
    await fresh.setRegexListEnabled('global', true);
    assert.equal(fresh.state.settings.regexScriptsEnabled, false);
    assert.equal(fresh.state.settings.regexScriptsPrompted, true);
    await fresh.setRegexListEnabled('global', true);
    assert.equal(fresh.confirms.length, 1, 'no second question once asked');
    assert.equal(fresh.state.settings.regexScriptsEnabled, true);
    await fresh.setRegexListEnabled('global', false);
    assert.equal(fresh.state.settings.regexScriptsEnabled, false);

    // A file that is not a regex file writes nothing.
    const before = fresh.state.settings.regexScripts.length;
    assert.equal(await fresh.importRegexScriptsIntoList('global', { prompts: [] }), false);
    assert.equal(fresh.state.settings.regexScripts.length, before);
}

// ------------------------------------------------------------------ backup merge
{
    const runtime = makeRuntime();
    const merged = runtime.mergeGlobalRegexScripts([script('a', 'x', 'y')], [script('a', 'x', 'other'), script('b', 'x', 'y'), { findRegex: 'no id' }]);
    assert.equal(merged.added, 2, 'entries already here by id are skipped');
    assert.equal(merged.list[0].replaceString, 'y', 'local entries win');
    assert.equal(runtime.mergeGlobalRegexScripts(undefined, undefined).added, 0);
    const noId = { scriptName: 'hand written', findRegex: 'z' };
    const first = runtime.mergeGlobalRegexScripts([], [noId]);
    assert.equal(runtime.mergeGlobalRegexScripts(first.list, [clone(noId)]).added, 0, 'an id-less script already here is not added twice');
    assert.equal(runtime.mergeGlobalRegexScripts([], [noId, clone(noId)]).added, 1);
}

// A move remains one writer across its two persistent list changes.
{
    const runtime = makeRuntime({ settings: { regexScripts: [script('lease', 'a', 'b')], regexScriptsEnabled: true } });
    const access = runtime.backupAccessCoordinator;
    const lease = await access.acquireRead();
    const before = JSON.stringify(runtime.state);
    const pending = runtime.commitRegexListChange('global', list => list.push(script('later', 'b', 'c')));
    assert.equal(JSON.stringify(runtime.state), before, 'no IDs or settings initialized while reading');
    assert.equal(access.getState().deferredWrites, 1);
    lease.release();
    assert.equal(await pending, true);
    let finishSave;
    runtime.persistState = () => new Promise(resolve => { finishSave = resolve; });
    const writing = runtime.commitRegexListChange('global', list => list.pop());
    const reading = access.acquireRead();
    assert.equal(access.getState().phase, 'waiting');
    finishSave(true);
    await writing;
    (await reading).release();
    runtime.persistState = async () => { throw new Error('save failure'); };
    await assert.rejects(runtime.commitRegexListChange('global', () => {}), /save failure/);
    assert.equal(access.getState().activeWrites, 0, 'failed writers release the barrier');
}

console.log('regex-manager: all assertions passed');

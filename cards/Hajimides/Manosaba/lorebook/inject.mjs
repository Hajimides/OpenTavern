/**
 * Inject Manosaba lorebook entries into solo cards, the set card, and the
 * standalone WorldInfo file. Idempotent: only touches character_book and
 * extensions.world / extensions.opentavern (plus the set card's leftover
 * 千早爱音 example). Solo cards also get
 * extensions.opentavern.defaultWorldInfoActivationOverride = "constant"
 * so a first imported solo chat activates the shared lorebook as always-on.
 *
 * Usage (from repo root or this folder):
 *   node cards/Hajimides/Manosaba/lorebook/inject.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SOURCE_PATH = path.join(__dirname, 'source.json');
const SET_PATH = path.join(ROOT, 'Manosaba_Set.json');
const WI_PATH = path.join(ROOT, 'Manosaba_WorldInfo.json');
const WORLD_NAME = '魔法少女的魔女审判';
const INJECTED_COMMENT = /^(W\d{2}|L\d{2}|C-[A-Z]+|S-)/;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 4) + '\n', 'utf8');
}

function defaultExtensions(position, displayIndex, matchWholeWords) {
  return {
    position,
    exclude_recursion: true,
    display_index: displayIndex,
    probability: 100,
    useProbability: true,
    depth: 4,
    selectiveLogic: 0,
    outlet_name: '',
    group: '',
    group_override: false,
    group_weight: 100,
    prevent_recursion: true,
    delay_until_recursion: false,
    scan_depth: null,
    match_whole_words: matchWholeWords ?? null,
    use_group_scoring: false,
    case_sensitive: null,
    automation_id: '',
    role: 0,
    vectorized: false,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    match_persona_description: false,
    match_character_description: false,
    match_character_personality: false,
    match_character_depth_prompt: false,
    match_scenario: false,
    match_creator_notes: false,
    triggers: [],
    ignore_budget: false
  };
}

function entryPositionNum(e) {
  if (!e || e.position == null) return 1;
  if (typeof e.position === 'number' && !Number.isNaN(e.position)) return e.position;
  const p = String(e.position).toLowerCase().replace(/_/g, '');
  if (p === 'beforechar' || p === '0') return 0;
  return 1;
}

function toCharBookEntry(id, spec) {
  const e = spec.entry;
  const positionNum = entryPositionNum(e);
  return {
    id,
    keys: e.key.slice(),
    secondary_keys: (e.keysecondary || []).slice(),
    comment: e.comment,
    content: e.content,
    constant: !!e.constant,
    selective: e.selective !== false,
    insertion_order: e.order ?? 100,
    enabled: true,
    position: positionNum === 0 ? 'before_char' : 'after_char',
    use_regex: false,
    extensions: defaultExtensions(positionNum, id, e.matchWholeWords)
  };
}

function toStandaloneEntry(uid, spec) {
  const e = spec.entry;
  const positionNum = entryPositionNum(e);
  return {
    uid,
    key: e.key.slice(),
    keysecondary: (e.keysecondary || []).slice(),
    comment: e.comment,
    content: e.content,
    constant: !!e.constant,
    vectorized: false,
    selective: e.selective !== false,
    selectiveLogic: 0,
    addMemo: true,
    order: e.order ?? 100,
    position: positionNum,
    disable: false,
    ignoreBudget: false,
    excludeRecursion: true,
    preventRecursion: true,
    matchPersonaDescription: false,
    matchCharacterDescription: false,
    matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false,
    matchScenario: false,
    matchCreatorNotes: false,
    delayUntilRecursion: false,
    probability: 100,
    useProbability: true,
    depth: 4,
    outletName: '',
    group: '',
    groupOverride: false,
    groupWeight: 100,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: e.matchWholeWords ?? null,
    useGroupScoring: null,
    automationId: '',
    role: 0,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    triggers: [],
    displayIndex: uid,
    characterFilter: { isExclude: false, names: [], tags: [] },
    extensions: defaultExtensions(positionNum, uid, e.matchWholeWords)
  };
}

function isInjectedComment(comment) {
  return INJECTED_COMMENT.test(String(comment || '').trim());
}

function filterSpecs(specs, { solo, cardKey }) {
  return specs.filter((spec) => {
    if (solo) {
      if (!spec.injectToSolo) return false;
      if (cardKey && Array.isArray(spec.excludeFrom) && spec.excludeFrom.includes(cardKey)) {
        return false;
      }
      return true;
    }
    return !!spec.injectToSet;
  });
}

function ensureExtensions(obj) {
  if (!obj.extensions || typeof obj.extensions !== 'object' || Array.isArray(obj.extensions)) {
    obj.extensions = {};
  }
  obj.extensions.world = WORLD_NAME;
}

function ensureSoloOpenTavernDefaults(obj) {
  ensureExtensions(obj);
  if (!obj.extensions.opentavern || typeof obj.extensions.opentavern !== 'object' || Array.isArray(obj.extensions.opentavern)) {
    obj.extensions.opentavern = {};
  }
  obj.extensions.opentavern.defaultWorldInfoActivationOverride = 'constant';
}

function fixSetExampleText(text) {
  return String(text || '').replace(/千早爱音\/爱音/g, '樱羽艾玛/艾玛').replace(/千早爱音/g, '樱羽艾玛');
}

function injectSolo(source) {
  const report = [];
  for (const [cardKey, meta] of Object.entries(source.cards)) {
    const file = path.join(ROOT, meta.file);
    const card = readJson(file);
    const beforeDesc = card.data && card.data.description;
    const beforeFirst = card.data && card.data.first_mes;
    const specs = filterSpecs(source.entries, { solo: true, cardKey });
    const entries = specs.map((spec, i) => toCharBookEntry(i, spec));

    if (!card.data) throw new Error(`Missing data in ${meta.file}`);
    card.data.character_book = {
      name: WORLD_NAME,
      entries
    };
    ensureSoloOpenTavernDefaults(card.data);

    if (card.data.description !== beforeDesc || card.data.first_mes !== beforeFirst) {
      throw new Error(`Refusing to write ${meta.file}: description/first_mes changed unexpectedly`);
    }
    writeJson(file, card);
    report.push({ file: meta.file, entries: entries.length, excluded: meta.castId });
  }
  return report;
}

function longEntriesFromExisting(setCard, worldInfo) {
  const fromSet = ((setCard.data && setCard.data.character_book && setCard.data.character_book.entries) || [])
    .filter((e) => !isInjectedComment(e.comment));
  if (fromSet.length > 0) return { kind: 'set', entries: fromSet };

  const raw = worldInfo.entries || {};
  const list = Array.isArray(raw) ? raw : Object.values(raw);
  return {
    kind: 'wi',
    entries: list.filter((e) => !isInjectedComment(e.comment))
  };
}

function standaloneFromCharBook(entries) {
  const out = {};
  entries.forEach((e, i) => {
    const keys = e.keys || e.key || [];
    const secondary = e.secondary_keys || e.keysecondary || [];
    const positionNum = entryPositionNum(e);
    out[String(i)] = {
      uid: i,
      key: keys.slice(),
      keysecondary: secondary.slice(),
      comment: e.comment,
      content: e.content,
      constant: !!e.constant,
      vectorized: false,
      selective: e.selective !== false,
      selectiveLogic: 0,
      addMemo: true,
      order: e.insertion_order ?? e.order ?? 100,
      position: positionNum,
      disable: e.enabled === false || e.disable === true,
      ignoreBudget: false,
      excludeRecursion: true,
      preventRecursion: true,
      matchPersonaDescription: false,
      matchCharacterDescription: false,
      matchCharacterPersonality: false,
      matchCharacterDepthPrompt: false,
      matchScenario: false,
      matchCreatorNotes: false,
      delayUntilRecursion: false,
      probability: 100,
      useProbability: true,
      depth: 4,
      outletName: '',
      group: '',
      groupOverride: false,
      groupWeight: 100,
      scanDepth: null,
      caseSensitive: null,
      matchWholeWords: null,
      useGroupScoring: null,
      automationId: '',
      role: 0,
      sticky: 0,
      cooldown: 0,
      delay: 0,
      triggers: [],
      displayIndex: i,
      characterFilter: { isExclude: false, names: [], tags: [] },
      extensions: defaultExtensions(positionNum, i, null)
    };
  });
  return out;
}

function injectSetAndWorldInfo(source) {
  const setCard = readJson(SET_PATH);
  const worldInfo = readJson(WI_PATH);
  const sharedSpecs = filterSpecs(source.entries, { solo: false });
  const sharedCharEntries = sharedSpecs.map((spec, i) => toCharBookEntry(i, spec));

  const existingLong = longEntriesFromExisting(setCard, worldInfo);
  let longCharEntries;
  if (existingLong.kind === 'set') {
    longCharEntries = existingLong.entries.map((e, i) => {
      const copy = JSON.parse(JSON.stringify(e));
      copy.id = sharedCharEntries.length + i;
      if (copy.extensions && typeof copy.extensions === 'object') {
        copy.extensions.display_index = copy.id;
      }
      return copy;
    });
  } else {
    longCharEntries = existingLong.entries.map((e, i) => {
      const spec = {
        entry: {
          comment: e.comment,
          key: e.key || e.keys || [],
          keysecondary: e.keysecondary || e.secondary_keys || [],
          content: e.content,
          constant: !!e.constant,
          selective: e.selective !== false,
          order: e.order ?? e.insertion_order ?? 100,
          position: entryPositionNum(e)
        }
      };
      return toCharBookEntry(sharedCharEntries.length + i, spec);
    });
  }

  if (!setCard.data) throw new Error('Set card missing data');
  setCard.name = setCard.name || '魔法少女的魔女审判合集';
  setCard.description = fixSetExampleText(setCard.description);
  setCard.data.description = fixSetExampleText(setCard.data.description);
  setCard.data.character_book = {
    name: WORLD_NAME,
    entries: sharedCharEntries.concat(longCharEntries)
  };
  ensureExtensions(setCard.data);
  writeJson(SET_PATH, setCard);

  const wiEntries = {};
  sharedSpecs.forEach((spec, i) => {
    wiEntries[String(i)] = toStandaloneEntry(i, spec);
  });
  const longStandalone = standaloneFromCharBook(longCharEntries);
  Object.keys(longStandalone).forEach((key) => {
    const shifted = Number(key) + sharedSpecs.length;
    longStandalone[key].uid = shifted;
    longStandalone[key].displayIndex = shifted;
    longStandalone[key].extensions.display_index = shifted;
    wiEntries[String(shifted)] = longStandalone[key];
  });

  const nextWi = {
    name: WORLD_NAME,
    description: source.description,
    entries: wiEntries
  };
  fs.writeFileSync(WI_PATH, JSON.stringify(nextWi, null, 2) + '\n', 'utf8');

  return {
    shared: sharedCharEntries.length,
    long: longCharEntries.length,
    setTotal: sharedCharEntries.length + longCharEntries.length,
    wiTotal: Object.keys(wiEntries).length
  };
}

const source = readJson(SOURCE_PATH);
if (!source.entries || !source.cards) {
  throw new Error('source.json missing entries/cards');
}

const solo = injectSolo(source);
const set = injectSetAndWorldInfo(source);

console.log(JSON.stringify({ world: WORLD_NAME, solo, set }, null, 2));

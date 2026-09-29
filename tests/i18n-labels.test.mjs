/**
 * Source check (UI-03): the three i18n tables stay in sync, and control labels that used to be
 * hardcoded in one language (or matched by their localized title in CSS) stay translatable.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const lines = source.split(/\r?\n/);

function blockStart(lang) {
    const index = lines.findIndex((line) => line === `    '${lang}': {`);
    assert.ok(index >= 0, `Missing i18n block for ${lang}`);
    return index;
}

function keysBetween(start, end) {
    const keys = new Set();
    for (let i = start + 1; i < end; i += 1) {
        const match = lines[i].match(/^ {8}([A-Za-z0-9_]+)\s*:/);
        if (match) keys.add(match[1]);
    }
    return keys;
}

const cnStart = blockStart('zh-CN');
const twStart = blockStart('zh-TW');
const enStart = blockStart('en');
let enEnd = enStart + 1;
while (enEnd < lines.length && lines[enEnd] !== '    }') enEnd += 1;
assert.ok(enEnd < lines.length, 'Could not find the end of the en block');

const tables = {
    'zh-CN': keysBetween(cnStart, twStart),
    'zh-TW': keysBetween(twStart, enStart),
    en: keysBetween(enStart, enEnd)
};
assert.ok(tables['zh-CN'].size > 800, 'Key parsing looks broken');
for (const [lang, keys] of Object.entries(tables)) {
    for (const [otherLang, otherKeys] of Object.entries(tables)) {
        if (lang === otherLang) continue;
        const missing = [...keys].filter((key) => !otherKeys.has(key));
        assert.deepEqual(missing, [], `${otherLang} is missing keys present in ${lang}`);
    }
}

// Controls that previously had no accessible name, or a name fixed in one language.
assert.match(source, /<button id="sendBtn"\s+data-i18n-title="send_message_aria" data-i18n-aria-label="send_message_aria"/);
assert.match(source, /<button id="stopBtn"\s+data-i18n-title="stop_generation_aria" data-i18n-aria-label="stop_generation_aria"/);
assert.match(source, /id="topSettingsBtn"[^>]*data-i18n-aria-label="settings"/);
assert.match(source, /id="sidebarCloseBtn"[^>]*data-i18n-aria-label="close_menu"/);
assert.match(source, /id="mentionPillClear"[\s\S]{0,400}?data-i18n-aria-label="mention_clear_aria"/);
assert.doesNotMatch(source, /aria-label="Menu"/, 'Hamburger buttons must use a translated label');
assert.doesNotMatch(source, /setAttribute\('aria-label', 'Close menu'\)/);
assert.doesNotMatch(source, /title="(Previous|Next) greeting"/);
assert.doesNotMatch(source, /title="Delete"/);
assert.doesNotMatch(source, /delBtn\.title = '(Delete|移除角色卡)'/);
assert.doesNotMatch(source, /imgBtn\.title = '导入图片'/);
assert.doesNotMatch(source, /state\.settings\.lang === 'en' \? 'Use' : '确认使用'/);

// Static markup: an English-only label must carry an i18n attribute (language endonyms excepted).
{
    const bodyStart = lines.findIndex((line) => /^<body/.test(line));
    const bodyEnd = lines.findIndex((line, index) => index > bodyStart && line.trim() === '<script>');
    const untranslated = [];
    for (let i = bodyStart; i < bodyEnd; i += 1) {
        const re = /(aria-label|title)="([A-Za-z][^"]*)"/g;
        let match;
        while ((match = re.exec(lines[i]))) {
            if (match[2] === 'English') continue;
            const context = lines.slice(Math.max(bodyStart, i - 3), i + 4).join(' ');
            if (!context.includes('data-i18n-' + match[1])) untranslated.push((i + 1) + ': ' + match[0]);
        }
    }
    assert.deepEqual(untranslated, [], 'English-only labels in markup must be translatable');
}

// Icon-only buttons (UI-14) must be named: an SVG has no text to fall back on.
{
    const unnamedIconButtons = lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => /<button/.test(line) && /<use href="#ot-i-/.test(line) && !/aria-label=|title=|id="publicDetailClose"/.test(line))
        .map(({ line, index }) => (index + 1) + ': ' + ((line.match(/id="[^"]+"/) || ['(no id)'])[0]));
    assert.deepEqual(unnamedIconButtons, [], 'icon-only buttons need an accessible name');
}

// Styling and click routing must not depend on localized title text.
assert.doesNotMatch(source, /button\[title[*]?="(删除角色卡|移除角色卡)"\]/);

// Public card detail is built at runtime; its labels must be translated on every open.
const detail = source.slice(source.indexOf('function showPublicCardDetail('), source.indexOf('function loadOrCreateChatForCharacter('));
assert.ok(detail.length > 0, 'Missing showPublicCardDetail');
assert.doesNotMatch(detail, />(标签|简介|导入并开始聊天)</, 'Card detail labels must not be hardcoded');
assert.match(detail, /t\('public_card_import_start'\)/);
assert.match(detail, /t\('card_library_tags'\)/);
assert.match(detail, /t\('card_library_description'\)/);
assert.doesNotMatch(detail, /publicDetailAuthor'\)\.innerHTML/, 'Author is card data and must be set as text');

// Library tabs expose tab semantics.
assert.match(source, /id="libraryTabs"[^>]*role="tablist"/);
for (const id of ['tabMy', 'tabPublic', 'tabContributors']) {
    assert.match(source, new RegExp(`id="${id}" type="button" role="tab" aria-selected="(true|false)"`));
}

console.log('i18n-labels: ok');

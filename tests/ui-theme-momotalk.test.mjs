/**
 * MomoTalk palette theme must inherit the new-light workspace and remount brand tokens.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

assert.match(source, /<option value="momotalk" data-i18n="settings_ui_theme_momotalk">/);
assert.match(source, /settings_ui_theme_momotalk: '桃信'/);
assert.match(source, /settings_ui_theme_momotalk: 'MomoTalk'/);
assert.match(source, /body\.theme-momotalk \{/);
assert.match(source, /--ot-brand:\s*#FB90A4;/);
assert.match(source, /--ot-bg:\s*#F7F9FB;/);
assert.match(source, /cached === 'momotalk'/);
assert.match(
    source,
    // UI-15 adds "system", which resolves to new-light / new-dark from the OS preference.
    /return \(theme === 'new-light' \|\| theme === 'new-dark' \|\| theme === 'classic' \|\| theme === 'momotalk' \|\| theme === 'system'\) \? theme : 'new-light';/
);
// UI-13: momotalk is a workspace + light theme; theme-new-light stays on it for card scripts.
assert.match(source, /document\.body\.classList\.remove\('theme-new-light', 'theme-new-dark', 'theme-momotalk', 'theme-workspace', 'theme-light', 'theme-dark'\)/);
assert.match(source, /document\.body\.classList\.add\('theme-workspace', 'theme-light', 'theme-new-light', 'theme-momotalk'\)/);
assert.match(source, /classList\.contains\('theme-momotalk'\) \? '#FB90A4' : '#D56C4E'/);
assert.match(source, /body\.theme-momotalk \.msg-user \.msg-bubble/);
assert.match(source, /body\.theme-new-light \{\s*[\s\S]*?--ot-brand:\s*#D56C4E;/);
assert.match(source, /\.composer-plus-menu-item \{[^}]*color:\s*var\(--ot-ink/);
assert.match(source, /body\.theme-workspace \.composer-plus-menu-item/);
assert.match(source, /\.world-book-move-btn \{[\s\S]*?color:\s*var\(--ot-ink-muted/);
assert.match(source, /body\.theme-workspace \.world-book-move-btn/);

assert.doesNotMatch(source, /--ot-banner:/, 'First palette version must not introduce a banner token');
assert.doesNotMatch(source, /id="libraryTopBar"/);
assert.doesNotMatch(
    source,
    /body\.theme-momotalk[\s\S]{0,400}--ot-success:\s*#FB90A4/,
    'Functional status colors must not be remapped onto brand pink'
);
assert.doesNotMatch(
    source,
    /body\.theme-momotalk[\s\S]{0,80}border-radius:\s*50%/,
    'Palette-only theme must not reshape chat chrome'
);

console.log('ui-theme-momotalk: static wiring assertions passed');

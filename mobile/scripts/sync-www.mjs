import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..', '..');
const webDir = join(scriptDir, '..', 'www');

// Default ON so public card library images work in the APK.
// Set INCLUDE_HAJIMIDES_CARDS=0 to skip large assets during shell-only builds.
const includeCards = process.env.INCLUDE_HAJIMIDES_CARDS !== '0';

rmSync(webDir, { recursive: true, force: true });
mkdirSync(webDir, { recursive: true });

for (const file of ['index.html', 'icon.png']) {
  const source = join(repoRoot, file);
  if (!existsSync(source)) {
    throw new Error(`Required web asset is missing: ${source}`);
  }
  cpSync(source, join(webDir, file));
}

const license = join(repoRoot, 'LICENSE');
if (existsSync(license)) {
  cpSync(license, join(webDir, 'LICENSE.txt'));
}

if (includeCards) {
  const cardsSrc = join(repoRoot, 'cards', 'Hajimides');
  if (!existsSync(cardsSrc)) {
    console.warn(`[sync:www] cards/Hajimides not found, skipping card assets`);
  } else {
    const cardsDst = join(webDir, 'cards', 'Hajimides');
    mkdirSync(join(webDir, 'cards'), { recursive: true });
    cpSync(cardsSrc, cardsDst, { recursive: true });
    console.log(`[sync:www] Copied cards/Hajimides (excluded cards/Contributors)`);
  }
} else {
  console.log('[sync:www] Skipping cards (INCLUDE_HAJIMIDES_CARDS=0)');
}

// Android shell bootstrap: transparent reverse proxy for all cross-origin HTTP(S).
const bootstrapSrc = join(scriptDir, 'ot-android-bootstrap.js');
if (!existsSync(bootstrapSrc)) {
  throw new Error(`Missing Android bootstrap: ${bootstrapSrc}`);
}
cpSync(bootstrapSrc, join(webDir, 'ot-android-bootstrap.js'));
console.log('[sync:www] Installed ot-android-bootstrap.js (auto reverse proxy)');

let html = readFileSync(join(webDir, 'index.html'), 'utf8');
if (!html.includes('ot-android-bootstrap.js')) {
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(
      /<head([^>]*)>/i,
      '<head$1>\n<script src="./ot-android-bootstrap.js"></script>',
    );
  } else {
    html = '<script src="./ot-android-bootstrap.js"></script>\n' + html;
  }
  writeFileSync(join(webDir, 'index.html'), html, 'utf8');
  console.log('[sync:www] Injected ot-android-bootstrap.js into index.html');
}

writeFileSync(
  join(webDir, 'BUILD_NOTICE.txt'),
  [
    'OpenTavern Android web assets',
    'Copyright (c) Hajimides - see LICENSE.txt',
    'Included: index.html, icon.png, cards/Hajimides/** (when enabled)',
    'Excluded: cards/Contributors/** and all non-runtime repository files.',
    'Transparent local reverse proxy: http://127.0.0.1:8787 (ot-android-bootstrap.js patches fetch/XHR)',
    '',
  ].join('\n'),
  'utf8',
);

console.log(`[sync:www] Web assets copied to ${webDir}`);

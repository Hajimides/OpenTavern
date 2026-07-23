import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..', '..');
const webDir = join(scriptDir, '..', 'www');

// Default ON so public card JSON library works offline in the APK.
// Set INCLUDE_HAJIMIDES_CARDS=0 to skip card assets during shell-only builds.
const includeCards = process.env.INCLUDE_HAJIMIDES_CARDS !== '0';
// Default OFF: do not pack preview images (png/jpg/...) into the APK.
// Set INCLUDE_CARD_IMAGES=1 to include sibling image files.
const includeCardImages = process.env.INCLUDE_CARD_IMAGES === '1';

const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.svg',
  '.avif',
]);

function copyTreeFiltered(srcDir, dstDir, { includeImages }) {
  mkdirSync(dstDir, { recursive: true });
  let copied = 0;
  let skippedImages = 0;
  let skippedOther = 0;

  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === '.' || name === '..') continue;
      // never ship completion reports / helper scripts
      if (name.endsWith('.md') || name.startsWith('_') || name.startsWith('.')) {
        skippedOther += 1;
        continue;
      }
      const srcPath = join(dir, name);
      const st = statSync(srcPath);
      const rel = relative(srcDir, srcPath);
      const dstPath = join(dstDir, rel);
      if (st.isDirectory()) {
        mkdirSync(dstPath, { recursive: true });
        walk(srcPath);
        continue;
      }
      const ext = extname(name).toLowerCase();
      if (IMAGE_EXTS.has(ext)) {
        if (!includeImages) {
          skippedImages += 1;
          continue;
        }
      } else if (ext !== '.json') {
        // Only ship character card JSON (+ optional images).
        skippedOther += 1;
        continue;
      }
      mkdirSync(dirname(dstPath), { recursive: true });
      cpSync(srcPath, dstPath);
      copied += 1;
    }
  };

  walk(srcDir);
  return { copied, skippedImages, skippedOther };
}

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
    const stats = copyTreeFiltered(cardsSrc, cardsDst, {
      includeImages: includeCardImages,
    });
    console.log(
      `[sync:www] Copied cards/Hajimides JSON` +
        (includeCardImages ? ' + images' : ' (images excluded)') +
        ` — files=${stats.copied}, skippedImages=${stats.skippedImages}, skippedOther=${stats.skippedOther}`,
    );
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
    'Included: index.html, icon.png, cards/Hajimides/**/*.json (when enabled)',
    includeCardImages
      ? 'Card images: included (INCLUDE_CARD_IMAGES=1)'
      : 'Card images: excluded by default; Android loads them from https://opentavern.pages.dev via __OT_CARD_ASSET_BASE__ (set INCLUDE_CARD_IMAGES=1 to pack png/jpg)',
    'Excluded: cards/Contributors/** and all non-runtime repository files.',
    'Transparent local reverse proxy: http://127.0.0.1:8787 (ot-android-bootstrap.js patches fetch/XHR)',
    '',
  ].join('\n'),
  'utf8',
);

console.log(`[sync:www] Web assets copied to ${webDir}`);

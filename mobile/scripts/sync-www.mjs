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
import { createHash } from 'node:crypto';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../../scripts/build-single-html.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = join(scriptDir, '..');
const repoRoot = join(scriptDir, '..', '..');
const webDir = join(scriptDir, '..', 'www');
const vendorDir = join(mobileRoot, 'vendor');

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

/** CDN scripts that must be local in the APK (China network / offline breaks layout). */
const VENDOR_SCRIPTS = [
  {
    file: 'tailwindcss.js',
    // Match any tailwind CDN script tag (Play CDN has no path suffix)
    pattern: /<script\s+src=["']https:\/\/cdn\.tailwindcss\.com[^"']*["']\s*><\/script>/i,
    localTag: '<script src="./vendor/tailwindcss.js"></script>',
  },
  {
    file: 'purify.min.js',
    pattern:
      /<script\s+src=["']https:\/\/cdn\.jsdelivr\.net\/npm\/dompurify@[^"']+["']\s*><\/script>/i,
    localTag: '<script src="./vendor/purify.min.js"></script>',
  },
  {
    file: 'marked.min.js',
    package: 'marked',
    version: '15.0.7',
    license: 'MIT',
    pattern:
      /<script\s+src=["']https:\/\/cdn\.jsdelivr\.net\/npm\/marked@15\.0\.7\/marked\.min\.js["']\s*><\/script>/i,
    localTag: '<script src="./vendor/marked.min.js"></script>',
  },
  {
    file: 'json5.min.js',
    package: 'json5',
    version: '2.2.3',
    license: 'MIT',
    pattern:
      /<script\s+src=["']https:\/\/cdn\.jsdelivr\.net\/npm\/json5@2\.2\.3\/dist\/index\.min\.js["']\s*><\/script>/i,
    localTag: '<script src="./vendor/json5.min.js"></script>',
  },
  {
    file: 'js-yaml.min.js',
    package: 'js-yaml',
    version: '4.1.0',
    license: 'MIT',
    pattern:
      /<script\s+src=["']https:\/\/cdn\.jsdelivr\.net\/npm\/js-yaml@4\.1\.0\/dist\/js-yaml\.min\.js["']\s*><\/script>/i,
    localTag: '<script src="./vendor/js-yaml.min.js"></script>',
  },
];
// L1 compat libraries are copied into the app but never loaded by the host
// page. The trusted loader verifies these exact bytes before inlining them in
// an opaque-origin, network-disabled card iframe.
const BUNDLED_COMPAT_SCRIPTS = [
  {
    file: 'lodash.min.js',
    package: 'lodash',
    version: '4.17.21',
    license: 'MIT',
    sha256: 'a9705dfc47c0763380d851ab1801be6f76019f6b67e40e9b873f8b4a0603f7a9',
  },
  {
    file: 'jquery.min.js',
    package: 'jquery',
    version: '3.7.1',
    license: 'MIT',
    sha256: 'fc9a93dd241f6b045cbff0481cf4e1901becd0e12fb45166a8f17f95823f0b1a',
  },
  // L2 host global for MagVarUpdate / ST-ecosystem roots (not used by L1-only cards).
  {
    file: 'vue.global.prod.js',
    package: 'vue',
    version: '3.5.13',
    license: 'MIT',
    sha256: 'c459ba7cc8db65c982589fa5d64c7ff478877e8e5b0fd75683207cec6a4e89e8',
  },
];
const BUNDLED_HOST_TOOLS = [
  {
    file: 'es-module-lexer.js',
    package: 'es-module-lexer',
    version: '1.7.0',
    license: 'MIT',
    sha256: '11c73b8379b531f2b77ffd89c75ca720ecf7059ab15bdc71da66ee22f3fc9ae7',
  },
];
const VENDOR_LICENSE_FILES = [
  'LICENSE.marked.txt',
  'LICENSE.json5.txt',
  'LICENSE.js-yaml.txt',
  'LICENSE.lodash.txt',
  'LICENSE.jquery.txt',
  'LICENSE.es-module-lexer.txt',
  'LICENSE.vue.txt',
];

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

function installVendorAssets() {
  if (!existsSync(vendorDir)) {
    throw new Error(
      `Missing mobile/vendor/ (expected offline Tailwind + DOMPurify). ` +
        `Place tailwindcss.js and purify.min.js under ${vendorDir}`,
    );
  }
  const outVendor = join(webDir, 'vendor');
  mkdirSync(outVendor, { recursive: true });
  const installed = [];
  for (const { file, package: packageName, version, license, sha256: expectedSha256 } of VENDOR_SCRIPTS.concat(BUNDLED_COMPAT_SCRIPTS, BUNDLED_HOST_TOOLS)) {
    const src = join(vendorDir, file);
    if (!existsSync(src)) {
      throw new Error(`Missing vendor script: ${src}`);
    }
    const st = statSync(src);
    if (st.size < 1000) {
      throw new Error(`Vendor script looks empty/corrupt: ${src} (${st.size} bytes)`);
    }
    cpSync(src, join(outVendor, file));
    const sha256 = createHash('sha256').update(readFileSync(src)).digest('hex');
    if (expectedSha256 && sha256 !== expectedSha256) {
      throw new Error(`Vendor digest mismatch for ${file}: expected ${expectedSha256}, got ${sha256}`);
    }
    installed.push(
      `${file} (${st.size} bytes; SHA-256 ${sha256}` +
        (packageName ? `; ${packageName}@${version}; ${license}` : '') +
        ')',
    );
  }
  for (const file of VENDOR_LICENSE_FILES) {
    const src = join(vendorDir, file);
    if (!existsSync(src)) throw new Error(`Missing vendor license: ${src}`);
    cpSync(src, join(outVendor, file));
  }
  console.log(`[sync:www] Bundled offline vendor scripts: ${installed.join(', ')}`);
  return installed;
}

/**
 * Rewrite CDN script tags → local vendor/ so the APK UI does not depend on
 * cdn.tailwindcss.com / jsdelivr (common failure mode in CN networks: unstyled
 * HTML, .hidden ignored, library+chat stacked, native file inputs visible).
 */
function rewriteCdnToLocal(html) {
  let out = html;
  const replaced = [];
  for (const { file, pattern, localTag } of VENDOR_SCRIPTS) {
    if (!pattern.test(out)) {
      throw new Error(
        `Could not find CDN script tag for ${file} in index.html — update VENDOR_SCRIPTS patterns.`,
      );
    }
    out = out.replace(pattern, localTag);
    replaced.push(file);
  }
  console.log(`[sync:www] Rewrote CDN → local vendor: ${replaced.join(', ')}`);
  return out;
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

// Offline CSS/JS required by the Android shell.
const vendorInstalled = installVendorAssets();

// Android shell bootstrap: transparent reverse proxy for all cross-origin HTTP(S).
const bootstrapSrc = join(scriptDir, 'ot-android-bootstrap.js');
if (!existsSync(bootstrapSrc)) {
  throw new Error(`Missing Android bootstrap: ${bootstrapSrc}`);
}
cpSync(bootstrapSrc, join(webDir, 'ot-android-bootstrap.js'));
console.log('[sync:www] Installed ot-android-bootstrap.js (auto reverse proxy)');

let html = readFileSync(join(webDir, 'index.html'), 'utf8');
html = rewriteCdnToLocal(html);

if (!html.includes('ot-android-bootstrap.js')) {
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(
      /<head([^>]*)>/i,
      '<head$1>\n<script src="./ot-android-bootstrap.js"></script>',
    );
  } else {
    html = '<script src="./ot-android-bootstrap.js"></script>\n' + html;
  }
  console.log('[sync:www] Injected ot-android-bootstrap.js into index.html');
}

writeFileSync(join(webDir, 'index.html'), html, 'utf8');

writeFileSync(
  join(webDir, 'BUILD_NOTICE.txt'),
  [
    'OpenTavern Android web assets',
    'Copyright (c) Hajimides - see LICENSE.txt',
    'Included: index.html, icon.png, cards/Hajimides/**/*.json (when enabled)',
    'Included: mobile/vendor JavaScript copied below (offline; fixed bytes)',
    `Included third-party licenses: ${VENDOR_LICENSE_FILES.join(', ')}`,
    includeCardImages
      ? 'Card images: included (INCLUDE_CARD_IMAGES=1)'
      : 'Card images: excluded by default; Android loads them from https://opentavern.pages.dev via __OT_CARD_ASSET_BASE__ (set INCLUDE_CARD_IMAGES=1 to pack png/jpg)',
    'Excluded: cards/Contributors/** and all non-runtime repository files.',
    'Transparent local reverse proxy: http://127.0.0.1:8787 (ot-android-bootstrap.js patches fetch/XHR)',
    `Vendor: ${vendorInstalled.join('; ')}`,
    '',
  ].join('\n'),
  'utf8',
);

console.log(`[sync:www] Web assets copied to ${webDir}`);

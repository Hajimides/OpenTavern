import {
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, '..', '..');
const webDir = join(scriptDir, '..', 'www');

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

writeFileSync(
  join(webDir, 'BUILD_NOTICE.txt'),
  [
    'OpenTavern Android web assets',
    'Copyright (c) Hajimides - see LICENSE.txt',
    'Excluded: cards/Contributors/** and all non-runtime repository files.',
    '',
  ].join('\n'),
  'utf8',
);

console.log(`[sync:www] Web assets copied to ${webDir}`);

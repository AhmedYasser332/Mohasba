import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sourceDir = path.join(rootDir, 'public', 'sounds', 'natural');
const targetDir = path.join(
  rootDir,
  'android',
  'app',
  'src',
  'main',
  'res',
  'raw',
);

const REQUIRED_SOUND_IDS = [
  'cave_drops',
  'desert_breeze',
  'gentle_breeze',
  'mountain_stream',
  'ocean_wave',
  'paper_rustle',
  'pebble_tap',
  'rain_leaves',
  'rain_pulse',
  'rain_window',
  'soft_wood',
  'water_drop',
];

if (!existsSync(sourceDir)) {
  console.error(`Source sounds directory not found: ${sourceDir}`);
  process.exit(1);
}

mkdirSync(targetDir, { recursive: true });

const expectedFiles = new Set(
  REQUIRED_SOUND_IDS.map((id) => `mohasba_sound_${id}.wav`),
);

// Remove stale mohasba_sound_* files that are no longer in the catalog
for (const entry of readdirSync(targetDir)) {
  if (entry.startsWith('mohasba_sound_') && !expectedFiles.has(entry)) {
    unlinkSync(path.join(targetDir, entry));
  }
}

for (const id of REQUIRED_SOUND_IDS) {
  const src = path.join(sourceDir, `${id}.wav`);
  if (!existsSync(src)) {
    console.error(`Missing required non-musical natural sound: ${src}`);
    process.exit(1);
  }
  const dest = path.join(targetDir, `mohasba_sound_${id}.wav`);
  copyFileSync(src, dest);
}

console.log(
  `Synced ${REQUIRED_SOUND_IDS.length} non-musical natural sounds to ${targetDir}`,
);

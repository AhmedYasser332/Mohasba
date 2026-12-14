import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sourceIcon = path.join(rootDir, 'public', 'icons', 'icon-512.png');
const outputDir = path.join(rootDir, 'src-tauri', 'icons');

if (!existsSync(sourceIcon)) {
  console.error(`Source icon not found: ${sourceIcon}`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
execFileSync(npxCmd, ['tauri', 'icon', sourceIcon, '-o', outputDir], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

const requiredFiles = [
  '32x32.png',
  '128x128.png',
  '128x128@2x.png',
  'icon.ico',
  'icon.icns',
  'icon.png',
];

for (const file of requiredFiles) {
  const fullPath = path.join(outputDir, file);
  if (!existsSync(fullPath)) {
    console.error(`Expected generated icon missing: ${fullPath}`);
    process.exit(1);
  }
}

console.log(`Generated Tauri icons successfully in ${outputDir}`);

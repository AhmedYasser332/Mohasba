import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const buildIdPath = path.join(rootDir, '.next', 'BUILD_ID');
const nextStaticDir = path.join(rootDir, '.next', 'static');
const publicIconsDir = path.join(rootDir, 'public', 'icons');
const outputPath = path.join(rootDir, 'public', 'sw-manifest.json');
const swTemplatePath = path.join(rootDir, 'scripts', 'sw.template.js');
const swOutputPath = path.join(rootDir, 'public', 'sw.js');

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function walkFiles(baseDir, urlPrefix) {
  if (!fs.existsSync(baseDir)) {
    return [];
  }
  const results = [];
  const stack = [baseDir];

  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (
        entry.name === '.DS_Store' ||
        entry.name === 'Thumbs.db' ||
        entry.name.endsWith('.map')
      ) {
        continue;
      }
      const rel = toPosix(path.relative(baseDir, fullPath));
      results.push(`${urlPrefix}/${rel}`);
    }
  }

  return results;
}

if (!fs.existsSync(buildIdPath)) {
  throw new Error(`Missing ${buildIdPath}. Run "next build" first.`);
}

const buildId = fs.readFileSync(buildIdPath, 'utf8').trim();
if (!buildId) {
  throw new Error('Empty .next/BUILD_ID.');
}

const nextStaticAssets = walkFiles(nextStaticDir, '/_next/static');
const hasPreloadedWoff2 = nextStaticAssets.some(
  (url) => url.endsWith('.woff2') && url.includes('.p.'),
);
// Exclude unused non-preloaded font subsets (e.g. Vietnamese / Latin-ext) when Next.js
// emits `.p.` preloaded Arabic/Latin woff2 files so SW install downloads less data.
const filteredNextStaticAssets = hasPreloadedWoff2
  ? nextStaticAssets.filter(
      (url) => !url.endsWith('.woff2') || url.includes('.p.'),
    )
  : nextStaticAssets;

const assets = Array.from(
  new Set([
    '/',
    '/privacy',
    '/terms',
    '/manifest.webmanifest',
    ...filteredNextStaticAssets,
    ...walkFiles(publicIconsDir, '/icons'),
  ]),
).sort();

const manifest = {
  buildId,
  assets,
};

fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

if (fs.existsSync(swTemplatePath)) {
  const swTemplate = fs.readFileSync(swTemplatePath, 'utf8');
  const stampedSw = swTemplate.replace('__MOHASBA_BUILD_ID__', buildId);
  fs.writeFileSync(swOutputPath, stampedSw, 'utf8');
}

console.log(
  `Generated public/sw-manifest.json & stamped public/sw.js (buildId=${buildId}, assets=${assets.length})`,
);

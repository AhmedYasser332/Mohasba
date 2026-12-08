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
const nextStaticSet = new Set(nextStaticAssets);
const hasPreloadedWoff2 = nextStaticAssets.some(
  (url) => url.endsWith('.woff2') && url.includes('.p.'),
);

// Extract strictly the core app-shell assets required to boot `/`, `/privacy`, and `/terms`
// offline so SW `install` stays lightweight & reliable on Slow 3G (lazy route/settings chunks
// are cached at runtime on first use via CacheFirst + runtime put in sw.template.js).
const coreNextAssets = new Set();

const buildManifestPath = path.join(rootDir, '.next', 'build-manifest.json');
if (fs.existsSync(buildManifestPath)) {
  try {
    const buildManifest = JSON.parse(fs.readFileSync(buildManifestPath, 'utf8'));
    for (const rel of [
      ...(Array.isArray(buildManifest.polyfillFiles) ? buildManifest.polyfillFiles : []),
      ...(Array.isArray(buildManifest.rootMainFiles) ? buildManifest.rootMainFiles : []),
    ]) {
      const url = `/_next/${String(rel).replace(/^\/+/, '')}`;
      if (nextStaticSet.has(url)) {
        coreNextAssets.add(url);
      }
    }
  } catch {
    // fallback handled below
  }
}

for (const htmlRel of [
  path.join('.next', 'server', 'app', 'index.html'),
  path.join('.next', 'server', 'app', 'privacy.html'),
  path.join('.next', 'server', 'app', 'terms.html'),
]) {
  const htmlPath = path.join(rootDir, htmlRel);
  if (!fs.existsSync(htmlPath)) continue;
  const html = fs.readFileSync(htmlPath, 'utf8');
  const matches = html.match(/\/_next\/static\/[^"'\s<>\\]+/g) ?? [];
  for (const rawUrl of matches) {
    const cleanUrl = rawUrl.split('?')[0];
    if (nextStaticSet.has(cleanUrl)) {
      coreNextAssets.add(cleanUrl);
    }
  }
}

// Always include preloaded Arabic/Latin font subsets
for (const asset of nextStaticAssets) {
  if (asset.endsWith('.woff2') && (!hasPreloadedWoff2 || asset.includes('.p.'))) {
    coreNextAssets.add(asset);
  }
}

// Safety fallback: if HTML extraction yielded nothing (unexpected Next.js output structure),
// fall back to all filtered static assets rather than shipping an empty shell cache.
const selectedCoreStaticAssets =
  coreNextAssets.size > 0
    ? Array.from(coreNextAssets)
    : hasPreloadedWoff2
      ? nextStaticAssets.filter(
          (url) => !url.endsWith('.woff2') || url.includes('.p.'),
        )
      : nextStaticAssets;

const allPublicIcons = walkFiles(publicIconsDir, '/icons');
const coreIcons = allPublicIcons.filter((iconUrl) =>
  [
    '/icons/icon-192.png',
    '/icons/badge-96.png',
    '/icons/apple-touch-icon.png',
  ].includes(iconUrl),
);

const assets = Array.from(
  new Set([
    '/',
    '/privacy',
    '/terms',
    '/manifest.webmanifest',
    ...selectedCoreStaticAssets,
    ...(coreIcons.length > 0 ? coreIcons : allPublicIcons),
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

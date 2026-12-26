#!/usr/bin/env node
/**
 * Reads structured Markdown release notes from `docs/releases/<tag>.md`.
 * Usage: node scripts/get-release-notes.mjs v2.6.1
 * Exits non-zero if the tag is invalid or the release notes file is missing/empty.
 */
import fs from 'node:fs';
import path from 'node:path';

const rawTag = (process.argv[2] || '').trim();
if (!/^v\d+\.\d+\.\d+$/.test(rawTag)) {
  console.error(`ERROR: Invalid release tag "${rawTag}". Expected format vX.Y.Z.`);
  process.exit(1);
}

const filePath = path.resolve(process.cwd(), 'docs', 'releases', `${rawTag}.md`);
if (!fs.existsSync(filePath)) {
  console.error(`ERROR: Missing release notes file: ${filePath}`);
  process.exit(1);
}

const content = fs.readFileSync(filePath, 'utf8').trim();
if (content.length < 40) {
  console.error(`ERROR: Release notes file is too short/empty: ${filePath}`);
  process.exit(1);
}

process.stdout.write(`${content}\n`);

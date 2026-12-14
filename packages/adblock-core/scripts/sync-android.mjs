#!/usr/bin/env node
/**
 * Copy the built adblock bundle into the Android app:
 *   dist/bundle/ruleset.v1.json      -> apps/android/app/src/main/assets/adblock/ruleset.v1.json
 *   dist/bundle/seed-domains.txt     -> apps/android/app/src/main/assets/adblock/seed-domains.txt
 *   dist/bundle/injectables/*.js     -> apps/android/app/src/main/assets/adblock/injectables/
 *   test/vectors/*.json              -> apps/android/app/src/test/resources/vectors/
 *
 * Usage: node packages/adblock-core/scripts/sync-android.mjs [--bundle <dir>] [--android <dir>] [--strict]
 * Run `npm run build:rules` first. Exits 0 (with a notice) when apps/android does not exist,
 * unless --strict is passed.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const repoRoot = resolve(pkgRoot, '..', '..');

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? resolve(argv[i + 1]) : fallback;
};
const strict = argv.includes('--strict');
const bundleDir = opt('--bundle', join(pkgRoot, 'dist', 'bundle'));
const androidRoot = opt('--android', join(repoRoot, 'apps', 'android'));
const vectorsDir = join(pkgRoot, 'test', 'vectors');

function fail(msg) {
  console.error(`[sync-android] ${msg}`);
  process.exit(1);
}

if (!existsSync(androidRoot)) {
  const msg = `Android app not found at ${androidRoot}; nothing to sync.`;
  if (strict) fail(msg);
  console.log(`[sync-android] ${msg}`);
  process.exit(0);
}

const ruleset = join(bundleDir, 'ruleset.v1.json');
if (!existsSync(ruleset)) fail(`${ruleset} missing — run "npm run build:rules" (or build:bundle) first.`);

const assetsDir = join(androidRoot, 'app', 'src', 'main', 'assets', 'adblock');
const testResDir = join(androidRoot, 'app', 'src', 'test', 'resources', 'vectors');
const copied = [];

function copy(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  copied.push(`${dest} (${statSync(dest).size} bytes)`);
}

copy(ruleset, join(assetsDir, 'ruleset.v1.json'));
const seedDomains = existsSync(join(bundleDir, 'seed-domains.txt')) ? join(bundleDir, 'seed-domains.txt') : join(pkgRoot, 'seed', 'seed-domains.txt');
copy(seedDomains, join(assetsDir, 'seed-domains.txt'));

const injDir = existsSync(join(bundleDir, 'injectables')) ? join(bundleDir, 'injectables') : join(pkgRoot, 'injectables');
for (const f of readdirSync(injDir).filter((n) => n.endsWith('.js')).sort()) copy(join(injDir, f), join(assetsDir, 'injectables', f));

for (const f of readdirSync(vectorsDir).filter((n) => n.endsWith('.json')).sort()) copy(join(vectorsDir, f), join(testResDir, f));

console.log(`[sync-android] copied ${copied.length} files:\n  ${copied.join('\n  ')}`);

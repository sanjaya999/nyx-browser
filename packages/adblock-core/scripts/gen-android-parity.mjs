#!/usr/bin/env node
/**
 * Generate Kotlin<->TypeScript parity vectors for the Android matcher.
 *
 * Runs the reference matcher (dist/match-android.js) over a URL corpus against
 * the *built* ruleset and writes the expected decisions to
 *   apps/android/app/src/test/resources/vectors/android-parity.json
 * The Android unit test `AdBlockParityTest` replays them through AdBlockEngine
 * using the same bundled asset and fails on any divergence.
 *
 * Usage: node packages/adblock-core/scripts/gen-android-parity.mjs   (after build + build:bundle)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const rulesetPath = join(pkgRoot, 'dist', 'bundle', 'ruleset.v1.json');
const outPath = join(repoRoot, 'apps', 'android', 'app', 'src', 'test', 'resources', 'vectors', 'android-parity.json');

if (!existsSync(rulesetPath)) {
  console.error(`[parity] ${rulesetPath} missing — run build:rules first.`);
  process.exit(1);
}
const { createAndroidMatcher } = await import(pathToFileURL(join(pkgRoot, 'dist', 'match-android.js')).href);
const ruleset = JSON.parse(readFileSync(rulesetPath, 'utf8'));
const matcher = createAndroidMatcher(ruleset);

const cases = [];
const add = (url, sourceUrl, type, name) => cases.push({ name: name ?? url, url, sourceUrl, type });

// 1. Hand-written vectors.
const vectors = JSON.parse(readFileSync(join(pkgRoot, 'test', 'vectors', 'adblock-match.json'), 'utf8'));
for (const c of vectors.cases) add(c.url, c.sourceUrl ?? null, c.type ?? 'other', c.name);

// 2. Ad / tracker / telemetry hosts probed by public adblock tests (fetch HEAD, no-cors).
const testHosts = JSON.parse(readFileSync(join(pkgRoot, 'test', 'vectors', 'adblock-test-hosts.json'), 'utf8'));
for (const h of testHosts.hosts) add(`https://${h}/fakepage.html`, 'https://adblock.turtlecute.org/', 'xmlhttprequest', `host ${h}`);

// 3. Everyday first/third-party URLs that must keep working.
const page = 'https://news.example.com/article';
for (const [u, t] of [
  ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'subdocument'],
  ['https://rr3---sn-ab5l6nzy.googlevideo.com/videoplayback?expire=1', 'media'],
  ['https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', 'image'],
  ['https://fonts.googleapis.com/css2?family=Inter', 'stylesheet'],
  ['https://fonts.gstatic.com/s/inter/v12/a.woff2', 'font'],
  ['https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'script'],
  ['https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js', 'script'],
  ['https://www.google.com/recaptcha/api.js', 'script'],
  ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'script'],
  ['https://api.github.com/repos/x/y', 'xmlhttprequest'],
  ['https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg', 'image'],
  ['https://news.example.com/static/app.js', 'script'],
  ['https://news.example.com/ads/banner.js', 'script'],
  ['https://news.example.com/advertisement.gif', 'image'],
  ['https://example.org/pagead/show_ads.js', 'script'],
]) add(u, page, t);

// 4. One synthetic URL per block rule shape (sampled deterministically) to exercise ||, ^, *, |.
let i = 0;
for (const r of ruleset.urlRules) {
  if (i++ % 23 !== 0) continue;
  let p = r.pattern;
  if (!p) continue;
  let url = p.startsWith('||') ? 'https://' + p.slice(2) : p.startsWith('|') ? p.slice(1) : 'https://cdn.sample-host.net/x' + p;
  url = url.replace(/\|$/, '').replace(/\^/g, '/').replace(/\*/g, 'abc');
  if (!/^(https?|wss?):\/\/[a-z0-9.-]+/.test(url)) continue;
  const src = r.domains[0] && !r.domains[0].endsWith('.*') ? `https://www.${r.domains[0]}/` : page;
  add(url, src, r.resourceTypes[0] ?? 'other', `rule ${r.isException ? '@@' : ''}${p}`);
}

const out = cases.map((c) => ({ ...c, expectBlocked: matcher.match({ url: c.url, sourceUrl: c.sourceUrl, type: c.type }).blocked }));
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify({ generatedFrom: ruleset.generatedAt, cases: out }, null, 0));
const blocked = out.filter((c) => c.expectBlocked).length;
const hostCases = out.filter((c) => c.name.startsWith('host '));
console.log(`[parity] ${out.length} cases (${blocked} blocked) -> ${outPath}`);
console.log(`[parity] adblock-test hosts blocked by reference: ${hostCases.filter((c) => c.expectBlocked).length}/${hostCases.length}`);

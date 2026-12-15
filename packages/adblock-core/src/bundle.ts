import * as fs from 'node:fs';
import * as path from 'node:path';
import { compileAndroid } from './compile-android';
import { compileDesktop } from './compile-desktop';
import { loadRuleConfigs, RULE_CONFIG_FILES } from './config';
import { fetchAllLists, readSeedDomains, sha256, type FetchAllOptions, type FetchedList } from './fetch';
import { INJECTABLES } from './injectables';
import {
  ANDROID_ASSETS_DIR,
  DEFAULT_BUNDLE_DIR,
  DESKTOP_FILTERS_DIR,
  INJECTABLES_DIR,
  REPO_ROOT,
  RULES_DIR,
  SEED_DIR,
  readGhosteryVersion,
  readPackageVersion,
} from './paths';
import { preprocess } from './preprocess';
import { getSource } from './sources';
import type { BundleManifest, FilterMode, FilterTarget } from './types';

export interface BuildBundleOptions {
  /** Output directory (default `dist/bundle`). */
  outDir?: string;
  /** Copy outputs into apps/desktop and apps/android when they exist (default true). */
  sync?: boolean;
  /** Override `NYX_FILTERS`. */
  mode?: FilterMode;
  /** Monorepo root used for syncing (default: two levels above the package). */
  repoRoot?: string;
  fetch?: Omit<FetchAllOptions, 'mode'>;
  generatedAt?: string;
  log?: (msg: string) => void;
}

export interface BuildBundleResult {
  outDir: string;
  manifest: BundleManifest;
  syncedTo: string[];
}

/** Preprocess + concatenate lists applicable to a target (deterministic order). */
export function buildTargetText(lists: readonly FetchedList[], target: FilterTarget): string {
  const parts: string[] = [];
  for (const l of lists) {
    const src = getSource(l.id);
    if (src && !src.targets.includes(target)) continue;
    parts.push(`! ---- ${l.id} ----`);
    parts.push(preprocess(l.text, target));
  }
  return parts.join('\n');
}

function resolveGeneratedAt(explicit?: string): string {
  if (explicit) return explicit;
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch && /^\d+$/.test(epoch)) return new Date(Number(epoch) * 1000).toISOString();
  return new Date().toISOString();
}

function writeFile(root: string, rel: string, data: string | Uint8Array, files: BundleManifest['files']): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
  const bytes = typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : data.byteLength;
  files[rel.split(path.sep).join('/')] = { bytes, sha256: sha256(data) };
}

function copyInto(srcRoot: string, rels: string[], destRoot: string): void {
  for (const rel of rels) {
    const dest = path.join(destRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(srcRoot, rel), dest);
  }
}

/**
 * Build `dist/bundle/`:
 *   manifest.json, desktop-ghostery.bin, ruleset.v1.json, seed-domains.txt,
 *   rules/*.json, injectables/*.js
 * and sync to apps/desktop/resources/filters/ and
 * apps/android/app/src/main/assets/adblock/ when those apps exist.
 */
export async function buildBundle(options: BuildBundleOptions = {}): Promise<BuildBundleResult> {
  const log = options.log ?? (() => undefined);
  const outDir = path.resolve(options.outDir ?? DEFAULT_BUNDLE_DIR);
  const generatedAt = resolveGeneratedAt(options.generatedAt);
  const configs = loadRuleConfigs();

  const fetched = await fetchAllLists({ ...(options.fetch ?? {}), mode: options.mode, log });
  for (const f of fetched.failures) log(`WARN source ${f.id} unavailable${f.required ? ' (required)' : ''}: ${f.error}`);

  const desktopText = buildTargetText(fetched.lists, 'desktop');
  const androidText = buildTargetText(fetched.lists, 'android');

  log('compiling desktop engine (@ghostery/adblocker)…');
  const desktop = compileDesktop(desktopText, { resources: fetched.resources?.text ?? null, resourcesChecksum: fetched.resources?.sha256 });

  log('compiling Android ruleset…');
  const android = compileAndroid(androidText, {
    ...configs,
    degraded: fetched.degraded,
    generatedAt,
    extraBlockedDomains: readSeedDomains(),
  });

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const files: BundleManifest['files'] = {};

  writeFile(outDir, 'desktop-ghostery.bin', desktop.buffer, files);
  // Compact JSON (no indentation): smaller APK asset and lower peak memory when Android parses it.
  writeFile(outDir, 'ruleset.v1.json', android.json, files);
  writeFile(outDir, 'seed-domains.txt', fs.readFileSync(path.join(SEED_DIR, 'seed-domains.txt'), 'utf8'), files);
  for (const name of RULE_CONFIG_FILES) {
    writeFile(outDir, path.join('rules', name), fs.readFileSync(path.join(RULES_DIR, name), 'utf8'), files);
  }
  for (const inj of INJECTABLES) {
    writeFile(outDir, path.join('injectables', inj.file), fs.readFileSync(path.join(INJECTABLES_DIR, inj.file), 'utf8'), files);
  }

  const r = android.ruleset;
  const manifest: BundleManifest = {
    schemaVersion: 1,
    name: 'nyx-adblock-bundle',
    coreVersion: readPackageVersion(),
    generatedAt,
    mode: fetched.mode,
    degraded: fetched.degraded,
    engine: { name: '@ghostery/adblocker', version: readGhosteryVersion(), resources: desktop.stats.resources },
    sources: [...fetched.lists, ...(fetched.resources ? [fetched.resources] : [])].map((l) => ({
      id: l.id,
      name: l.name,
      url: l.url,
      origin: l.origin,
      ok: l.ok,
      bytes: l.bytes,
      sha256: l.sha256,
    })),
    files,
    stats: {
      desktop: { inputLines: desktop.stats.inputLines, droppedByGuard: desktop.stats.droppedByGuard, bytes: desktop.stats.bytes },
      android: {
        blockedDomains: r.blockedDomains.length,
        exceptionDomains: r.exceptionDomains.length,
        urlRules: r.urlRules.length,
        cosmeticGlobal: r.cosmeticGlobal.length,
        cosmeticDomains: Object.keys(r.cosmeticByDomain).length,
        scriptletDomains: Object.keys(r.scriptletsByDomain).length,
        bytes: android.stats.bytes,
      },
    },
  };
  for (const f of fetched.failures) {
    manifest.sources.push({ id: f.id, name: getSource(f.id)?.name ?? f.id, url: null, origin: 'remote', ok: false, bytes: 0, sha256: '', error: f.error });
  }
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(outDir, 'manifest.json'), manifestJson);

  const syncedTo: string[] = [];
  if (options.sync ?? true) {
    const repoRoot = options.repoRoot ?? REPO_ROOT;
    const desktopApp = path.join(repoRoot, 'apps', 'desktop');
    const androidApp = path.join(repoRoot, 'apps', 'android');
    const injectableRels = INJECTABLES.map((i) => path.join('injectables', i.file));
    if (fs.existsSync(desktopApp)) {
      const dest = path.join(repoRoot, path.relative(REPO_ROOT, DESKTOP_FILTERS_DIR));
      copyInto(outDir, ['desktop-ghostery.bin', 'manifest.json', ...RULE_CONFIG_FILES.map((n) => path.join('rules', n)), ...injectableRels], dest);
      syncedTo.push(dest);
      log(`synced desktop filters -> ${dest}`);
    }
    if (fs.existsSync(androidApp)) {
      const dest = path.join(repoRoot, path.relative(REPO_ROOT, ANDROID_ASSETS_DIR));
      copyInto(outDir, ['ruleset.v1.json', 'seed-domains.txt', ...injectableRels], dest);
      syncedTo.push(dest);
      log(`synced Android assets -> ${dest}`);
    }
  }

  return { outDir, manifest, syncedTo };
}

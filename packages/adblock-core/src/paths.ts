import * as fs from 'node:fs';
import * as path from 'node:path';

const PACKAGE_NAME = '@nyx/adblock-core';

function isPackageRoot(dir: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string };
    return pkg.name === PACKAGE_NAME;
  } catch {
    return false;
  }
}

function resolvePackageRoot(): string {
  // `src/` (vitest) and `dist/` (compiled CommonJS) both live one level below the root.
  if (typeof __dirname === 'string') {
    const candidate = path.resolve(__dirname, '..');
    if (isPackageRoot(candidate)) return candidate;
  }
  // Fallback for runtimes without __dirname: walk up from the working directory.
  let dir = process.cwd();
  for (;;) {
    if (isPackageRoot(dir)) return dir;
    const nested = path.join(dir, 'packages', 'adblock-core');
    if (isPackageRoot(nested)) return nested;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`Cannot locate the ${PACKAGE_NAME} package root`);
}

/** Package root (`packages/adblock-core`). */
export const PACKAGE_ROOT: string = resolvePackageRoot();

/** Monorepo root (`packages/adblock-core/../..`). */
export const REPO_ROOT: string = path.resolve(PACKAGE_ROOT, '..', '..');

export const RULES_DIR: string = path.join(PACKAGE_ROOT, 'rules');
export const SEED_DIR: string = path.join(PACKAGE_ROOT, 'seed');
export const INJECTABLES_DIR: string = path.join(PACKAGE_ROOT, 'injectables');
export const VECTORS_DIR: string = path.join(PACKAGE_ROOT, 'test', 'vectors');
export const DEFAULT_BUNDLE_DIR: string = path.join(PACKAGE_ROOT, 'dist', 'bundle');

export const DESKTOP_FILTERS_DIR: string = path.join(REPO_ROOT, 'apps', 'desktop', 'resources', 'filters');
export const ANDROID_ASSETS_DIR: string = path.join(REPO_ROOT, 'apps', 'android', 'app', 'src', 'main', 'assets', 'adblock');

export function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Version of the installed @ghostery/adblocker (the desktop .bin is only loadable by the same version). */
export function readGhosteryVersion(): string {
  try {
    const pkgPath = require.resolve('@ghostery/adblocker/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return '2.20.3';
  }
}

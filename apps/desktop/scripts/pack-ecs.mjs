import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const require = createRequire(import.meta.url);

export const ECS_VERSION = '45.5.0';
export const ECS_TAG = `v${ECS_VERSION}+wvcus`;

export const ECS_ASSETS = {
  linux: {
    platform: 'linux',
    sha256: 'e935b347a661ad4f12714fae91bdc63d3be650bc2742d20485114f13a600914f',
    builderArgs: ['--linux', 'AppImage', 'deb', '--x64', '--publish', 'never'],
  },
  win: {
    platform: 'win32',
    sha256: '395da63f026e8327dee5dde28f493290ffd8ef6fa7b428dc46fbcd5ab9913dc5',
    builderArgs: ['--win', 'nsis', 'portable', '--x64', '--publish', 'never'],
  },
};

function cacheDir() {
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(base, 'electron', 'Cache', 'ecs');
  }
  return join(homedir(), '.cache', 'electron', 'ecs');
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

async function downloadFile(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const tmp = `${dest}.part`;
  mkdirSync(dirname(dest), { recursive: true });
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  renameSync(tmp, dest);
}

async function ensureEcsZip(target) {
  const asset = ECS_ASSETS[target];
  if (!asset) {
    throw new Error(`Unknown pack target "${target}". Expected "linux" or "win".`);
  }
  const fileName = `electron-${ECS_TAG}-${asset.platform}-x64.zip`;
  const zipPath = join(cacheDir(), fileName);
  const url = `https://github.com/castlabs/electron-releases/releases/download/${encodeURIComponent(ECS_TAG)}/${encodeURIComponent(fileName)}`;

  if (existsSync(zipPath)) {
    if (sha256File(zipPath) === asset.sha256) {
      console.info(`[widevine] Using cached castLabs ECS ${ECS_TAG} (${asset.platform}-x64)`);
      return zipPath;
    }
    console.warn(`[widevine] Cached ECS archive checksum mismatch; re-downloading ${fileName}`);
    unlinkSync(zipPath);
  }

  console.info(`[widevine] Downloading castLabs ECS ${ECS_TAG} (${asset.platform}-x64)...`);
  await downloadFile(url, zipPath);
  const actual = sha256File(zipPath);
  if (actual !== asset.sha256) {
    unlinkSync(zipPath);
    throw new Error(`SHA256 mismatch for ${fileName}: expected ${asset.sha256}, got ${actual}`);
  }
  console.info(`[widevine] Verified castLabs ECS SHA256 (${actual.slice(0, 12)}…)`);
  return zipPath;
}

async function main() {
  const [target, ...extraArgs] = process.argv.slice(2);
  if (!target || !ECS_ASSETS[target]) {
    console.error('Usage: node scripts/pack-ecs.mjs <linux|win> [extra electron-builder args...]');
    process.exit(1);
  }
  const zipPath = await ensureEcsZip(target);
  const args = [
    ...(extraArgs.length ? extraArgs : ECS_ASSETS[target].builderArgs),
    `-c.electronDist=${zipPath}`,
    `-c.electronVersion=${ECS_VERSION}`,
  ];
  const cli = require.resolve('electron-builder/cli.js');
  const result = spawnSync(process.execPath, [cli, ...args], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' },
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('pack-ecs.mjs')) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

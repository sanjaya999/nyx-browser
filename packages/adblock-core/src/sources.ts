import type { FilterTarget } from './types';

export type FilterSourceKind = 'abp' | 'hosts' | 'domains' | 'resources';

export interface FilterSource {
  id: string;
  name: string;
  /** Primary URL first, then mirrors (tried in order). Empty for local lists. */
  urls: string[];
  /** Local file relative to the package root (used instead of `urls`). */
  localPath?: string;
  kind: FilterSourceKind;
  targets: FilterTarget[];
  /** A failure of a required list marks the build `degraded` and pulls in the seed list. */
  required: boolean;
  /** Minimum plausible size in bytes; smaller responses are rejected as truncated / error pages. */
  minBytes: number;
  /** Lower number = higher priority when the Android compiler has to truncate. */
  priority: number;
}

const UBO_GH = 'https://ublockorigin.github.io/uAssets';
const UBO_PAGES = 'https://ublockorigin.pages.dev';
const UBO_JSD = 'https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssetsCDN@main';
const UBO_RAW = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master';
const GHOSTERY_ASSETS = 'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets';

function ubo(id: string, name: string, file: string, required: boolean, minBytes: number, priority: number): FilterSource {
  return {
    id,
    name,
    urls: [
      `${UBO_GH}/filters/${file}`,
      `${UBO_PAGES}/filters/${file}`,
      `${UBO_JSD}/filters/${file}`,
      `${UBO_RAW}/filters/${file}`,
      `${GHOSTERY_ASSETS}/ublock-origin/${file}`,
    ],
    kind: 'abp',
    targets: ['desktop', 'android'],
    required,
    minBytes,
    priority,
  };
}

/**
 * Upstream filter list registry. Order matters: it is the concatenation order
 * and the Android truncation priority (Nyx custom rules always win).
 */
export const FILTER_SOURCES: readonly FilterSource[] = Object.freeze([
  {
    id: 'nyx-custom',
    name: 'Nyx Browser custom rules',
    urls: [],
    localPath: 'rules/nyx-custom.txt',
    kind: 'abp',
    targets: ['desktop', 'android'],
    required: true,
    minBytes: 100,
    priority: 0,
  },
  ubo('ubo-filters', 'uBlock filters', 'filters.txt', true, 50_000, 10),
  ubo('ubo-quick-fixes', 'uBlock filters – Quick fixes', 'quick-fixes.txt', false, 500, 11),
  ubo('ubo-unbreak', 'uBlock filters – Unbreak', 'unbreak.txt', false, 5_000, 12),
  ubo('ubo-privacy', 'uBlock filters – Privacy', 'privacy.txt', false, 5_000, 13),
  ubo('ubo-badware', 'uBlock filters – Badware risks', 'badware.txt', false, 5_000, 14),
  {
    id: 'easylist',
    name: 'EasyList',
    urls: [
      'https://easylist.to/easylist/easylist.txt',
      `${UBO_GH}/thirdparties/easylist.txt`,
      `${UBO_PAGES}/thirdparties/easylist.txt`,
      `${UBO_JSD}/thirdparties/easylist.txt`,
      'https://easylist-downloads.adblockplus.org/easylist.txt',
      `${GHOSTERY_ASSETS}/easylist/easylist.txt`,
    ],
    kind: 'abp',
    targets: ['desktop', 'android'],
    required: true,
    minBytes: 200_000,
    priority: 20,
  },
  {
    id: 'easyprivacy',
    name: 'EasyPrivacy',
    urls: [
      'https://easylist.to/easylist/easyprivacy.txt',
      `${UBO_GH}/thirdparties/easyprivacy.txt`,
      `${UBO_PAGES}/thirdparties/easyprivacy.txt`,
      `${UBO_JSD}/thirdparties/easyprivacy.txt`,
      'https://easylist-downloads.adblockplus.org/easyprivacy.txt',
      `${GHOSTERY_ASSETS}/easylist/easyprivacy.txt`,
    ],
    kind: 'abp',
    targets: ['desktop', 'android'],
    required: true,
    minBytes: 100_000,
    priority: 21,
  },
  {
    id: 'peter-lowe',
    name: "Peter Lowe's Ad and tracking server list",
    urls: [
      'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=1&mimetype=plaintext',
      `${UBO_GH}/thirdparties/pgl.yoyo.org/as/serverlist`,
      `${UBO_PAGES}/thirdparties/pgl.yoyo.org/as/serverlist`,
      `${GHOSTERY_ASSETS}/peter-lowe/serverlist.txt`,
    ],
    kind: 'abp',
    targets: ['desktop', 'android'],
    required: false,
    minBytes: 10_000,
    priority: 30,
  },
  {
    // DNS-grade ad/tracker/telemetry domain list (low false-positive "mini" build).
    // Covers analytics, error trackers, in-app ad SDKs and OEM telemetry that the
    // browser-oriented ABP lists above do not.
    id: 'hagezi-pro-mini',
    name: 'HaGeZi Multi PRO mini',
    urls: [
      'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.mini.txt',
      'https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/adblock/pro.mini.txt',
      'https://codeberg.org/hagezi/mirror2/raw/branch/main/dns-blocklists/adblock/pro.mini.txt',
    ],
    kind: 'abp',
    targets: ['desktop', 'android'],
    required: false,
    minBytes: 500_000,
    priority: 35,
  },
  {
    id: 'fanboy-annoyances',
    name: "Fanboy's Annoyance List",
    urls: [
      'https://secure.fanboy.co.nz/fanboy-annoyance.txt',
      'https://easylist.to/easylist/fanboy-annoyance.txt',
      'https://easylist-downloads.adblockplus.org/fanboy-annoyance.txt',
    ],
    kind: 'abp',
    targets: ['desktop', 'android'],
    required: false,
    minBytes: 50_000,
    priority: 40,
  },
  {
    id: 'adguard-cname',
    name: 'AdGuard CNAME-cloaked trackers',
    urls: [
      'https://raw.githubusercontent.com/AdguardTeam/cname-trackers/master/data/combined_disguised_trackers.txt',
      'https://cdn.jsdelivr.net/gh/AdguardTeam/cname-trackers@master/data/combined_disguised_trackers.txt',
    ],
    kind: 'abp',
    targets: ['desktop', 'android'],
    required: false,
    minBytes: 10_000,
    priority: 50,
  },
]);

/** uBO scriptlet / redirect resources (embedded in the desktop Ghostery engine only). */
export const RESOURCES_SOURCE: FilterSource = Object.freeze({
  id: 'ubo-resources',
  name: 'uBlock Origin resources (scriptlets & redirects)',
  urls: [`${GHOSTERY_ASSETS}/ublock-origin/resources.json`, 'https://cdn.jsdelivr.net/gh/ghostery/adblocker@master/packages/adblocker/assets/ublock-origin/resources.json'],
  kind: 'resources',
  targets: ['desktop'],
  required: false,
  minBytes: 10_000,
  priority: 100,
}) as FilterSource;

/** Offline fallback list shipped in the package. */
export const SEED_SOURCE: FilterSource = Object.freeze({
  id: 'nyx-seed',
  name: 'Nyx Browser offline seed list',
  urls: [],
  localPath: 'seed/minimal.txt',
  kind: 'abp',
  targets: ['desktop', 'android'],
  required: true,
  minBytes: 1_000,
  priority: 1,
}) as FilterSource;

export function getSource(id: string): FilterSource | undefined {
  return FILTER_SOURCES.find((s) => s.id === id) ?? (id === SEED_SOURCE.id ? SEED_SOURCE : id === RESOURCES_SOURCE.id ? RESOURCES_SOURCE : undefined);
}

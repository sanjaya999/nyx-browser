/**
 * Shared cross-platform contracts for Nyx Browser ad/tracker blocking.
 *
 * Everything in this file is mirrored by the Android (Kotlin) and Desktop
 * (Electron) shells. Treat changes here as wire-format changes: bump the
 * relevant `version` field and update `test/vectors/*` in the same commit.
 */

/** Per-site / global shield level. */
export type ShieldMode = 'strict' | 'standard' | 'off';

/** Build targets understood by the preprocessor and compilers. */
export type FilterTarget = 'desktop' | 'android';

/** Where the compiled lists came from. */
export type FilterMode = 'live' | 'seed';

/* -------------------------------------------------------------------------- */
/* Rule configs (rules/*.json)                                                 */
/* -------------------------------------------------------------------------- */

/**
 * `rules/tracking-params.json`.
 *
 * Matching rules (identical on every platform, see `src/url-clean.ts`):
 *  - parameter names are compared case-insensitively (after percent-decoding);
 *  - `globalPrefixes` remove any parameter whose name starts with the prefix;
 *  - `scopedParams` keys are hostnames; a key applies to the hostname itself
 *    and all of its subdomains, but never crosses the registrable domain
 *    (so `youtube.com` matches `m.youtube.com` but never `notyoutube.com`);
 *  - `exceptHosts` (same host/subdomain semantics) are never rewritten.
 */
export interface TrackingParamsConfig {
  version: 1;
  globalPrefixes: string[];
  globalParams: string[];
  scopedParams: Record<string, string[]>;
  exceptHosts: string[];
}

/**
 * `rules/https-first.json`.
 *
 * `neverUpgrade` entries: `host` matches exactly that host, `*.suffix`
 * matches `suffix` itself and any subdomain of it.
 */
export interface HttpsFirstConfig {
  version: 1;
  neverUpgrade: string[];
  /** IPv4 / IPv6 CIDR ranges that are never upgraded (private, loopback, link-local, CGNAT...). */
  neverUpgradeIpRanges: string[];
  /**
   * Errors after which the shell falls back to http:// and remembers the host
   * (Chromium `net::ERR_*` names for desktop, WebView `ERROR_*` / `SSL_*`
   * names for Android).
   */
  fallbackErrors: string[];
  /** Abort an upgraded navigation and fall back to http:// after this long without a response. */
  upgradeTimeoutMs: number;
  /** If the same host bounces https -> http -> https within this window, stop upgrading it. */
  loopWindowMs: number;
}

/** `rules/media-hosts.json`. Host entries match the host and its subdomains. */
export interface MediaHostsConfig {
  version: 1;
  /** Hosts where visibility / focus spoofing must NOT run (video conferencing etc.). */
  visibilitySpoofExclude: string[];
  /** Hosts known to play long-form media (keep-alive / media-session hints). */
  knownMediaHosts: string[];
}

export interface RuleConfigs {
  trackingParams: TrackingParamsConfig;
  httpsFirst: HttpsFirstConfig;
  mediaHosts: MediaHostsConfig;
}

/* -------------------------------------------------------------------------- */
/* Android ruleset (ruleset.v1.json)                                          */
/* -------------------------------------------------------------------------- */

/**
 * A network rule that could not be expressed as a plain domain block.
 *
 * `pattern` is a lower-cased ABP pattern without options:
 *   `||` = hostname anchor, `|` = start/end anchor, `*` = wildcard,
 *   `^` = separator (any char except `[a-z0-9_.%-]`, or end of URL).
 *
 * `token` is a lower-cased run of `[a-z0-9]` (length >= 3) that is guaranteed
 * to appear as a *whole* `[a-z0-9]+` token of the lower-cased request URL
 * whenever the pattern matches. `""` means "no safe token": the rule must be
 * evaluated for every request (wildcard bucket). Among the safe runs, the
 * compiler prefers one that is not glued to `_` (so it is also a whole token
 * when `_` counts as a token character), then a non-generic one (not
 * `https`, `www`, `com`, `js`, ...), then the rarest across the ruleset, then
 * the longest.
 *
 * `domains` / `excludedDomains` restrict the *source page* host (host or any
 * subdomain; `name.*` entries match any public suffix).
 *
 * `resourceTypes` empty means every type except `document`.
 * Canonical type names: script, image, stylesheet, xmlhttprequest,
 * subdocument, media, font, object, ping, websocket, other, document.
 */
export interface AndroidUrlRule {
  pattern: string;
  token: string;
  isException: boolean;
  thirdParty: boolean | null; // true = 3p only, false = 1p only, null = any
  domains: string[];
  excludedDomains: string[];
  resourceTypes: string[];
}

export interface AndroidRulesetV1 {
  version: 1;
  generatedAt: string;
  degraded: boolean;
  /**
   * Requests to these hosts (or any subdomain) are blocked (all resource types).
   * Minimal: a subdomain of another entry is omitted, unless an exception
   * domain sits on it or between the two. Matchers must check every parent.
   */
  blockedDomains: string[];
  /** Requests to these hosts (or any subdomain) are never blocked. Minimal in the same way. */
  exceptionDomains: string[];
  urlRules: AndroidUrlRule[];
  trackingParams: TrackingParamsConfig;
  httpsFirst: HttpsFirstConfig;
  mediaHosts: MediaHostsConfig;
  /** Generic hiding selectors applied on every page. */
  cosmeticGlobal: string[];
  /** Keys are hostnames (apply to subdomains too) or entities (`name.*`). */
  cosmeticByDomain: Record<string, { hide: string[]; unhide: string[] }>;
  /** uBO scriptlets (`##+js(...)`), keyed like `cosmeticByDomain`. */
  scriptletsByDomain: Record<string, Array<{ name: string; args: string[] }>>;
}

/** Canonical resource types used by AndroidUrlRule and the reference matcher. */
export type CanonicalResourceType =
  | 'script'
  | 'image'
  | 'stylesheet'
  | 'xmlhttprequest'
  | 'subdocument'
  | 'media'
  | 'font'
  | 'object'
  | 'ping'
  | 'websocket'
  | 'other'
  | 'document';

/* -------------------------------------------------------------------------- */
/* Bundle manifest                                                             */
/* -------------------------------------------------------------------------- */

export interface BundleSourceInfo {
  id: string;
  name: string;
  /** URL actually used, `null` for local / seed lists. */
  url: string | null;
  origin: 'remote' | 'local' | 'seed';
  ok: boolean;
  bytes: number;
  sha256: string;
  error?: string;
}

export interface BundleFileInfo {
  bytes: number;
  sha256: string;
}

export interface BundleManifest {
  schemaVersion: 1;
  name: 'nyx-adblock-bundle';
  coreVersion: string;
  generatedAt: string;
  mode: FilterMode;
  /** True when one or more required upstream lists were unavailable and seed rules were used. */
  degraded: boolean;
  engine: {
    name: '@ghostery/adblocker';
    version: string;
    /** Whether uBO resources (scriptlets/redirects) were embedded in the desktop engine. */
    resources: boolean;
  };
  sources: BundleSourceInfo[];
  /** Keyed by path relative to the bundle root, e.g. `rules/https-first.json`. */
  files: Record<string, BundleFileInfo>;
  stats: {
    desktop: { inputLines: number; droppedByGuard: number; bytes: number };
    android: {
      blockedDomains: number;
      exceptionDomains: number;
      urlRules: number;
      cosmeticGlobal: number;
      cosmeticDomains: number;
      scriptletDomains: number;
      bytes: number;
    };
  };
}

/* -------------------------------------------------------------------------- */
/* Media bridge (injectables/nyx-media-bridge.js)                              */
/* -------------------------------------------------------------------------- */

export type MediaSessionActionName =
  | 'play'
  | 'pause'
  | 'stop'
  | 'seekbackward'
  | 'seekforward'
  | 'seekto'
  | 'previoustrack'
  | 'nexttrack';

export type MediaPlaybackState = 'playing' | 'paused' | 'none';

export interface MediaArtwork {
  src: string;
  sizes?: string;
  type?: string;
}

export interface MediaMetadataInfo {
  title: string;
  artist: string;
  album: string;
  artwork: MediaArtwork[];
}

/** Message posted by the media bridge (JSON string on Android, object on desktop). */
export interface MediaState {
  v: 1;
  type: 'nyx-media-state';
  /** DOM / API event that triggered this report (`play`, `pause`, `timeupdate`, `metadata`, ...). */
  event: string;
  playbackState: MediaPlaybackState;
  /** Where the metadata came from. */
  source: 'mediaSession' | 'element' | 'none';
  metadata: MediaMetadataInfo | null;
  /** Seconds; `null` for unknown / live streams. */
  duration: number | null;
  position: number | null;
  playbackRate: number;
  muted: boolean;
  volume: number;
  mediaKind: 'audio' | 'video' | null;
  /** mediaSession action handlers registered by the page. */
  actions: MediaSessionActionName[];
  pageUrl: string;
  host: string;
  isTopFrame: boolean;
  timestamp: number;
}

/** Command accepted by `window.__nyxMediaControl(cmd)`. A bare string is shorthand for `{ action }`. */
export type MediaCommandAction = MediaSessionActionName | 'toggle';

export type MediaCommand =
  | MediaCommandAction
  | {
      action: MediaCommandAction;
      /** Absolute position in seconds for `seekto`. */
      seekTime?: number;
      /** Relative offset in seconds for `seekforward` / `seekbackward` (default 10). */
      seekOffset?: number;
      fastSeek?: boolean;
    };

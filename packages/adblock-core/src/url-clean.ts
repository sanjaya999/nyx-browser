import { hostInSet, httpSchemeOf, isSameOrSubdomain, normalizeHost, registrableDomain } from './host-utils';
import type { TrackingParamsConfig } from './types';

export interface CleanUrlResult {
  /** The cleaned URL (identical, byte for byte, to the input when `changed` is false). */
  url: string;
  changed: boolean;
  /** Removed parameter names as they appeared in the URL (percent-decoded), in URL order. */
  removedParams: string[];
}

interface CompiledTrackingParams {
  prefixes: string[];
  global: Set<string>;
  scoped: Map<string, Set<string>>;
  /** Matched against the host and each of its parents (same as isSameOrSubdomain). */
  exceptHosts: Set<string>;
}

const compiledCache = new WeakMap<TrackingParamsConfig, CompiledTrackingParams>();

function compile(config: TrackingParamsConfig): CompiledTrackingParams {
  let c = compiledCache.get(config);
  if (c) return c;
  const scoped = new Map<string, Set<string>>();
  for (const [host, params] of Object.entries(config.scopedParams)) {
    scoped.set(normalizeHost(host), new Set(params.map((p) => p.toLowerCase())));
  }
  c = {
    prefixes: config.globalPrefixes.map((p) => p.toLowerCase()),
    global: new Set(config.globalParams.map((p) => p.toLowerCase())),
    scoped,
    exceptHosts: new Set(config.exceptHosts.map(normalizeHost)),
  };
  compiledCache.set(config, c);
  return c;
}

/**
 * Scoped param sets that apply to `host`: the host itself and every parent
 * domain down to (and including) its registrable domain. The registrable
 * domain (a tldts lookup) is only computed when a parent actually has an
 * entry, which is rare.
 */
function scopedSetsFor(host: string, scoped: Map<string, Set<string>>): Set<string>[] {
  const out: Set<string>[] = [];
  if (scoped.size === 0) return out;
  const own = scoped.get(host);
  if (own) out.push(own);
  let reg: string | undefined;
  for (let dot = host.indexOf('.'); dot !== -1; dot = host.indexOf('.', dot + 1)) {
    const s = scoped.get(host.slice(dot + 1));
    if (!s) continue;
    reg ??= registrableDomain(host);
    // Parents stop at the registrable domain: `com` never applies to `youtube.com`.
    if (host === reg || !isSameOrSubdomain(host.slice(dot + 1), reg)) break;
    out.push(s);
  }
  return out;
}

function decodeKey(rawKey: string): string {
  if (rawKey.indexOf('%') === -1 && rawKey.indexOf('+') === -1) return rawKey; // nothing to decode
  try {
    return decodeURIComponent(rawKey.replace(/\+/g, ' '));
  } catch {
    return rawKey;
  }
}

/**
 * Remove tracking parameters from an http(s) URL.
 *
 * - case-insensitive parameter matching (after percent-decoding the key);
 * - scoped params match the configured host and its subdomains, bounded by
 *   the registrable domain (tldts);
 * - the remaining query is preserved byte-for-byte and in order, and the
 *   `#fragment` is never touched;
 * - returns the input string unchanged when nothing was removed.
 */
export function cleanUrl(rawUrl: string, config: TrackingParamsConfig): CleanUrlResult {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return unchanged(rawUrl);
  // Fast paths (no URL parsing, no slicing): most URLs have no query at all.
  const qIdx = rawUrl.indexOf('?');
  if (qIdx === -1) return unchanged(rawUrl);
  const hashIdx = rawUrl.indexOf('#');
  if (hashIdx !== -1 && hashIdx < qIdx) return unchanged(rawUrl); // the `?` is inside the fragment
  const queryEnd = hashIdx === -1 ? rawUrl.length : hashIdx;
  if (qIdx === queryEnd - 1) return unchanged(rawUrl); // empty query
  if (httpSchemeOf(rawUrl) === null) return unchanged(rawUrl); // the parser would not yield http(s)

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return unchanged(rawUrl);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return unchanged(rawUrl);
  const host = normalizeHost(parsed.hostname);
  if (!host) return unchanged(rawUrl);

  const c = compile(config);
  if (c.exceptHosts.size > 0 && hostInSet(host, c.exceptHosts)) return unchanged(rawUrl);
  const scopedSets = scopedSetsFor(host, c.scoped);

  const base = rawUrl.slice(0, qIdx);
  const hash = rawUrl.slice(queryEnd);
  const segments = rawUrl.slice(qIdx + 1, queryEnd).split('&');
  const kept: string[] = [];
  const removed: string[] = [];

  for (const seg of segments) {
    if (seg.length === 0) {
      kept.push(seg);
      continue;
    }
    const eq = seg.indexOf('=');
    const key = decodeKey(eq === -1 ? seg : seg.slice(0, eq));
    const lower = key.toLowerCase();
    let strip = c.global.has(lower);
    if (!strip) {
      for (const p of c.prefixes) {
        if (lower.startsWith(p)) {
          strip = true;
          break;
        }
      }
    }
    if (!strip) {
      for (const s of scopedSets) {
        if (s.has(lower)) {
          strip = true;
          break;
        }
      }
    }
    if (strip) removed.push(key);
    else kept.push(seg);
  }

  if (removed.length === 0) return unchanged(rawUrl);
  const query = kept.some((s) => s.length > 0) ? `?${kept.join('&')}` : '';
  return { url: `${base}${query}${hash}`, changed: true, removedParams: removed };
}

function unchanged(rawUrl: string): CleanUrlResult {
  return { url: rawUrl, changed: false, removedParams: [] };
}

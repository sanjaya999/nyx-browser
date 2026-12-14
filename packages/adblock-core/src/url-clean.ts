import { isSameOrSubdomain, normalizeHost, registrableDomain } from './host-utils';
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
  exceptHosts: string[];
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
    exceptHosts: config.exceptHosts.map(normalizeHost),
  };
  compiledCache.set(config, c);
  return c;
}

/**
 * Scoped param sets that apply to `host`: the host itself and every parent
 * domain down to (and including) its registrable domain.
 */
function scopedSetsFor(host: string, scoped: Map<string, Set<string>>): Set<string>[] {
  const out: Set<string>[] = [];
  if (scoped.size === 0) return out;
  const reg = registrableDomain(host);
  let h = host;
  for (;;) {
    const s = scoped.get(h);
    if (s) out.push(s);
    if (h === reg) break;
    const dot = h.indexOf('.');
    if (dot === -1) break;
    h = h.slice(dot + 1);
    if (!isSameOrSubdomain(h, reg)) break;
  }
  return out;
}

function decodeKey(rawKey: string): string {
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
  const unchanged: CleanUrlResult = { url: rawUrl, changed: false, removedParams: [] };
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return unchanged;

  const hashIdx = rawUrl.indexOf('#');
  const beforeHash = hashIdx === -1 ? rawUrl : rawUrl.slice(0, hashIdx);
  const hash = hashIdx === -1 ? '' : rawUrl.slice(hashIdx);
  const qIdx = beforeHash.indexOf('?');
  if (qIdx === -1 || qIdx === beforeHash.length - 1) return unchanged;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return unchanged;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return unchanged;
  const host = normalizeHost(parsed.hostname);
  if (!host) return unchanged;

  const c = compile(config);
  for (const ex of c.exceptHosts) {
    if (isSameOrSubdomain(host, ex)) return unchanged;
  }
  const scopedSets = scopedSetsFor(host, c.scoped);

  const base = beforeHash.slice(0, qIdx);
  const segments = beforeHash.slice(qIdx + 1).split('&');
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

  if (removed.length === 0) return unchanged;
  const query = kept.some((s) => s.length > 0) ? `?${kept.join('&')}` : '';
  return { url: `${base}${query}${hash}`, changed: true, removedParams: removed };
}

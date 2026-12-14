import { isSameOrSubdomain, isValidHostname } from './host-utils';

/**
 * Safety net applied to every compiled list (desktop + Android):
 * never block media/CDN hosts that YouTube, YouTube Music and friends need to
 * play anything. Path-level rules on youtube.com (e.g. `/api/stats/ads`) stay.
 */

/** Any blocking network rule mentioning these hosts is dropped (all video segments come from here). */
export const NEVER_BLOCK_ANY: readonly string[] = Object.freeze(['googlevideo.com']);

/** Whole-host blocks (`||host^`, hosts-file lines) of these hosts, or of their parents, are dropped. */
export const NEVER_BLOCK_HOST: readonly string[] = Object.freeze([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtubei.googleapis.com',
  'ytimg.com',
  'i.ytimg.com',
  's.ytimg.com',
  'yt3.ggpht.com',
  'ggpht.com',
  'yt3.googleusercontent.com',
  'googleapis.com',
  'gstatic.com',
  'www.gstatic.com',
  'google.com',
  'www.google.com',
  'accounts.google.com',
  'spotify.com',
  'open.spotify.com',
  'scdn.co',
  'soundcloud.com',
  'sndcdn.com',
  'bandcamp.com',
  'bcbits.com',
  'deezer.com',
  'dzcdn.net',
  'tidal.com',
  'twitch.tv',
  'ttvnw.net',
  'jtvnw.net',
]);

const PURE_HOST_RULE = /^\|\|([a-z0-9.*_-]+)\^?\|?(?:\$(?:important|all|~?third-party|~?3p|first-party|1p|doc(?:ument)?|script|image|xhr|xmlhttprequest|media|subdocument|frame|other|ping|font|stylesheet|css|websocket|,)+)?$/;
const HOSTS_LINE = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?|::)\s+([^\s#]+)/;

function isCosmeticLine(line: string): boolean {
  return /^[^\s|@/]*#[@?$%]?[#?$%]/.test(line) && !line.startsWith('||') && !line.startsWith('|');
}

function wouldBreakProtectedHost(host: string): boolean {
  for (const p of NEVER_BLOCK_HOST) {
    // Blocking `host` breaks `p` when p is host itself or a subdomain of host.
    if (isSameOrSubdomain(p, host)) return true;
  }
  return false;
}

function mentionsNeverBlockAny(lower: string): boolean {
  for (const h of NEVER_BLOCK_ANY) {
    if (lower.includes(h)) return true;
  }
  return false;
}

/** Returns true if this (lower-cased, trimmed) line must be dropped. */
export function isUnsafeFilterLine(line: string): boolean {
  const lower = line.toLowerCase();
  if (lower.length === 0 || lower.startsWith('!') || lower.startsWith('[')) return false;
  if (lower.startsWith('@@')) return false; // exceptions are always safe
  if (lower.startsWith('#') && !lower.startsWith('##') && !lower.startsWith('#@#') && !lower.startsWith('#?#')) return false;
  if (isCosmeticLine(lower)) return false;

  const hostsMatch = HOSTS_LINE.exec(lower);
  if (hostsMatch) {
    const host = hostsMatch[1]!;
    return mentionsNeverBlockAny(host) || wouldBreakProtectedHost(host);
  }

  // Network blocking rule.
  if (mentionsNeverBlockAny(lower)) {
    // Allow rules that are clearly scoped *away* from googlevideo (e.g. domain=~...): too rare, drop all.
    return true;
  }
  const m = PURE_HOST_RULE.exec(lower);
  if (m) {
    const host = m[1]!;
    if (host.includes('*')) return false;
    return wouldBreakProtectedHost(host);
  }
  // Plain domain line (domains-only lists after normalization are `||d^`, but be defensive).
  if (isValidHostname(lower)) return wouldBreakProtectedHost(lower);
  return false;
}

export interface GuardResult {
  text: string;
  dropped: string[];
}

/** Remove lines that would break YouTube / media playback. Deterministic. */
export function applyGuard(text: string): GuardResult {
  const dropped: string[] = [];
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t && isUnsafeFilterLine(t)) dropped.push(t);
    else out.push(line);
  }
  return { text: out.join('\n'), dropped };
}

/**
 * Convert hosts-file / domains-only lists into ABP `||domain^` syntax so the
 * same text is understood by Ghostery and the Android compiler.
 */
export function normalizeListSyntax(text: string, kind: 'abp' | 'hosts' | 'domains'): string {
  if (kind === 'abp') return text;
  const out: string[] = [];
  const skip = new Set(['localhost', 'localhost.localdomain', 'local', 'broadcasthost', '0.0.0.0', 'ip6-localhost', 'ip6-loopback']);
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    let host: string | undefined;
    if (kind === 'hosts') {
      const m = HOSTS_LINE.exec(line.toLowerCase());
      host = m?.[1];
    } else {
      host = line.toLowerCase().split(/\s+/)[0];
      if (host?.startsWith('||')) host = host.slice(2).replace(/\^.*$/, '');
    }
    if (!host || skip.has(host) || !isValidHostname(host)) continue;
    out.push(`||${host}^`);
  }
  return out.join('\n');
}

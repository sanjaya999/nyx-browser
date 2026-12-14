import { getDomain, parse as parseDomain } from 'tldts';

/** Lower-case, strip trailing dot and IPv6 brackets. */
export function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** Hostname of an absolute URL, or `null` when it cannot be parsed. */
export function hostnameOf(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    return u.hostname ? normalizeHost(u.hostname) : null;
  } catch {
    return null;
  }
}

/** True when `host` equals `domain` or is a subdomain of it. */
export function isSameOrSubdomain(host: string, domain: string): boolean {
  return host === domain || (host.length > domain.length && host.endsWith(domain) && host.charCodeAt(host.length - domain.length - 1) === 46);
}

/** True if `host` matches any entry (host or subdomain semantics). */
export function hostMatchesAny(host: string, list: Iterable<string>): boolean {
  for (const d of list) {
    if (isSameOrSubdomain(host, d)) return true;
  }
  return false;
}

/** True if `host` or one of its parent domains is in `set`. O(labels). */
export function hostInSet(host: string, set: ReadonlySet<string>): boolean {
  let h = host;
  for (;;) {
    if (set.has(h)) return true;
    const dot = h.indexOf('.');
    if (dot === -1) return false;
    h = h.slice(dot + 1);
  }
}

/** Registrable domain (eTLD+1) or the host itself for IPs / unknown suffixes. */
export function registrableDomain(host: string): string {
  return getDomain(host, { allowPrivateDomains: false }) ?? host;
}

/** `www.google.co.uk` -> `www.google` (host without its public suffix), or null. */
export function hostWithoutPublicSuffix(host: string): string | null {
  const p = parseDomain(host, { allowPrivateDomains: false });
  if (!p.publicSuffix || p.isIp || !p.domain) return null;
  return host.slice(0, host.length - p.publicSuffix.length - 1) || null;
}

/**
 * Match a source host against an ABP domain entry: `example.com` (host or
 * subdomain) or entity `example.*` (any public suffix, host or subdomain).
 */
export function hostMatchesDomainEntry(host: string, entry: string): boolean {
  if (entry.endsWith('.*')) {
    const base = entry.slice(0, -2);
    const stripped = hostWithoutPublicSuffix(host);
    return stripped !== null && isSameOrSubdomain(stripped, base);
  }
  return isSameOrSubdomain(host, entry);
}

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;

/** Strict-ish check for a DNS hostname with at least two labels (no wildcard, no IP-only check). */
export function isValidHostname(host: string): boolean {
  return HOST_RE.test(host);
}

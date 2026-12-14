import { normalizeHost } from './host-utils';
import type { HttpsFirstConfig } from './types';

export type HttpsUpgradeReason =
  | 'upgrade'
  | 'invalid-url'
  | 'not-http'
  | 'non-default-port'
  | 'single-label-host'
  | 'never-upgrade-host'
  | 'private-ip'
  | 'fallback-host';

export interface HttpsUpgradeDecision {
  upgrade: boolean;
  /** The https:// URL when `upgrade` is true, otherwise the input unchanged. */
  url: string;
  reason: HttpsUpgradeReason;
}

/* ------------------------------- IP parsing ------------------------------- */

/** Parse dotted-quad IPv4 into 4 bytes, or null. */
export function parseIPv4(s: string): number[] | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** Parse IPv6 (with `::` compression and optional trailing IPv4) into 16 bytes, or null. */
export function parseIPv6(input: string): number[] | null {
  let s = input;
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  if (!s.includes(':')) return null;
  let tailV4: number[] | null = null;
  const lastColon = s.lastIndexOf(':');
  const lastPart = s.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    tailV4 = parseIPv4(lastPart);
    if (!tailV4) return null;
    s = s.slice(0, lastColon + 1) + '0:0';
  }
  const dbl = s.split('::');
  if (dbl.length > 2) return null;
  const head = dbl[0] ? dbl[0].split(':') : [];
  const tail = dbl.length === 2 && dbl[1] ? dbl[1].split(':') : [];
  const groupsNeeded = 8 - head.length - tail.length;
  if (dbl.length === 1 && head.length !== 8) return null;
  if (dbl.length === 2 && groupsNeeded < 1) return null;
  const groups = [...head, ...(dbl.length === 2 ? new Array<string>(groupsNeeded).fill('0') : []), ...tail];
  const bytes: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    const v = parseInt(g, 16);
    bytes.push(v >> 8, v & 0xff);
  }
  if (tailV4) {
    bytes[12] = tailV4[0]!;
    bytes[13] = tailV4[1]!;
    bytes[14] = tailV4[2]!;
    bytes[15] = tailV4[3]!;
  }
  return bytes;
}

interface Cidr {
  bytes: number[];
  prefix: number;
}

export function parseCidr(cidr: string): Cidr | null {
  const [addr, len] = cidr.split('/');
  if (!addr) return null;
  const bytes = parseIPv4(addr) ?? parseIPv6(addr);
  if (!bytes) return null;
  const max = bytes.length * 8;
  const prefix = len === undefined ? max : Number(len);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;
  return { bytes, prefix };
}

function inCidr(ip: number[], c: Cidr): boolean {
  if (ip.length !== c.bytes.length) return false;
  let bits = c.prefix;
  for (let i = 0; i < ip.length && bits > 0; i++) {
    const take = Math.min(8, bits);
    const mask = (0xff << (8 - take)) & 0xff;
    if ((ip[i]! & mask) !== (c.bytes[i]! & mask)) return false;
    bits -= take;
  }
  return true;
}

/** True when the IP literal (v4 or v6, IPv4-mapped v6 included) is inside any of the CIDR ranges. */
export function isIpInRanges(ip: string, ranges: readonly string[]): boolean {
  const bytes = parseIPv4(ip) ?? parseIPv6(ip);
  if (!bytes) return false;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) -> check as IPv4 too.
  if (bytes.length === 16 && bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    const v4 = bytes.slice(12);
    for (const r of ranges) {
      const c = parseCidr(r);
      if (c && inCidr(v4, c)) return true;
    }
  }
  for (const r of ranges) {
    const c = parseCidr(r);
    if (c && inCidr(bytes, c)) return true;
  }
  return false;
}

/* ------------------------------ host matching ------------------------------ */

/** `host` exact, `*.suffix` = suffix itself or any subdomain. */
export function matchesNeverUpgrade(host: string, patterns: readonly string[]): boolean {
  for (const raw of patterns) {
    const p = raw.toLowerCase();
    if (p.startsWith('*.')) {
      const suffix = p.slice(2);
      if (host === suffix || host.endsWith(`.${suffix}`)) return true;
    } else if (host === p) {
      return true;
    }
  }
  return false;
}

/* --------------------------------- public --------------------------------- */

export function decideHttpsUpgrade(
  rawUrl: string,
  config: HttpsFirstConfig,
  fallbackHosts?: Iterable<string> | null,
): HttpsUpgradeDecision {
  const no = (reason: HttpsUpgradeReason): HttpsUpgradeDecision => ({ upgrade: false, url: rawUrl, reason });
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return no('invalid-url');
  }
  if (u.protocol !== 'http:') return no('not-http');
  // The URL parser drops the default port (:80), so a non-empty port is non-default.
  if (u.port !== '') return no('non-default-port');

  const host = normalizeHost(u.hostname);
  if (!host) return no('invalid-url');

  const isV4 = parseIPv4(host) !== null;
  const isV6 = !isV4 && parseIPv6(host) !== null;
  if (isV4 || isV6) {
    if (isIpInRanges(host, config.neverUpgradeIpRanges)) return no('private-ip');
  } else {
    if (!host.includes('.')) return no('single-label-host');
    if (matchesNeverUpgrade(host, config.neverUpgrade)) return no('never-upgrade-host');
  }

  if (fallbackHosts) {
    for (const f of fallbackHosts) {
      if (normalizeHost(f) === host) return no('fallback-host');
    }
  }

  u.protocol = 'https:';
  return { upgrade: true, url: u.href, reason: 'upgrade' };
}

/**
 * HTTPS-First: should this navigation be attempted over https first?
 * `fallbackHosts` are hosts that previously failed over https (see
 * `HttpsFirstConfig.fallbackErrors`) and must stay on http.
 */
export function shouldUpgradeToHttps(
  rawUrl: string,
  config: HttpsFirstConfig,
  fallbackHosts?: Iterable<string> | null,
): boolean {
  return decideHttpsUpgrade(rawUrl, config, fallbackHosts).upgrade;
}

/** Returns the https:// URL to navigate to, or null when no upgrade should happen. */
export function upgradeUrl(rawUrl: string, config: HttpsFirstConfig, fallbackHosts?: Iterable<string> | null): string | null {
  const d = decideHttpsUpgrade(rawUrl, config, fallbackHosts);
  return d.upgrade ? d.url : null;
}

/** Whether a navigation error (net::ERR_* / WebView ERROR_* / SSL_*) should trigger http fallback. */
export function isFallbackError(error: string, config: HttpsFirstConfig): boolean {
  const e = error.replace(/^net::/, '').trim().toUpperCase();
  return config.fallbackErrors.some((x) => x.toUpperCase() === e);
}

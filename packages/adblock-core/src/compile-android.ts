import { applyGuard, isUnsafeFilterLine } from './guard';
import { isValidHostname } from './host-utils';
import type { AndroidRulesetV1, AndroidUrlRule, CanonicalResourceType, RuleConfigs } from './types';

/* -------------------------------------------------------------------------- */
/* Options & stats                                                             */
/* -------------------------------------------------------------------------- */

export interface AndroidLimits {
  maxBlockedDomains: number;
  maxUrlRules: number;
  maxCosmeticGlobal: number;
  /** Max number of keys in cosmeticByDomain. */
  maxCosmeticDomains: number;
  maxSelectorsPerDomain: number;
  maxScriptletDomains: number;
  maxSelectorLength: number;
  /** Hard budget for the serialized JSON. */
  maxBytes: number;
}

export const DEFAULT_ANDROID_LIMITS: Readonly<AndroidLimits> = Object.freeze({
  maxBlockedDomains: 400_000,
  maxUrlRules: 40_000,
  maxCosmeticGlobal: 15_000,
  maxCosmeticDomains: 30_000,
  maxSelectorsPerDomain: 256,
  maxScriptletDomains: 10_000,
  maxSelectorLength: 1_000,
  maxBytes: 20_000_000,
});

export interface CompileAndroidOptions extends RuleConfigs {
  degraded?: boolean;
  /** ISO timestamp; defaults to SOURCE_DATE_EPOCH or now. */
  generatedAt?: string;
  /** Extra domains to block (e.g. seed/seed-domains.txt). Guarded like list rules. */
  extraBlockedDomains?: readonly string[];
  limits?: Partial<AndroidLimits>;
}

export interface AndroidCompileStats {
  inputLines: number;
  droppedByGuard: number;
  badfiltered: number;
  unsupported: number;
  /** blockedDomains entries dropped because a parent entry already blocks them. */
  redundantSubdomains: number;
  /** exceptionDomains entries dropped because a parent exception already allows them. */
  redundantExceptionDomains: number;
  /** Block urlRules dropped because their `||host/` anchor is already domain-blocked. */
  redundantUrlRules: number;
  /** cosmeticByDomain selectors dropped as no-ops (hidden by a parent key, or unhide of a selector nothing hides). */
  redundantCosmetics: number;
  /** Entries cut by `limits` (after the redundancy passes above). */
  truncated: { blockedDomains: number; urlRules: number; cosmeticGlobal: number; cosmeticDomains: number; scriptletDomains: number };
  bytes: number;
}

export interface CompileAndroidResult {
  ruleset: AndroidRulesetV1;
  /** Compact JSON (`JSON.stringify` without whitespace), shipped as ruleset.v1.json. */
  json: string;
  stats: AndroidCompileStats;
}

/* -------------------------------------------------------------------------- */
/* Resource types                                                              */
/* -------------------------------------------------------------------------- */

export const ALL_RESOURCE_TYPES: readonly CanonicalResourceType[] = Object.freeze([
  'script',
  'image',
  'stylesheet',
  'xmlhttprequest',
  'subdocument',
  'media',
  'font',
  'object',
  'ping',
  'websocket',
  'other',
]);

const TYPE_ALIASES: Record<string, CanonicalResourceType> = {
  script: 'script',
  image: 'image',
  img: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'subdocument',
  frame: 'subdocument',
  media: 'media',
  font: 'font',
  object: 'object',
  'object-subrequest': 'object',
  ping: 'ping',
  beacon: 'ping',
  websocket: 'websocket',
  other: 'other',
  document: 'document',
  doc: 'document',
};

/** Options that make a rule irrelevant / not expressible on Android: the rule is skipped. */
const UNSUPPORTED_OPTIONS = new Set([
  'redirect-rule',
  'removeparam',
  'queryprune',
  'csp',
  'replace',
  'header',
  'permissions',
  'urltransform',
  'uritransform',
  'urlskip',
  'method',
  'to',
  'denyallow',
  'ipaddress',
  'cname',
  'rewrite',
  'inline-script',
  'inline-font',
  'generichide',
  'ghide',
  'elemhide',
  'ehide',
  'specifichide',
  'shide',
  'genericblock',
  'content',
  'jsinject',
  'urlblock',
  'extension',
  'network',
  'app',
  'stealth',
  'cookie',
  'hls',
  'jsonprune',
  'xmlprune',
  'referrerpolicy',
  'reason',
  'strict1p',
  'strict3p',
  'popup',
  'popunder',
  'webrtc',
]);

/** Options with no effect on Android matching. */
const IGNORED_OPTIONS = new Set(['important', 'match-case', '_', 'all', 'empty', 'mp4', 'redirect']);

/* -------------------------------------------------------------------------- */
/* Token extraction                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Tokens found in nearly every URL. They make crowded buckets, so a rule uses
 * one only when it has no other candidate. That is still better than the
 * wildcard bucket, which is scanned for every request.
 */
export const GENERIC_TOKENS: ReadonlySet<string> = new Set([
  'http',
  'https',
  'www',
  'com',
  'net',
  'org',
  'php',
  'html',
  'htm',
  'js',
  'css',
  'cdn',
  'api',
  'static',
  'assets',
  'images',
  'img',
  'min',
  'json',
  'xml',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'ico',
  'woff',
  'woff2',
  'ttf',
  'mp4',
  'aspx',
  'jsp',
]);

export interface TokenCandidate {
  token: string;
  /**
   * The run is also a whole token for tokenizers that count `_` as a token
   * character (the Kotlin engine splits URLs on `[a-z0-9_]`), so it is not
   * glued to a literal `_` in the pattern.
   */
  strict: boolean;
}

function isTokenChar(c: number): boolean {
  return (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39);
}

const STAR = 0x2a;
const UNDERSCORE = 0x5f;

/**
 * Every distinct `[a-z0-9]{3,}` run of `pattern`, in order of first
 * appearance, that is bounded on both sides by something guaranteed to be a
 * non-`[a-z0-9]` character in the URL (a literal separator, `^`, or an
 * anchor). Each run therefore appears as a whole token of any matching URL.
 */
export function tokenCandidates(pattern: string): TokenCandidate[] {
  let start = 0;
  let leftAnchored = false;
  if (pattern.startsWith('||')) {
    start = 2;
    leftAnchored = true;
  } else if (pattern.startsWith('|')) {
    start = 1;
    leftAnchored = true;
  }
  let end = pattern.length;
  let rightAnchored = false;
  if (end > start && pattern.charCodeAt(end - 1) === 0x7c) {
    end--;
    rightAnchored = true;
  }
  const out: TokenCandidate[] = [];
  let i = start;
  while (i < end) {
    if (!isTokenChar(pattern.charCodeAt(i))) {
      i++;
      continue;
    }
    const s = i;
    while (i < end && isTokenChar(pattern.charCodeAt(i))) i++;
    if (i - s < 3) continue;
    // -1 = anchor (always a boundary). An unanchored pattern edge counts as `*`: the URL may continue the run.
    const before = s === start ? (leftAnchored ? -1 : STAR) : pattern.charCodeAt(s - 1);
    const after = i === end ? (rightAnchored ? -1 : STAR) : pattern.charCodeAt(i);
    if (before === STAR || after === STAR) continue;
    const token = pattern.slice(s, i);
    const strict = before !== UNDERSCORE && after !== UNDERSCORE;
    const seen = out.find((c) => c.token === token);
    if (!seen) out.push({ token, strict });
    else if (strict) seen.strict = true;
  }
  return out;
}

/** True when candidate `a` makes a better bucket than `b`. Ties keep `b` (the earlier run). */
function betterToken(a: TokenCandidate, b: TokenCandidate, docFreq: ReadonlyMap<string, number> | undefined): boolean {
  if (a.strict !== b.strict) return a.strict;
  const aGeneric = GENERIC_TOKENS.has(a.token);
  if (aGeneric !== GENERIC_TOKENS.has(b.token)) return !aGeneric;
  if (docFreq) {
    const fa = docFreq.get(a.token) ?? 0;
    const fb = docFreq.get(b.token) ?? 0;
    if (fa !== fb) return fa < fb;
  }
  return a.token.length > b.token.length;
}

function pickToken(candidates: readonly TokenCandidate[], docFreq?: ReadonlyMap<string, number>): string {
  let best: TokenCandidate | undefined;
  for (const c of candidates) if (!best || betterToken(c, best, docFreq)) best = c;
  return best ? best.token : '';
}

/**
 * Bucket token of a pattern (see `AndroidUrlRule.token`), or `""` when the
 * pattern has no safe run. Candidates are ranked by:
 *  1. not glued to `_`, so `[a-z0-9_]` tokenizers still find the rule;
 *  2. not in GENERIC_TOKENS;
 *  3. rarest: fewest rules containing it, per `docFreq` (when given);
 *  4. longest; then earliest.
 * The compiler passes `docFreq` for the whole ruleset, so a rule lands in its
 * least crowded bucket (as Brave's adblock-rust does).
 */
export function computeToken(pattern: string, docFreq?: ReadonlyMap<string, number>): string {
  return pickToken(tokenCandidates(pattern), docFreq);
}

/* -------------------------------------------------------------------------- */
/* Line parsing                                                                */
/* -------------------------------------------------------------------------- */

export type ParsedAndroidLine =
  | { kind: 'blockedDomain'; domain: string }
  | { kind: 'exceptionDomain'; domain: string }
  | { kind: 'url'; rule: AndroidUrlRule }
  | { kind: 'cosmetic'; domains: string[]; negDomains: string[]; selector: string; unhide: boolean }
  | { kind: 'scriptlet'; domains: string[]; name: string; args: string[] }
  | { kind: 'skip'; reason: 'comment' | 'unsupported' | 'invalid' };

const COSMETIC_RE = /^([^\s|@/^$#]*?)(#@?[?$%]?#)(.+)$/;
const UNSUPPORTED_SELECTOR_PARTS = [
  ':has-text(',
  ':contains(',
  ':-abp-contains(',
  ':-abp-properties(',
  ':xpath(',
  ':upward(',
  ':nth-ancestor(',
  ':matches-css',
  ':matches-attr(',
  ':matches-path(',
  ':matches-media(',
  ':matches-prop(',
  ':min-text-length(',
  ':watch-attr(',
  ':watch-attrs(',
  ':others(',
  ':if(',
  ':if-not(',
  ':style(',
  ':remove(',
  ':remove-attr(',
  ':remove-class(',
  ':shadow(',
  ':matches(', // pre-standard name of :is(), never shipped by Chromium
  '[-ext-',
  '{',
  '}',
];

/**
 * Quotes, `(…)` and `[…]` are balanced (backslash escapes and quoted text
 * respected), there is no dangling `\`, and no top-level list item is empty.
 * Shells often join every selector into one CSS rule, where a single
 * malformed selector makes the browser drop the whole rule.
 */
function hasValidStructure(sel: string): boolean {
  const closers: number[] = [];
  let quote = 0;
  let itemHasContent = false;
  for (let i = 0; i < sel.length; i++) {
    const c = sel.charCodeAt(i);
    if (c === 0x5c) {
      if (i + 1 >= sel.length) return false;
      i++;
      itemHasContent = true;
      continue;
    }
    if (quote !== 0) {
      if (c === quote) quote = 0;
      continue;
    }
    if (c === 0x22 || c === 0x27) {
      quote = c;
    } else if (c === 0x28) {
      closers.push(0x29);
    } else if (c === 0x5b) {
      closers.push(0x5d);
    } else if (c === 0x29 || c === 0x5d) {
      if (closers.pop() !== c) return false;
    } else if (c === 0x2c && closers.length === 0) {
      if (!itemHasContent) return false;
      itemHasContent = false;
      continue;
    }
    if (c > 0x20) itemHasContent = true;
  }
  return quote === 0 && closers.length === 0 && itemHasContent;
}

/** True for selectors Chromium can evaluate natively (`:has()` included). */
export function isSupportedSelector(sel: string, maxLength = DEFAULT_ANDROID_LIMITS.maxSelectorLength): boolean {
  if (sel.length === 0 || sel.length > maxLength) return false;
  if (sel.startsWith('+js(') || sel.startsWith('^') || sel.startsWith('$')) return false;
  const lower = sel.toLowerCase();
  for (const part of UNSUPPORTED_SELECTOR_PARTS) if (lower.includes(part)) return false;
  if (/<\/?style|<\/?script/i.test(sel)) return false;
  return hasValidStructure(sel);
}

function parseDomainList(raw: string, sep: string): { pos: string[]; neg: string[] } | null {
  const pos: string[] = [];
  const neg: string[] = [];
  if (raw.trim() === '') return { pos, neg };
  for (const part of raw.split(sep)) {
    let d = part.trim().toLowerCase();
    if (!d) continue;
    let negated = false;
    if (d.startsWith('~')) {
      negated = true;
      d = d.slice(1);
    }
    if (d.startsWith('/') || d.includes('*') && !d.endsWith('.*')) return null; // regex / wildcard domains unsupported
    const check = d.endsWith('.*') ? `${d.slice(0, -2)}.com` : d;
    if (!isValidHostname(check) && !/^[a-z0-9-]+$/.test(check.replace(/\.com$/, ''))) return null;
    (negated ? neg : pos).push(d);
  }
  return { pos, neg };
}

/** Split `+js(...)` arguments on unescaped commas, honouring quotes. */
export function parseScriptletArgs(body: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '\\' && i + 1 < body.length) {
      const n = body[i + 1]!;
      if (n === ',' || n === '"' || n === "'" || n === '\\') {
        cur += n;
        i++;
        continue;
      }
      cur += c;
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if ((c === '"' || c === "'") && cur.trim() === '') {
      quote = c;
      cur = '';
      continue;
    }
    if (c === ',') {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

function parseCosmetic(line: string): ParsedAndroidLine | null {
  const m = COSMETIC_RE.exec(line);
  if (!m) return null;
  const [, domainPart = '', sep = '', body = ''] = m;
  const domains = parseDomainList(domainPart, ',');
  if (!domains) return { kind: 'skip', reason: 'unsupported' };

  if (body.startsWith('+js(')) {
    if (sep !== '##') return { kind: 'skip', reason: 'unsupported' }; // scriptlet exceptions not modelled
    if (domains.pos.length === 0) return { kind: 'skip', reason: 'unsupported' }; // generic scriptlets are invalid in uBO
    const inner = body.slice(4, body.endsWith(')') ? -1 : undefined);
    const args = parseScriptletArgs(inner);
    let name = (args.shift() ?? '').trim();
    if (!name) return { kind: 'skip', reason: 'unsupported' };
    name = name.replace(/\.js$/, '');
    return { kind: 'scriptlet', domains: domains.pos, name, args };
  }

  if (sep === '##' || sep === '#@#' || sep === '#?#' || sep === '#@?#') {
    let selector = body.trim().replace(/:-abp-has\(/g, ':has(');
    if (!isSupportedSelector(selector)) return { kind: 'skip', reason: 'unsupported' };
    selector = selector.trim();
    return { kind: 'cosmetic', domains: domains.pos, negDomains: domains.neg, selector, unhide: sep.includes('@') };
  }
  return { kind: 'skip', reason: 'unsupported' };
}

/** Index of the `$` that starts the options, or -1. */
function findOptionsIndex(body: string): number {
  const idx = body.lastIndexOf('$');
  if (idx <= 0 && !body.startsWith('$')) return idx;
  const opts = body.slice(idx + 1);
  if (!/^~?[a-z0-9_-]+(?:=|,|$)/i.test(opts)) return -1;
  return idx;
}

/** `/pagead/` style regex that is really a literal substring -> plain pattern. */
function literalFromTrivialRegex(re: string): string | null {
  const unescaped = re.replace(/\\([/.\-_])/g, '$1');
  if (/^[a-z0-9/_.\-=&]+$/i.test(unescaped)) return unescaped.toLowerCase();
  return null;
}

function parseNetwork(line: string): ParsedAndroidLine {
  let isException = false;
  let body = line;
  if (body.startsWith('@@')) {
    isException = true;
    body = body.slice(2);
  }
  let pattern = body;
  let optionsRaw = '';

  if (body.startsWith('/')) {
    // Possible regex rule: /re/ or /re/$opts
    const m = /^\/(.+)\/(?:\$(.+))?$/.exec(body);
    if (m && (m[2] === undefined || /^~?[a-z0-9_-]+(?:=|,|$)/i.test(m[2]))) {
      const lit = literalFromTrivialRegex(m[1]!);
      if (lit === null) return { kind: 'skip', reason: 'unsupported' };
      pattern = lit;
      optionsRaw = m[2] ?? '';
    } else {
      const idx = findOptionsIndex(body);
      if (idx !== -1) {
        pattern = body.slice(0, idx);
        optionsRaw = body.slice(idx + 1);
      }
    }
  } else {
    const idx = findOptionsIndex(body);
    if (idx !== -1) {
      pattern = body.slice(0, idx);
      optionsRaw = body.slice(idx + 1);
    }
  }

  let thirdParty: boolean | null = null;
  const domains: string[] = [];
  const excludedDomains: string[] = [];
  const posTypes = new Set<CanonicalResourceType>();
  const negTypes = new Set<CanonicalResourceType>();
  let hasNonIgnoredOption = false;

  if (optionsRaw) {
    for (const rawOpt of optionsRaw.split(',')) {
      const opt = rawOpt.trim();
      if (!opt) continue;
      const eq = opt.indexOf('=');
      let name = (eq === -1 ? opt : opt.slice(0, eq)).toLowerCase();
      const value = eq === -1 ? '' : opt.slice(eq + 1);
      let neg = false;
      if (name.startsWith('~')) {
        neg = true;
        name = name.slice(1);
      }
      if (UNSUPPORTED_OPTIONS.has(name)) return { kind: 'skip', reason: 'unsupported' };
      if (name === 'redirect' && isException) return { kind: 'skip', reason: 'unsupported' };
      if (IGNORED_OPTIONS.has(name)) continue;
      hasNonIgnoredOption = true;
      if (name === 'third-party' || name === '3p') {
        thirdParty = !neg;
      } else if (name === 'first-party' || name === '1p') {
        thirdParty = neg;
      } else if (name === 'domain' || name === 'from') {
        const list = parseDomainList(value, '|');
        if (!list) return { kind: 'skip', reason: 'unsupported' };
        domains.push(...list.pos);
        excludedDomains.push(...list.neg);
      } else if (name === 'badfilter') {
        return { kind: 'skip', reason: 'invalid' }; // handled in the pre-pass
      } else if (TYPE_ALIASES[name]) {
        (neg ? negTypes : posTypes).add(TYPE_ALIASES[name]!);
      } else {
        return { kind: 'skip', reason: 'unsupported' };
      }
    }
  }

  // Normalize the pattern.
  let p = pattern.trim().toLowerCase().replace(/\*{2,}/g, '*');
  if (!p.startsWith('|')) p = p.replace(/^\*+/, '');
  if (!p.endsWith('|')) p = p.replace(/\*+$/, '');
  if (p.includes(' ')) return { kind: 'skip', reason: 'invalid' };

  // Plain host rule -> domain list.
  const hostRule = /^\|\|([a-z0-9._-]+)(?:\^\|?|\^)?$/.exec(p);
  if (hostRule && !hasNonIgnoredOption && isValidHostname(hostRule[1]!)) {
    return isException ? { kind: 'exceptionDomain', domain: hostRule[1]! } : { kind: 'blockedDomain', domain: hostRule[1]! };
  }

  if (p === '' && domains.length === 0 && thirdParty === null && posTypes.size === 0) {
    return { kind: 'skip', reason: 'invalid' }; // would match everything
  }
  if (p === '|' || p === '||') return { kind: 'skip', reason: 'invalid' };

  let resourceTypes: CanonicalResourceType[] = [];
  if (posTypes.size > 0 || negTypes.size > 0) {
    const base = posTypes.size > 0 ? [...posTypes] : [...ALL_RESOURCE_TYPES];
    resourceTypes = base.filter((t) => !negTypes.has(t));
    if (resourceTypes.length === 0) return { kind: 'skip', reason: 'unsupported' };
    resourceTypes.sort(cmp);
  }

  const rule: AndroidUrlRule = {
    pattern: p,
    token: computeToken(p),
    isException,
    thirdParty,
    domains: [...new Set(domains)].sort(cmp),
    excludedDomains: [...new Set(excludedDomains)].sort(cmp),
    resourceTypes,
  };
  return { kind: 'url', rule };
}

/** Parse one (already preprocessed) filter line. */
export function parseAndroidLine(rawLine: string): ParsedAndroidLine {
  const line = rawLine.trim();
  if (!line || line.startsWith('!') || line.startsWith('[')) return { kind: 'skip', reason: 'comment' };
  if (line.startsWith('#') && !/^#@?[?$%]?#/.test(line)) return { kind: 'skip', reason: 'comment' };

  const hosts = /^(?:0\.0\.0\.0|127\.0\.0\.1)\s+([^\s#]+)/.exec(line);
  if (hosts) {
    const d = hosts[1]!.toLowerCase();
    return isValidHostname(d) ? { kind: 'blockedDomain', domain: d } : { kind: 'skip', reason: 'invalid' };
  }

  if (!line.startsWith('||') && !line.startsWith('|') && !line.startsWith('@@')) {
    const cos = parseCosmetic(line);
    if (cos) return cos;
  }
  if (line.includes('$$') || line.includes('$@$')) return { kind: 'skip', reason: 'unsupported' }; // HTML filters
  return parseNetwork(line);
}

/* -------------------------------------------------------------------------- */
/* Compilation                                                                 */
/* -------------------------------------------------------------------------- */

function badfilterKey(line: string): string | null {
  const idx = line.lastIndexOf('$');
  if (idx === -1) return null;
  const opts = line.slice(idx + 1).split(',');
  const rest = opts.filter((o) => o.trim().toLowerCase() !== 'badfilter');
  if (rest.length === opts.length) return null;
  return rest.length ? `${line.slice(0, idx)}$${rest.join(',')}` : line.slice(0, idx);
}

/**
 * Drops entries of `ordered` that a proper parent in the same list already
 * covers, for matchers that look up a host and every parent domain. An entry
 * is kept when an `opposing` entry (an exception, when pruning blocks; a
 * block, when pruning exceptions) sits at the entry itself or between it and
 * that parent (e.g. `||ad.com^` + `@@||good.ad.com^` keeps `||bad.good.ad.com^`).
 * So the result is exact both for matchers where any matching exception wins
 * (the TS reference and the Kotlin engine) and for nearest-label-wins
 * matchers.
 *
 * `ordered` is in priority order (earlier = kept first under a size cap). A
 * kept parent inherits the best priority of the entries it covers, so a later
 * cap never drops coverage that a higher-priority entry provided. `kept` comes
 * back in that order.
 */
export function pruneRedundantSubdomains(ordered: readonly string[], opposing: ReadonlySet<string>): { kept: string[]; removed: number } {
  const rank = new Map<string, number>();
  for (const d of ordered) if (!rank.has(d)) rank.set(d, rank.size);
  const cover = new Map<string, string>(); // redundant entry -> nearest parent entry
  for (const d of rank.keys()) {
    if (opposing.has(d)) continue;
    let h = d;
    for (let dot = h.indexOf('.'); dot !== -1; dot = h.indexOf('.')) {
      h = h.slice(dot + 1);
      if (opposing.has(h)) break;
      if (rank.has(h)) {
        cover.set(d, h);
        break;
      }
    }
  }
  // Each redundant entry resolves to a kept parent: none of the levels in between holds an opposing entry.
  const best = new Map<string, number>();
  for (const [d, r] of rank) {
    let root = d;
    for (let next = cover.get(root); next !== undefined; next = cover.get(root)) root = next;
    if (!best.has(root)) best.set(root, r); // ranks ascend, so the first one is the best
  }
  const kept = [...best.keys()].sort((a, b) => best.get(a)! - best.get(b)!);
  return { kept, removed: rank.size - kept.length };
}

/** `||host/...`: every (canonical) URL it matches has `host` or a subdomain of it as hostname. */
function slashAnchoredHost(pattern: string): string | null {
  if (!pattern.startsWith('||')) return null;
  const slash = pattern.indexOf('/', 2);
  if (slash === -1) return null;
  const host = pattern.slice(2, slash);
  return isValidHostname(host) ? host : null;
}

/** `domains` plus every parent of each of them. */
function withParents(domains: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const d of domains) {
    let h = d;
    for (;;) {
      if (out.has(h)) break;
      out.add(h);
      const dot = h.indexOf('.');
      if (dot === -1) break;
      h = h.slice(dot + 1);
    }
  }
  return out;
}

/**
 * True when a block rule anchored at `host` (`||host/...`) can never decide a
 * request: `host` or a parent of it is a blocked domain, and no exception
 * domain is at, below, or between them. Every matcher checks blockedDomains
 * before or instead of URL block rules, so such a request is already blocked.
 */
function isShadowedByDomainBlock(
  host: string,
  blocked: ReadonlySet<string>,
  exceptions: ReadonlySet<string>,
  exceptionsAndParents: ReadonlySet<string>,
): boolean {
  if (exceptionsAndParents.has(host)) return false; // an exception at or below the anchor
  let h = host;
  for (;;) {
    if (exceptions.has(h)) return false;
    if (blocked.has(h)) return true;
    const dot = h.indexOf('.');
    if (dot === -1) return false;
    h = h.slice(dot + 1);
  }
}

interface CosmeticEntry {
  hide: string[];
  unhide: string[];
}

function cosmeticKeyDepth(key: string): number {
  let n = 0;
  for (let i = key.indexOf('.'); i !== -1; i = key.indexOf('.', i + 1)) n++;
  return n;
}

/**
 * Keys that apply to every host `key` applies to: hostname parents for a
 * hostname (`a.b.com` -> `b.com`, `com`), entity parents for an entity
 * (`a.b.*` -> `b.*`). Hostnames and entities are never mixed, because the
 * Kotlin engine ignores entity keys.
 */
function parentCosmeticKeys(key: string): string[] {
  const entity = key.endsWith('.*');
  let base = entity ? key.slice(0, -2) : key;
  const out: string[] = [];
  for (let dot = base.indexOf('.'); dot !== -1; dot = base.indexOf('.')) {
    base = base.slice(dot + 1);
    out.push(entity ? `${base}.*` : base);
  }
  return out;
}

/**
 * `cosmeticByDomain` for `keys`, with no-op entries removed. A host's
 * selectors are global + the hide lists of all its keys, minus the unhide
 * lists of all its keys. So it is exact to:
 *  - drop a hide selector that an emitted parent key already hides;
 *  - drop an unhide selector that nothing (global or any key) hides;
 *  - omit keys left empty.
 * Global selectors are deliberately not removed from keys, so callers that
 * pass `includeGlobal: false` keep every site-specific selector.
 */
function buildCosmeticByDomain(
  keys: readonly string[],
  entries: ReadonlyMap<string, CosmeticEntry>,
  globalHide: readonly string[],
  maxSelectorsPerDomain: number,
): { byDomain: AndroidRulesetV1['cosmeticByDomain']; redundant: number } {
  const emitted = new Set(keys);
  const parentsFirst = keys.map((k, i) => ({ k, i, depth: cosmeticKeyDepth(k) })).sort((a, b) => a.depth - b.depth || a.i - b.i);
  const hides = new Map<string, Set<string>>();
  let redundant = 0;
  for (const { k } of parentsFirst) {
    const parentHides: Set<string>[] = [];
    for (const p of parentCosmeticKeys(k)) {
      const set = emitted.has(p) ? hides.get(p) : undefined;
      if (set && set.size > 0) parentHides.push(set);
    }
    const kept = new Set<string>();
    for (const s of entries.get(k)!.hide) {
      if (parentHides.some((set) => set.has(s))) redundant++;
      else if (kept.size < maxSelectorsPerDomain) kept.add(s);
    }
    hides.set(k, kept);
  }
  const hiddenSomewhere = new Set(globalHide);
  for (const set of hides.values()) for (const s of set) hiddenSomewhere.add(s);

  const byDomain: AndroidRulesetV1['cosmeticByDomain'] = {};
  for (const k of keys.slice().sort(cmp)) {
    const hide = [...hides.get(k)!].sort(cmp);
    const unhide: string[] = [];
    for (const s of entries.get(k)!.unhide) {
      if (hiddenSomewhere.has(s)) unhide.push(s);
      else redundant++;
    }
    if (hide.length === 0 && unhide.length === 0) continue;
    byDomain[k] = { hide, unhide: unhide.sort(cmp) };
  }
  return { byDomain, redundant };
}

/** Locale-independent string comparison (deterministic across machines). */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ruleKey(r: AndroidUrlRule): string {
  return `${r.isException ? '@' : ''}${r.pattern}|${r.thirdParty}|${r.domains.join(',')}|${r.excludedDomains.join(',')}|${r.resourceTypes.join(',')}`;
}

function resolveGeneratedAt(explicit?: string): string {
  if (explicit) return explicit;
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch && /^\d+$/.test(epoch)) return new Date(Number(epoch) * 1000).toISOString();
  return new Date().toISOString();
}

interface Collected {
  blocked: string[]; // insertion order = priority
  exceptions: Set<string>;
  urlRules: AndroidUrlRule[];
  cosmeticGlobal: string[];
  globalUnhide: Set<string>;
  byDomain: Map<string, { hide: string[]; unhide: string[] }>;
  scriptlets: Map<string, Array<{ name: string; args: string[] }>>;
}

function sortedRecord<T>(map: Map<string, T>, keys: string[]): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of keys.slice().sort(cmp)) out[k] = map.get(k)!;
  return out;
}

/**
 * Compile preprocessed (target `android`) ABP/uBO filter text plus rule
 * configs into an `AndroidRulesetV1`. Deterministic for a given input.
 */
export function compileAndroid(text: string, options: CompileAndroidOptions): CompileAndroidResult {
  const limits: AndroidLimits = { ...DEFAULT_ANDROID_LIMITS, ...(options.limits ?? {}) };
  const guarded = applyGuard(text);
  const lines = guarded.text.split('\n');

  // Pre-pass: $badfilter.
  const badfiltered = new Set<string>();
  for (const l of lines) {
    const k = badfilterKey(l.trim());
    if (k) badfiltered.add(k);
  }

  const c: Collected = {
    blocked: [],
    exceptions: new Set(),
    urlRules: [],
    cosmeticGlobal: [],
    globalUnhide: new Set(),
    byDomain: new Map(),
    scriptlets: new Map(),
  };
  const seenBlocked = new Set<string>();
  const seenRules = new Set<string>();
  const seenGlobal = new Set<string>();
  let unsupported = 0;
  let badfilterCount = 0;
  let droppedByGuard = guarded.dropped.length;

  const entry = (d: string): { hide: string[]; unhide: string[] } => {
    let e = c.byDomain.get(d);
    if (!e) {
      e = { hide: [], unhide: [] };
      c.byDomain.set(d, e);
    }
    return e;
  };
  const addBlocked = (d: string): void => {
    if (!seenBlocked.has(d)) {
      seenBlocked.add(d);
      c.blocked.push(d);
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (badfiltered.has(line)) {
      badfilterCount++;
      continue;
    }
    const parsed = parseAndroidLine(line);
    switch (parsed.kind) {
      case 'skip':
        if (parsed.reason !== 'comment') unsupported++;
        break;
      case 'blockedDomain':
        addBlocked(parsed.domain);
        break;
      case 'exceptionDomain':
        c.exceptions.add(parsed.domain);
        break;
      case 'url': {
        const k = ruleKey(parsed.rule);
        if (!seenRules.has(k)) {
          seenRules.add(k);
          c.urlRules.push(parsed.rule);
        }
        break;
      }
      case 'cosmetic': {
        const { selector, unhide, domains, negDomains } = parsed;
        if (domains.length === 0) {
          if (unhide) {
            if (negDomains.length === 0) c.globalUnhide.add(selector);
          } else {
            if (!seenGlobal.has(selector)) {
              seenGlobal.add(selector);
              c.cosmeticGlobal.push(selector);
            }
            for (const d of negDomains) entry(d).unhide.push(selector);
          }
        } else {
          for (const d of domains) (unhide ? entry(d).unhide : entry(d).hide).push(selector);
          if (!unhide) for (const d of negDomains) entry(d).unhide.push(selector);
        }
        break;
      }
      case 'scriptlet': {
        for (const d of parsed.domains) {
          let arr = c.scriptlets.get(d);
          if (!arr) {
            arr = [];
            c.scriptlets.set(d, arr);
          }
          arr.push({ name: parsed.name, args: parsed.args });
        }
        break;
      }
    }
  }

  for (const d of options.extraBlockedDomains ?? []) {
    const host = d.trim().toLowerCase();
    if (!isValidHostname(host)) continue;
    if (isUnsafeFilterLine(`||${host}^`)) {
      droppedByGuard++;
      continue;
    }
    addBlocked(host);
  }

  // Domain-level redundancy: a host is matched together with all of its parents.
  const blockedPrune = pruneRedundantSubdomains(c.blocked, c.exceptions);
  const exceptionPrune = pruneRedundantSubdomains([...c.exceptions], seenBlocked);
  const blockedOrdered = blockedPrune.kept;
  const exceptionDomains = exceptionPrune.kept.sort(cmp);
  const exceptionsAndParents = withParents(c.exceptions);
  const globalFiltered = c.cosmeticGlobal.filter((s) => !c.globalUnhide.has(s));

  // Per-domain cosmetic entries: dedupe, unhide wins. Parent/no-op pruning and caps happen in build().
  const cosmeticEntries = new Map<string, CosmeticEntry>();
  const cosmeticKeys: string[] = [];
  for (const [d, e] of c.byDomain) {
    const unhide = [...new Set(e.unhide)];
    const unhideSet = new Set(unhide);
    const hide = [...new Set(e.hide)].filter((s) => !unhideSet.has(s));
    if (hide.length === 0 && unhide.length === 0) continue;
    cosmeticEntries.set(d, { hide, unhide });
    cosmeticKeys.push(d);
  }
  const scriptletKeys: string[] = [];
  for (const [d, arr] of c.scriptlets) {
    const seen = new Set<string>();
    const uniq = arr.filter((s) => {
      const k = JSON.stringify([s.name, s.args]);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    uniq.sort((a, b) => (a.name === b.name ? cmp(JSON.stringify(a.args), JSON.stringify(b.args)) : cmp(a.name, b.name)));
    c.scriptlets.set(d, uniq);
    scriptletKeys.push(d);
  }

  // Exception URL rules are small and important for unbreaking: keep them first.
  const exceptionRules = c.urlRules.filter((r) => r.isException);
  const blockRules = c.urlRules.filter((r) => !r.isException);
  const anchoredHosts = new Map<AndroidUrlRule, string | null>(blockRules.map((r) => [r, slashAnchoredHost(r.pattern)]));
  const candidates = new Map<AndroidUrlRule, TokenCandidate[]>(c.urlRules.map((r) => [r, tokenCandidates(r.pattern)]));
  const generatedAt = resolveGeneratedAt(options.generatedAt);

  let caps = {
    blockedDomains: limits.maxBlockedDomains,
    urlRules: limits.maxUrlRules,
    cosmeticGlobal: limits.maxCosmeticGlobal,
    cosmeticDomains: limits.maxCosmeticDomains,
    scriptletDomains: limits.maxScriptletDomains,
  };

  const build = () => {
    const blockedDomains = blockedOrdered.slice(0, caps.blockedDomains);
    const blockedSet = new Set(blockedDomains);
    const liveBlockRules = blockRules.filter((r) => {
      const host = anchoredHosts.get(r);
      return !host || !isShadowedByDomainBlock(host, blockedSet, c.exceptions, exceptionsAndParents);
    });
    const liveRules = [...exceptionRules, ...liveBlockRules];
    const kept = liveRules.slice(0, caps.urlRules);

    // Bucket each rule under its rarest safe token across the emitted rules.
    const docFreq = new Map<string, number>();
    for (const r of kept) for (const cand of candidates.get(r)!) docFreq.set(cand.token, (docFreq.get(cand.token) ?? 0) + 1);
    const urlRules = kept.map((r) => {
      const token = pickToken(candidates.get(r)!, docFreq);
      return token === r.token ? r : { ...r, token };
    });
    urlRules.sort((a, b) => (a.isException === b.isException ? cmp(a.pattern, b.pattern) || cmp(ruleKey(a), ruleKey(b)) : a.isException ? -1 : 1));

    const cosmeticGlobal = globalFiltered.slice(0, caps.cosmeticGlobal);
    const cosmetic = buildCosmeticByDomain(cosmeticKeys.slice(0, caps.cosmeticDomains), cosmeticEntries, cosmeticGlobal, limits.maxSelectorsPerDomain);
    const ruleset: AndroidRulesetV1 = {
      version: 1,
      generatedAt,
      degraded: options.degraded ?? false,
      blockedDomains: blockedDomains.sort(cmp),
      exceptionDomains,
      urlRules,
      trackingParams: options.trackingParams,
      httpsFirst: options.httpsFirst,
      mediaHosts: options.mediaHosts,
      cosmeticGlobal: cosmeticGlobal.sort(cmp),
      cosmeticByDomain: cosmetic.byDomain,
      scriptletsByDomain: sortedRecord(c.scriptlets, scriptletKeys.slice(0, caps.scriptletDomains)),
    };
    return {
      ruleset,
      redundantUrlRules: blockRules.length - liveBlockRules.length,
      truncatedUrlRules: liveRules.length - kept.length,
      redundantCosmetics: cosmetic.redundant,
    };
  };

  let built = build();
  let json = JSON.stringify(built.ruleset);
  let bytes = Buffer.byteLength(json, 'utf8');
  for (let i = 0; i < 25 && bytes > limits.maxBytes; i++) {
    const shrink = (n: number, actual: number): number => Math.max(0, Math.floor(Math.min(n, actual) * 0.85));
    caps = {
      blockedDomains: shrink(caps.blockedDomains, blockedOrdered.length),
      urlRules: Math.max(exceptionRules.length, shrink(caps.urlRules, c.urlRules.length)),
      cosmeticGlobal: shrink(caps.cosmeticGlobal, globalFiltered.length),
      cosmeticDomains: shrink(caps.cosmeticDomains, cosmeticKeys.length),
      scriptletDomains: shrink(caps.scriptletDomains, scriptletKeys.length),
    };
    built = build();
    json = JSON.stringify(built.ruleset);
    bytes = Buffer.byteLength(json, 'utf8');
  }

  const ruleset = built.ruleset;
  const stats: AndroidCompileStats = {
    inputLines: lines.length,
    droppedByGuard,
    badfiltered: badfilterCount,
    unsupported,
    redundantSubdomains: blockedPrune.removed,
    redundantExceptionDomains: exceptionPrune.removed,
    redundantUrlRules: built.redundantUrlRules,
    redundantCosmetics: built.redundantCosmetics,
    truncated: {
      blockedDomains: Math.max(0, blockedOrdered.length - ruleset.blockedDomains.length),
      urlRules: Math.max(0, built.truncatedUrlRules),
      cosmeticGlobal: Math.max(0, globalFiltered.length - ruleset.cosmeticGlobal.length),
      cosmeticDomains: Math.max(0, cosmeticKeys.length - Math.min(caps.cosmeticDomains, cosmeticKeys.length)),
      scriptletDomains: Math.max(0, scriptletKeys.length - Object.keys(ruleset.scriptletsByDomain).length),
    },
    bytes,
  };
  return { ruleset, json, stats };
}

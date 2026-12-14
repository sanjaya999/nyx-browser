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
  maxBlockedDomains: 150_000,
  maxUrlRules: 25_000,
  maxCosmeticGlobal: 15_000,
  maxCosmeticDomains: 25_000,
  maxSelectorsPerDomain: 256,
  maxScriptletDomains: 10_000,
  maxSelectorLength: 1_000,
  maxBytes: 5_900_000,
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
  redundantSubdomains: number;
  truncated: { blockedDomains: number; urlRules: number; cosmeticGlobal: number; cosmeticDomains: number; scriptletDomains: number };
  bytes: number;
}

export interface CompileAndroidResult {
  ruleset: AndroidRulesetV1;
  /** Compact JSON (what ships as ruleset.v1.json). */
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
 * Longest `[a-z0-9]{3,}` run of the pattern that is bounded on both sides by
 * something that is guaranteed to be a non-`[a-z0-9]` char in the URL (a
 * literal separator, `^`, or an anchor), so the run appears as a whole token
 * of any matching URL. Returns `""` when no such run exists.
 */
export function computeToken(pattern: string): string {
  let p = pattern;
  let leftAnchored = false;
  let rightAnchored = false;
  if (p.startsWith('||')) {
    p = p.slice(2);
    leftAnchored = true;
  } else if (p.startsWith('|')) {
    p = p.slice(1);
    leftAnchored = true;
  }
  if (p.endsWith('|')) {
    p = p.slice(0, -1);
    rightAnchored = true;
  }
  let best = '';
  const re = /[a-z0-9]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p)) !== null) {
    const run = m[0];
    if (run.length < 3 || run.length <= best.length) continue;
    const start = m.index;
    const end = start + run.length;
    const before = start === 0 ? (leftAnchored ? '|' : null) : p[start - 1]!;
    const after = end === p.length ? (rightAnchored ? '|' : null) : p[end]!;
    if (before === null || after === null || before === '*' || after === '*') continue;
    best = run;
  }
  return best;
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
  '[-ext-',
  '{',
  '}',
];

/** True for selectors Chromium can evaluate natively (`:has()` included). */
export function isSupportedSelector(sel: string, maxLength = DEFAULT_ANDROID_LIMITS.maxSelectorLength): boolean {
  if (sel.length === 0 || sel.length > maxLength) return false;
  if (sel.startsWith('+js(') || sel.startsWith('^') || sel.startsWith('$')) return false;
  const lower = sel.toLowerCase();
  for (const part of UNSUPPORTED_SELECTOR_PARTS) if (lower.includes(part)) return false;
  if (/<\/?style|<\/?script/i.test(sel)) return false;
  return true;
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

function stripRedundantSubdomains(domains: Set<string>): { kept: string[]; removed: number } {
  const kept: string[] = [];
  let removed = 0;
  for (const d of domains) {
    let redundant = false;
    let h = d;
    for (;;) {
      const dot = h.indexOf('.');
      if (dot === -1) break;
      h = h.slice(dot + 1);
      if (!h.includes('.')) break;
      if (domains.has(h)) {
        redundant = true;
        break;
      }
    }
    if (redundant) removed++;
    else kept.push(d);
  }
  return { kept, removed };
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

  // Domain-level deduplication.
  const dedup = stripRedundantSubdomains(new Set(c.blocked));
  const keptSet = new Set(dedup.kept);
  const blockedOrdered = c.blocked.filter((d) => keptSet.has(d));
  const globalFiltered = c.cosmeticGlobal.filter((s) => !c.globalUnhide.has(s));

  // Normalize per-domain cosmetic entries (dedupe, unhide wins, cap per domain).
  const cosmeticKeys: string[] = [];
  for (const [d, e] of c.byDomain) {
    const unhide = [...new Set(e.unhide)];
    const unhideSet = new Set(unhide);
    const hide = [...new Set(e.hide)].filter((s) => !unhideSet.has(s)).slice(0, limits.maxSelectorsPerDomain);
    if (hide.length === 0 && unhide.length === 0) continue;
    c.byDomain.set(d, { hide: hide.sort(cmp), unhide: unhide.sort(cmp) });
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
  const generatedAt = resolveGeneratedAt(options.generatedAt);

  let caps = {
    blockedDomains: limits.maxBlockedDomains,
    urlRules: limits.maxUrlRules,
    cosmeticGlobal: limits.maxCosmeticGlobal,
    cosmeticDomains: limits.maxCosmeticDomains,
    scriptletDomains: limits.maxScriptletDomains,
  };

  const build = (): AndroidRulesetV1 => {
    const rules = [...exceptionRules, ...blockRules].slice(0, caps.urlRules);
    rules.sort((a, b) => (a.isException === b.isException ? cmp(a.pattern, b.pattern) || cmp(ruleKey(a), ruleKey(b)) : a.isException ? -1 : 1));
    return {
      version: 1,
      generatedAt,
      degraded: options.degraded ?? false,
      blockedDomains: blockedOrdered.slice(0, caps.blockedDomains).sort(cmp),
      exceptionDomains: [...c.exceptions].sort(cmp),
      urlRules: rules,
      trackingParams: options.trackingParams,
      httpsFirst: options.httpsFirst,
      mediaHosts: options.mediaHosts,
      cosmeticGlobal: globalFiltered.slice(0, caps.cosmeticGlobal).sort(cmp),
      cosmeticByDomain: sortedRecord(c.byDomain, cosmeticKeys.slice(0, caps.cosmeticDomains)),
      scriptletsByDomain: sortedRecord(c.scriptlets, scriptletKeys.slice(0, caps.scriptletDomains)),
    };
  };

  let ruleset = build();
  let json = JSON.stringify(ruleset);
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
    ruleset = build();
    json = JSON.stringify(ruleset);
    bytes = Buffer.byteLength(json, 'utf8');
  }

  const stats: AndroidCompileStats = {
    inputLines: lines.length,
    droppedByGuard,
    badfiltered: badfilterCount,
    unsupported,
    redundantSubdomains: dedup.removed,
    truncated: {
      blockedDomains: Math.max(0, blockedOrdered.length - ruleset.blockedDomains.length),
      urlRules: Math.max(0, c.urlRules.length - ruleset.urlRules.length),
      cosmeticGlobal: Math.max(0, globalFiltered.length - ruleset.cosmeticGlobal.length),
      cosmeticDomains: Math.max(0, cosmeticKeys.length - Object.keys(ruleset.cosmeticByDomain).length),
      scriptletDomains: Math.max(0, scriptletKeys.length - Object.keys(ruleset.scriptletsByDomain).length),
    },
    bytes,
  };
  return { ruleset, json, stats };
}

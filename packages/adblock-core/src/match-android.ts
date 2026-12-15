import { hostInSet, hostMatchesDomainEntry, hostnameOf, hostWithoutPublicSuffix, registrableDomain } from './host-utils';
import type { AndroidRulesetV1, AndroidUrlRule, CanonicalResourceType } from './types';

/**
 * Reference implementation of AndroidRulesetV1 matching. The Kotlin port in
 * `apps/android` must produce identical results for `test/vectors/adblock-match.json`.
 *
 * Algorithm:
 *  1. Only http(s)/ws(s) URLs are considered.
 *  2. blocked = host in blockedDomains (or a parent) OR a block urlRule matches.
 *  3. If blocked and (host in exceptionDomains OR an exception urlRule matches) -> allowed.
 *  urlRules are looked up by token: tokenize the lower-cased URL into
 *  `[a-z0-9]+` runs, check the rules indexed under each run plus the `""`
 *  (wildcard) bucket.
 */

export interface AndroidMatchRequest {
  url: string;
  /** Top-level / frame URL that issued the request. */
  sourceUrl?: string | null;
  /** Canonical type (see CanonicalResourceType); unknown values are treated as `other`. */
  type?: string;
}

export interface AndroidMatchResult {
  blocked: boolean;
  /** What triggered the block (before exceptions were applied). */
  match: 'domain' | 'url' | null;
  /** An exception overrode a block. */
  exception: boolean;
  rule?: AndroidUrlRule;
}

interface CompiledRule {
  rule: AndroidUrlRule;
  /** Compiled on first use; `null` when the pattern is not a valid RegExp. */
  re: RegExp | null | undefined;
  /** `resourceTypes` is non-empty. */
  typed: boolean;
  /** Bit set of `resourceTypes` (unknown names set no bit, so they never match). */
  types: number;
}

const SEPARATOR = '(?:[^a-z0-9_.%-]|$)';

/** Convert a normalized ABP pattern into a RegExp (applied to the lower-cased URL). */
export function patternToRegExp(pattern: string): RegExp {
  let src = '';
  let i = 0;
  let end = pattern.length;
  if (pattern.startsWith('||')) {
    src = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#@]*@)?(?:[^\\/?#]*\\.)?';
    i = 2;
  } else if (pattern.startsWith('|')) {
    src = '^';
    i = 1;
  }
  let endAnchor = false;
  if (end > i && pattern.endsWith('|')) {
    end--;
    endAnchor = true;
  }
  for (; i < end; i++) {
    const ch = pattern[i]!;
    if (ch === '*') src += '.*';
    else if (ch === '^') src += SEPARATOR;
    else src += ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  if (endAnchor) src += '$';
  return new RegExp(src);
}

function normalizeType(t: string | undefined): CanonicalResourceType {
  switch ((t ?? 'other').toLowerCase()) {
    case 'script':
      return 'script';
    case 'image':
    case 'img':
      return 'image';
    case 'stylesheet':
    case 'css':
      return 'stylesheet';
    case 'xmlhttprequest':
    case 'xhr':
    case 'fetch':
      return 'xmlhttprequest';
    case 'subdocument':
    case 'sub_frame':
    case 'frame':
      return 'subdocument';
    case 'media':
      return 'media';
    case 'font':
      return 'font';
    case 'object':
      return 'object';
    case 'ping':
    case 'beacon':
      return 'ping';
    case 'websocket':
      return 'websocket';
    case 'document':
    case 'main_frame':
      return 'document';
    default:
      return 'other';
  }
}

const TYPE_BITS: ReadonlyMap<string, number> = new Map<CanonicalResourceType, number>([
  ['script', 1 << 0],
  ['image', 1 << 1],
  ['stylesheet', 1 << 2],
  ['xmlhttprequest', 1 << 3],
  ['subdocument', 1 << 4],
  ['media', 1 << 5],
  ['font', 1 << 6],
  ['object', 1 << 7],
  ['ping', 1 << 8],
  ['websocket', 1 << 9],
  ['other', 1 << 10],
  ['document', 1 << 11],
]);

/** Shared result for the common "not blocked" case. Frozen: callers must not mutate results. */
const NONE: AndroidMatchResult = Object.freeze({ blocked: false, match: null, exception: false }) as AndroidMatchResult;

const NETWORK_SCHEME = /^(?:https?|wss?):\/\//i;

/** `[a-z0-9]{3,}` runs of the lower-cased URL, in order (repeats included). */
function tokenizeUrl(lowerUrl: string): string[] {
  const out: string[] = [];
  let start = -1;
  for (let i = 0; i <= lowerUrl.length; i++) {
    const c = i < lowerUrl.length ? lowerUrl.charCodeAt(i) : 0;
    if ((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      if (i - start >= 3) out.push(lowerUrl.slice(start, i));
      start = -1;
    }
  }
  return out;
}

/** One-entry memo of the last source URL: consecutive requests usually come from the same page. */
interface SourceMemo {
  url: string | null;
  host: string | null;
  regOf: string | null;
  reg: string;
}

/**
 * Per-request state. The source host and the party are computed only when a
 * candidate rule needs them (most requests are decided without them).
 */
interface MatchContext {
  lowerUrl: string;
  host: string;
  type: CanonicalResourceType;
  typeBit: number;
  sourceUrl: string | null | undefined;
  memo: SourceMemo;
  srcHost: string | null | undefined; // undefined = not computed yet
  thirdParty: boolean | null | undefined; // undefined = not computed yet
}

function srcHostOf(ctx: MatchContext): string | null {
  if (ctx.srcHost === undefined) {
    const url = ctx.sourceUrl;
    if (!url) {
      ctx.srcHost = null;
    } else {
      const memo = ctx.memo;
      if (url !== memo.url) {
        memo.url = url;
        memo.host = hostnameOf(url);
      }
      ctx.srcHost = memo.host;
    }
  }
  return ctx.srcHost;
}

/** true = third-party, false = first-party (or a document), null = unknown. */
function thirdPartyOf(ctx: MatchContext): boolean | null {
  if (ctx.thirdParty === undefined) {
    if (ctx.type === 'document') {
      ctx.thirdParty = false;
    } else {
      const src = srcHostOf(ctx);
      if (!src) {
        ctx.thirdParty = null;
      } else {
        const memo = ctx.memo;
        if (src !== memo.regOf) {
          memo.regOf = src;
          memo.reg = registrableDomain(src);
        }
        ctx.thirdParty = registrableDomain(ctx.host) !== memo.reg;
      }
    }
  }
  return ctx.thirdParty;
}

export class AndroidMatcher {
  private readonly blocked: Set<string>;
  private readonly exceptions: Set<string>;
  private readonly blockIndex = new Map<string, CompiledRule[]>();
  private readonly exceptionIndex = new Map<string, CompiledRule[]>();
  private readonly memo: SourceMemo = { url: null, host: null, regOf: null, reg: '' };

  constructor(ruleset: AndroidRulesetV1) {
    this.blocked = new Set(ruleset.blockedDomains);
    this.exceptions = new Set(ruleset.exceptionDomains);
    for (const rule of ruleset.urlRules) {
      let types = 0;
      for (const t of rule.resourceTypes) types |= TYPE_BITS.get(t) ?? 0;
      const compiled: CompiledRule = { rule, re: undefined, typed: rule.resourceTypes.length > 0, types };
      const index = rule.isException ? this.exceptionIndex : this.blockIndex;
      const bucket = index.get(rule.token);
      if (bucket) bucket.push(compiled);
      else index.set(rule.token, [compiled]);
    }
  }

  match(req: AndroidMatchRequest): AndroidMatchResult {
    // Scheme check on the raw string first, so non-network URLs allocate nothing.
    if (!NETWORK_SCHEME.test(req.url)) return NONE;
    const host = hostnameOf(req.url);
    if (!host) return NONE;
    const type = normalizeType(req.type);
    const lowerUrl = req.url.toLowerCase();
    const tokens = tokenizeUrl(lowerUrl);
    const ctx: MatchContext = {
      lowerUrl,
      host,
      type,
      typeBit: TYPE_BITS.get(type)!,
      sourceUrl: req.sourceUrl,
      memo: this.memo,
      srcHost: undefined,
      thirdParty: undefined,
    };

    let match: AndroidMatchResult['match'] = null;
    let rule: AndroidUrlRule | undefined;
    if (hostInSet(host, this.blocked)) {
      match = 'domain';
    } else {
      const hit = this.findRule(this.blockIndex, tokens, ctx);
      if (hit) {
        match = 'url';
        rule = hit.rule;
      }
    }
    if (!match) return NONE;

    if (hostInSet(host, this.exceptions)) return { blocked: false, match, exception: true, rule };
    const ex = this.findRule(this.exceptionIndex, tokens, ctx);
    if (ex) return { blocked: false, match, exception: true, rule: ex.rule };
    return { blocked: true, match, exception: false, rule };
  }

  private findRule(index: Map<string, CompiledRule[]>, tokens: readonly string[], ctx: MatchContext): CompiledRule | null {
    let visited: CompiledRule[][] | null = null;
    for (const t of tokens) {
      const bucket = index.get(t);
      if (!bucket) continue;
      if (!visited) visited = [bucket];
      else if (visited.includes(bucket)) continue; // token repeated in the URL
      else visited.push(bucket);
      for (const c of bucket) if (this.ruleApplies(c, ctx)) return c;
    }
    const wildcard = index.get('');
    if (wildcard) for (const c of wildcard) if (this.ruleApplies(c, ctx)) return c;
    return null;
  }

  private ruleApplies(c: CompiledRule, ctx: MatchContext): boolean {
    const r = c.rule;
    if (c.typed) {
      if ((c.types & ctx.typeBit) === 0) return false;
    } else if (ctx.type === 'document') {
      return false;
    }
    if (r.thirdParty !== null && r.thirdParty !== thirdPartyOf(ctx)) return false;
    if (r.domains.length > 0) {
      const src = srcHostOf(ctx);
      if (!src) return false;
      if (!r.domains.some((d) => hostMatchesDomainEntry(src, d))) return false;
    }
    if (r.excludedDomains.length > 0) {
      const src = srcHostOf(ctx);
      if (src && r.excludedDomains.some((d) => hostMatchesDomainEntry(src, d))) return false;
    }
    if (c.re === undefined) {
      try {
        c.re = patternToRegExp(r.pattern);
      } catch {
        c.re = null; // not a valid RegExp: the rule never applies
      }
    }
    return c.re !== null && c.re.test(ctx.lowerUrl);
  }
}

export function createAndroidMatcher(ruleset: AndroidRulesetV1): AndroidMatcher {
  return new AndroidMatcher(ruleset);
}

/** Keys of `cosmeticByDomain` / `scriptletsByDomain` that apply to `host`. */
export function cosmeticKeysForHost(host: string): string[] {
  const keys: string[] = [];
  let h = host;
  for (;;) {
    keys.push(h);
    const dot = h.indexOf('.');
    if (dot === -1) break;
    h = h.slice(dot + 1);
  }
  const stripped = hostWithoutPublicSuffix(host);
  if (stripped) {
    let s = stripped;
    for (;;) {
      keys.push(`${s}.*`);
      const dot = s.indexOf('.');
      if (dot === -1) break;
      s = s.slice(dot + 1);
    }
  }
  return keys;
}

export interface AndroidCosmetics {
  /** Selectors to hide (global + host-specific minus unhide). */
  hide: string[];
  scriptlets: Array<{ name: string; args: string[] }>;
}

/** Resolve cosmetic selectors and scriptlets for a page host. */
export function getAndroidCosmetics(ruleset: AndroidRulesetV1, host: string, options: { includeGlobal?: boolean } = {}): AndroidCosmetics {
  const keys = cosmeticKeysForHost(host.toLowerCase());
  const hide = new Set<string>(options.includeGlobal === false ? [] : ruleset.cosmeticGlobal);
  const unhide = new Set<string>();
  const scriptlets: Array<{ name: string; args: string[] }> = [];
  const seenScriptlets = new Set<string>();
  for (const k of keys) {
    // Own keys only: a host label such as `constructor` must not hit Object.prototype.
    const e = Object.hasOwn(ruleset.cosmeticByDomain, k) ? ruleset.cosmeticByDomain[k] : undefined;
    if (e) {
      for (const s of e.hide) hide.add(s);
      for (const s of e.unhide) unhide.add(s);
    }
    const sc = Object.hasOwn(ruleset.scriptletsByDomain, k) ? ruleset.scriptletsByDomain[k] : undefined;
    if (sc) {
      for (const s of sc) {
        const key = JSON.stringify(s);
        if (!seenScriptlets.has(key)) {
          seenScriptlets.add(key);
          scriptlets.push(s);
        }
      }
    }
  }
  for (const u of unhide) hide.delete(u);
  return { hide: [...hide], scriptlets };
}


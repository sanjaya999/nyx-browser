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
  re: RegExp;
  types: Set<string> | null;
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

function tokenizeUrl(lowerUrl: string): Set<string> {
  const out = new Set<string>();
  const re = /[a-z0-9]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lowerUrl)) !== null) if (m[0].length >= 3) out.add(m[0]);
  return out;
}

export class AndroidMatcher {
  private readonly blocked: Set<string>;
  private readonly exceptions: Set<string>;
  private readonly blockIndex = new Map<string, CompiledRule[]>();
  private readonly exceptionIndex = new Map<string, CompiledRule[]>();

  constructor(ruleset: AndroidRulesetV1) {
    this.blocked = new Set(ruleset.blockedDomains);
    this.exceptions = new Set(ruleset.exceptionDomains);
    for (const rule of ruleset.urlRules) {
      let re: RegExp;
      try {
        re = patternToRegExp(rule.pattern);
      } catch {
        continue;
      }
      const compiled: CompiledRule = { rule, re, types: rule.resourceTypes.length ? new Set(rule.resourceTypes) : null };
      const index = rule.isException ? this.exceptionIndex : this.blockIndex;
      const bucket = index.get(rule.token);
      if (bucket) bucket.push(compiled);
      else index.set(rule.token, [compiled]);
    }
  }

  match(req: AndroidMatchRequest): AndroidMatchResult {
    const none: AndroidMatchResult = { blocked: false, match: null, exception: false };
    const lowerUrl = req.url.toLowerCase();
    if (!/^(?:https?|wss?):\/\//.test(lowerUrl)) return none;
    const host = hostnameOf(req.url);
    if (!host) return none;
    const type = normalizeType(req.type);
    const srcHost = req.sourceUrl ? hostnameOf(req.sourceUrl) : null;
    let thirdParty: boolean | null = null;
    if (srcHost && type !== 'document') thirdParty = registrableDomain(host) !== registrableDomain(srcHost);
    else if (type === 'document') thirdParty = false;

    const tokens = tokenizeUrl(lowerUrl);
    const ctx = { lowerUrl, type, thirdParty, srcHost };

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
    if (!match) return none;

    if (hostInSet(host, this.exceptions)) return { blocked: false, match, exception: true, rule };
    const ex = this.findRule(this.exceptionIndex, tokens, ctx);
    if (ex) return { blocked: false, match, exception: true, rule: ex.rule };
    return { blocked: true, match, exception: false, rule };
  }

  private findRule(
    index: Map<string, CompiledRule[]>,
    tokens: Set<string>,
    ctx: { lowerUrl: string; type: CanonicalResourceType; thirdParty: boolean | null; srcHost: string | null },
  ): CompiledRule | null {
    const check = (bucket: CompiledRule[] | undefined): CompiledRule | null => {
      if (!bucket) return null;
      for (const c of bucket) if (this.ruleApplies(c, ctx)) return c;
      return null;
    };
    for (const t of tokens) {
      const hit = check(index.get(t));
      if (hit) return hit;
    }
    return check(index.get(''));
  }

  private ruleApplies(
    c: CompiledRule,
    ctx: { lowerUrl: string; type: CanonicalResourceType; thirdParty: boolean | null; srcHost: string | null },
  ): boolean {
    const r = c.rule;
    if (c.types) {
      if (!c.types.has(ctx.type)) return false;
    } else if (ctx.type === 'document') {
      return false;
    }
    if (r.thirdParty !== null && r.thirdParty !== ctx.thirdParty) return false;
    if (r.domains.length > 0) {
      if (!ctx.srcHost) return false;
      if (!r.domains.some((d) => hostMatchesDomainEntry(ctx.srcHost!, d))) return false;
    }
    if (r.excludedDomains.length > 0 && ctx.srcHost) {
      if (r.excludedDomains.some((d) => hostMatchesDomainEntry(ctx.srcHost!, d))) return false;
    }
    return c.re.test(ctx.lowerUrl);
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
    const e = ruleset.cosmeticByDomain[k];
    if (e) {
      for (const s of e.hide) hide.add(s);
      for (const s of e.unhide) unhide.add(s);
    }
    const sc = ruleset.scriptletsByDomain[k];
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


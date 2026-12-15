import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.NYX_FILTERS = 'seed';

import {
  INJECTABLES,
  INJECTABLES_DIR,
  PACKAGE_ROOT,
  VECTORS_DIR,
  applyGuard,
  buildBundle,
  buildTargetText,
  cleanUrl,
  compileAndroid,
  compileDesktop,
  computeToken,
  createAndroidMatcher,
  decideHttpsUpgrade,
  deserializeDesktopEngine,
  evaluateCondition,
  fetchAllLists,
  getAndroidCosmetics,
  isFallbackError,
  isIpInRanges,
  isSupportedSelector,
  isUnsafeFilterLine,
  loadRuleConfigs,
  matchDesktop,
  parseAndroidLine,
  preprocess,
  pruneRedundantSubdomains,
  readSeedDomains,
  resolveFilterMode,
  shouldUpgradeToHttps,
  tokenCandidates,
  upgradeUrl,
  validateListText,
  GENERIC_TOKENS,
  type AndroidRulesetV1,
  type FetchAllResult,
  type FetchLike,
} from '../src/index';
import { httpSchemeOf } from '../src/host-utils';
import { FILTER_SOURCES } from '../src/sources';

interface UrlCleanCase {
  name: string;
  input: string;
  expected: string;
  removed: string[];
}
interface HttpsCase {
  name: string;
  input: string;
  fallbackHosts: string[];
  expectUpgrade: boolean;
  expectedUrl: string;
}
interface MatchCase {
  name: string;
  url: string;
  sourceUrl: string;
  type: string;
  expectBlocked: boolean;
}

function vectors<T>(file: string): T[] {
  return (JSON.parse(fs.readFileSync(path.join(VECTORS_DIR, file), 'utf8')) as { cases: T[] }).cases;
}

const configs = loadRuleConfigs();

/** Domain-list decision for `host`: "any" = any matching exception wins (TS + Kotlin matchers), "nearest" = nearest label wins. */
function domainDecision(host: string, blocked: ReadonlySet<string>, exceptions: ReadonlySet<string>, mode: 'any' | 'nearest'): boolean {
  let blockedHit = false;
  let exceptionHit = false;
  for (let h = host; ; ) {
    if (exceptions.has(h)) {
      if (mode === 'nearest') return false;
      exceptionHit = true;
    }
    if (blocked.has(h)) {
      if (mode === 'nearest') return true;
      blockedHit = true;
    }
    const dot = h.indexOf('.');
    if (dot === -1) break;
    h = h.slice(dot + 1);
  }
  return blockedHit && !exceptionHit;
}

/** Every listed domain, a child of each, and the extra hosts. */
function probeHosts(domains: Iterable<string>, extra: string[] = []): string[] {
  const out = new Set(extra);
  for (const d of domains) {
    out.add(d);
    out.add(`zz.${d}`);
  }
  return [...out];
}

/* -------------------------------------------------------------------------- */

describe('rule configs', () => {
  it('load and contain the required entries', () => {
    const t = configs.trackingParams;
    expect(t.globalPrefixes).toContain('utm_');
    for (const p of ['fbclid', 'gclid', 'msclkid', 'srsltid', '_branch_match_id', 'hsCtaTracking']) expect(t.globalParams).toContain(p);
    expect(t.scopedParams['youtube.com']).toEqual(expect.arrayContaining(['si', 'pp', 'feature']));
    expect(t.exceptHosts).toEqual(expect.arrayContaining(['accounts.google.com', 'ads.google.com', 'analytics.google.com', 'business.facebook.com', 'ads.microsoft.com']));
    expect(configs.httpsFirst.upgradeTimeoutMs).toBeGreaterThan(0);
    expect(configs.mediaHosts.visibilitySpoofExclude).toContain('meet.google.com');
    expect(configs.mediaHosts.knownMediaHosts).toContain('music.youtube.com');
  });
});

/* -------------------------------------------------------------------------- */

describe('url-clean', () => {
  for (const c of vectors<UrlCleanCase>('url-clean.json')) {
    it(c.name, () => {
      const r = cleanUrl(c.input, configs.trackingParams);
      expect(r.url).toBe(c.expected);
      expect(r.removedParams).toEqual(c.removed);
      expect(r.changed).toBe(c.removed.length > 0);
      if (!r.changed) expect(r.url).toBe(c.input);
    });
  }

  it('is idempotent', () => {
    for (const c of vectors<UrlCleanCase>('url-clean.json')) {
      const once = cleanUrl(c.input, configs.trackingParams).url;
      const twice = cleanUrl(once, configs.trackingParams);
      expect(twice.changed).toBe(false);
      expect(twice.url).toBe(once);
    }
  });
});

/* -------------------------------------------------------------------------- */

describe('https-first', () => {
  for (const c of vectors<HttpsCase>('https-first.json')) {
    it(c.name, () => {
      const d = decideHttpsUpgrade(c.input, configs.httpsFirst, c.fallbackHosts);
      expect(d.upgrade).toBe(c.expectUpgrade);
      expect(d.url).toBe(c.expectedUrl);
      expect(shouldUpgradeToHttps(c.input, configs.httpsFirst, new Set(c.fallbackHosts))).toBe(c.expectUpgrade);
    });
  }

  it('matches CIDR ranges for IPv4, IPv6 and IPv4-mapped IPv6', () => {
    const r = configs.httpsFirst.neverUpgradeIpRanges;
    expect(isIpInRanges('192.168.0.1', r)).toBe(true);
    expect(isIpInRanges('172.31.255.255', r)).toBe(true);
    expect(isIpInRanges('172.32.0.1', r)).toBe(false);
    expect(isIpInRanges('8.8.8.8', r)).toBe(false);
    expect(isIpInRanges('fd12:3456::1', r)).toBe(true);
    expect(isIpInRanges('2001:4860:4860::8888', r)).toBe(false);
    expect(isIpInRanges('::ffff:10.1.2.3', r)).toBe(true);
  });

  it('recognises fallback errors from both platforms', () => {
    expect(isFallbackError('net::ERR_SSL_PROTOCOL_ERROR', configs.httpsFirst)).toBe(true);
    expect(isFallbackError('SSL_UNTRUSTED', configs.httpsFirst)).toBe(true);
    expect(isFallbackError('ERR_NAME_NOT_RESOLVED', configs.httpsFirst)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */

describe('hot-path fast exits', () => {
  const RealURL = globalThis.URL;
  let constructed = 0;
  beforeAll(() => {
    class CountingURL extends RealURL {
      constructor(url: string | URL, base?: string | URL) {
        constructed++;
        super(url, base);
      }
    }
    globalThis.URL = CountingURL as typeof URL;
  });
  afterAll(() => {
    globalThis.URL = RealURL;
  });

  it('httpSchemeOf agrees with the WHATWG URL parser', () => {
    const oracle = (s: string): 'http' | 'https' | null => {
      try {
        const p = new RealURL(s).protocol;
        return p === 'http:' ? 'http' : p === 'https:' ? 'https' : null;
      } catch {
        return null;
      }
    };
    const prefixes = ['', ' ', '\t', '\n', '\u0000', '\u001f', '\u00a0', '\ufeff'];
    const schemes = ['http', 'HTTP', 'hTtP', 'https', 'HTTPS', 'ht\ttp', 'htt\np', 'http\r', 'httpss', 'htp', 'ftp', 'h', '', 'http\u017f', '\u212attp', 'ws', 'javascript'];
    const rests = [':', '://', ':\t//', '//', ':example.com', ''];
    const hosts = ['example.com/', 'exa mple.com', '', '[::1]/'];
    let checked = 0;
    for (const p of prefixes) {
      for (const scheme of schemes) {
        for (const rest of rests) {
          for (const host of hosts) {
            const input = p + scheme + rest + host;
            const expected = oracle(input);
            const got = httpSchemeOf(input);
            // A known http(s) scheme must be detected; a detected one may only differ when the URL is invalid anyway.
            if (expected !== null) expect(got, JSON.stringify(input)).toBe(expected);
            else if (got !== null) expect(RealURL.canParse(input), JSON.stringify(input)).toBe(false);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(3000);
    expect(httpSchemeOf('HTTP://Example.COM/')).toBe('http');
    expect(httpSchemeOf('  https://x.example/')).toBe('https');
    expect(httpSchemeOf('data:text/html,x')).toBeNull();
    expect(httpSchemeOf('')).toBeNull();
  });

  it('cleanUrl returns URLs without a query (or not http/https) untouched, without parsing them', () => {
    const inputs = [
      'https://example.com/path',
      'https://example.com/#?utm_source=x',
      'https://example.com/?',
      'https://example.com/?#frag',
      'mailto:someone@example.com?utm_source=1',
      'javascript:void(0)?utm_source=1',
      'data:text/html,a?utm_source=1',
      '//example.com/?utm_source=1',
      'about:blank',
      'not a url',
      '',
    ];
    for (const input of inputs) {
      constructed = 0;
      expect(cleanUrl(input, configs.trackingParams), JSON.stringify(input)).toEqual({ url: input, changed: false, removedParams: [] });
      expect(constructed, JSON.stringify(input)).toBe(0);
    }
    // URLs the parser reads as https still take the full path (the query is kept byte for byte).
    expect(cleanUrl(' HTTPS://example.com/?utm_source=x&a=1', configs.trackingParams)).toEqual({ url: ' HTTPS://example.com/?a=1', changed: true, removedParams: ['utm_source'] });
  });

  it('HTTPS-First decides non-http URLs without parsing them, with the same reason', () => {
    const inputs = [
      'https://example.com/',
      'HTTPS://EXAMPLE.COM/',
      ' https://example.com',
      'https:example.com',
      'ftp://example.com/',
      'ws://example.com/',
      'javascript:alert(1)',
      'about:blank',
      'data:text/plain,x',
      'mailto:a@b.c',
      'httpx://example.com',
      'not a url',
      '//example.com/x',
      '',
    ];
    for (const input of inputs) {
      constructed = 0;
      const reason = RealURL.canParse(input) ? 'not-http' : 'invalid-url';
      expect(decideHttpsUpgrade(input, configs.httpsFirst, ['example.com']), JSON.stringify(input)).toEqual({ upgrade: false, url: input, reason });
      expect(shouldUpgradeToHttps(input, configs.httpsFirst, new Set(['example.com']))).toBe(false);
      expect(upgradeUrl(input, configs.httpsFirst)).toBeNull();
      expect(constructed, JSON.stringify(input)).toBe(0);
    }
    // Anything the parser reads as http: still gets the full decision.
    const canonical = decideHttpsUpgrade('http://example.com/', configs.httpsFirst, []);
    expect(canonical).toEqual({ upgrade: true, url: 'https://example.com/', reason: 'upgrade' });
    for (const input of [' http://example.com/', 'HTTP://Example.COM/', 'ht\ttp://example.com/', '\nhttp://example.com', 'http:example.com']) {
      expect(decideHttpsUpgrade(input, configs.httpsFirst, []), JSON.stringify(input)).toEqual(canonical);
      expect(upgradeUrl(input, configs.httpsFirst)).toBe('https://example.com/');
    }
    for (const fallback of [new Set(['example.com']), new Set(['EXAMPLE.com.']), ['Example.COM']]) {
      expect(decideHttpsUpgrade('http://example.com/', configs.httpsFirst, fallback).reason).toBe('fallback-host');
    }
    expect(decideHttpsUpgrade('http://a.b.test/', configs.httpsFirst).reason).toBe('never-upgrade-host');
    expect(decideHttpsUpgrade('http://neverssl.com/', configs.httpsFirst).reason).toBe('never-upgrade-host');
    expect(decideHttpsUpgrade('http://sub.neverssl.com/', configs.httpsFirst).reason).toBe('never-upgrade-host');
    expect(decideHttpsUpgrade('http://xneverssl.com/', configs.httpsFirst).reason).toBe('upgrade');
  });

  it('android matcher: the per-source memo never leaks between requests', () => {
    const { ruleset: r } = compileAndroid(['||tracker.example^$third-party', '/ads.js$~third-party'].join('\n'), { ...configs, generatedAt: 'x' });
    const m = createAndroidMatcher(r);
    const req = (url: string, sourceUrl: string | null) => m.match({ url, sourceUrl, type: 'script' }).blocked;
    expect(req('https://tracker.example/t.js', 'https://site.example/')).toBe(true);
    expect(req('https://tracker.example/t.js', 'https://www.tracker.example/')).toBe(false);
    expect(req('https://tracker.example/t.js', 'https://site.example/')).toBe(true);
    expect(req('https://site.example/ads.js', 'https://site.example/')).toBe(true);
    expect(req('https://site.example/ads.js', 'https://other.example/')).toBe(false);
    expect(req('https://site.example/ads.js', 'https://www.site.example/')).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */

describe('preprocess', () => {
  const src = [
    '||common.example^',
    '!#if env_mobile',
    '||mobile-only.example^',
    '!#else',
    '||desktop-only.example^',
    '!#endif',
    '!#if !env_mobile && env_chromium',
    '||chromium-desktop.example^',
    '!#if cap_html_filtering',
    '||nested-html.example^',
    '!#endif',
    '!#endif',
    '!#if env_firefox',
    '||firefox.example^',
    '!#endif',
    '!#if (env_mobile || env_safari) && !false',
    '||paren.example^',
    '!#endif',
    '!#include other-list.txt',
    '||tail.example^   ',
  ].join('\r\n');

  it('handles desktop target', () => {
    expect(preprocess(src, 'desktop').split('\n')).toEqual(['||common.example^', '||desktop-only.example^', '||chromium-desktop.example^', '||tail.example^']);
  });

  it('handles android target', () => {
    expect(preprocess(src, 'android').split('\n')).toEqual(['||common.example^', '||mobile-only.example^', '||paren.example^', '||tail.example^']);
  });

  it('is deterministic and tolerates unbalanced / malformed directives', () => {
    expect(preprocess(src, 'android')).toBe(preprocess(src, 'android'));
    expect(preprocess('!#endif\n||a.example^\n!#if env_mobile\n||b.example^', 'desktop')).toBe('||a.example^');
    expect(evaluateCondition('env_mobile &&', { env_mobile: true })).toBe(false);
    expect(evaluateCondition('unknown_flag', {})).toBe(false);
    expect(evaluateCondition('!unknown_flag', {})).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */

describe('guard', () => {
  it('never lets googlevideo.com or YouTube hosts be blocked', () => {
    expect(isUnsafeFilterLine('||googlevideo.com^')).toBe(true);
    expect(isUnsafeFilterLine('||rr3---sn-abc.googlevideo.com^$media')).toBe(true);
    expect(isUnsafeFilterLine('||googlevideo.com/videoplayback*&oad=$xhr')).toBe(true);
    expect(isUnsafeFilterLine('0.0.0.0 googlevideo.com')).toBe(true);
    expect(isUnsafeFilterLine('||youtube.com^')).toBe(true);
    expect(isUnsafeFilterLine('||ytimg.com^$third-party')).toBe(true);
    expect(isUnsafeFilterLine('||youtube.com/api/stats/ads')).toBe(false);
    expect(isUnsafeFilterLine('||ads.youtube.com^')).toBe(false);
    expect(isUnsafeFilterLine('@@||googlevideo.com^')).toBe(false);
    expect(isUnsafeFilterLine('youtube.com##ytd-ad-slot-renderer')).toBe(false);
    expect(applyGuard('||a.example^\n||googlevideo.com^\n||b.example^').text).toBe('||a.example^\n||b.example^');
  });

  it('shipped lists contain no unsafe lines', () => {
    for (const file of ['seed/minimal.txt', 'rules/nyx-custom.txt']) {
      const unsafe = fs
        .readFileSync(path.join(PACKAGE_ROOT, file), 'utf8')
        .split('\n')
        .filter((l) => l.trim() && isUnsafeFilterLine(l.trim()));
      expect(unsafe, file).toEqual([]);
    }
    for (const d of readSeedDomains()) expect(isUnsafeFilterLine(`||${d}^`), d).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */

describe('fetch', () => {
  it('resolves NYX_FILTERS', () => {
    expect(resolveFilterMode({ NYX_FILTERS: 'seed' })).toBe('seed');
    expect(resolveFilterMode({ NYX_FILTERS: 'offline' })).toBe('seed');
    expect(resolveFilterMode({})).toBe('live');
  });

  it('validates list text', () => {
    expect(validateListText('<!DOCTYPE html><html><body>Not found</body></html>'.padEnd(5000, ' '), 100)).toMatch(/HTML/);
    expect(validateListText('||a.example^', 1000)).toMatch(/too small/);
    expect(validateListText(`! comment\n${'||ads.example^\n'.repeat(200)}`, 100)).toBeNull();
  });

  it('uses the seed list in seed mode without network', async () => {
    const failingFetch: FetchLike = () => Promise.reject(new Error('network must not be used in seed mode'));
    const r = await fetchAllLists({ fetchImpl: failingFetch });
    expect(r.mode).toBe('seed');
    expect(r.degraded).toBe(true);
    expect(r.lists.map((l) => l.id)).toEqual(['nyx-custom', 'nyx-seed']);
  });

  it('falls back to the seed list (degraded) when every upstream list fails', async () => {
    let calls = 0;
    const failingFetch: FetchLike = async () => {
      calls++;
      return { ok: false, status: 503, text: async () => '' };
    };
    const r = await fetchAllLists({ mode: 'live', fetchImpl: failingFetch, retries: 1, includeResources: false });
    expect(calls).toBeGreaterThan(0);
    expect(r.degraded).toBe(true);
    expect(r.lists.some((l) => l.id === 'nyx-seed')).toBe(true);
    expect(r.failures.length).toBe(FILTER_SOURCES.filter((s) => !s.localPath).length);
  });

  it('rejects HTML error pages and tries mirrors', async () => {
    const good = `! Title: x\n${'||ads.example^\n'.repeat(30_000)}`;
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      seen.push(url);
      const isPrimary = FILTER_SOURCES.some((s) => s.urls[0] === url);
      const body = isPrimary ? `<!doctype html><html>${'x'.repeat(300_000)}</html>` : good;
      return { ok: true, status: 200, text: async () => body };
    };
    const r = await fetchAllLists({ mode: 'live', fetchImpl, retries: 1, includeResources: false });
    expect(r.degraded).toBe(false);
    expect(r.lists.find((l) => l.id === 'easylist')?.url).toBe(FILTER_SOURCES.find((s) => s.id === 'easylist')!.urls[1]);
    expect(seen.length).toBeGreaterThan(FILTER_SOURCES.length);
  });
});

/* -------------------------------------------------------------------------- */

describe('compile-android', () => {
  let seed: FetchAllResult;
  let ruleset: AndroidRulesetV1;
  let json: string;

  beforeAll(async () => {
    seed = await fetchAllLists({ mode: 'seed' });
    const res = compileAndroid(buildTargetText(seed.lists, 'android'), {
      ...configs,
      degraded: seed.degraded,
      generatedAt: '2026-01-01T00:00:00.000Z',
      extraBlockedDomains: readSeedDomains(),
    });
    ruleset = res.ruleset;
    json = res.json;
  });

  it('produces a valid AndroidRulesetV1', () => {
    expect(ruleset.version).toBe(1);
    expect(ruleset.generatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(ruleset.degraded).toBe(true);
    expect(ruleset.blockedDomains).toContain('doubleclick.net');
    expect(ruleset.blockedDomains).toContain('googlesyndication.com');
    expect(ruleset.blockedDomains).not.toContain('googlevideo.com');
    expect(ruleset.blockedDomains.some((d) => d === 'googlevideo.com' || d.endsWith('.googlevideo.com'))).toBe(false);
    // Redundant subdomains collapse into their parent.
    expect(ruleset.blockedDomains).not.toContain('googleads.g.doubleclick.net');
    expect(ruleset.exceptionDomains).toContain('accounts.google.com');
    expect(ruleset.trackingParams).toEqual(configs.trackingParams);
    expect(ruleset.httpsFirst).toEqual(configs.httpsFirst);
    expect(ruleset.mediaHosts).toEqual(configs.mediaHosts);
    expect(ruleset.cosmeticGlobal).toContain('.adsbygoogle');
    expect(ruleset.cosmeticByDomain['youtube.com']?.hide).toEqual(expect.arrayContaining(['ytd-ad-slot-renderer', '#masthead-ad', 'tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)', 'ytm-promoted-sparkles-web-renderer']));
    expect(ruleset.scriptletsByDomain['youtube.com']?.some((s) => s.name === 'json-prune')).toBe(true);
    expect(Buffer.byteLength(json)).toBeLessThan(6_000_000);
    expect(JSON.parse(json)).toEqual(ruleset);
  });

  it('url rules carry tokens, party and domain constraints', () => {
    for (const r of ruleset.urlRules) {
      expect(r.pattern).toBe(r.pattern.toLowerCase());
      expect(r.token === '' || (r.token.length >= 3 && /^[a-z0-9]+$/.test(r.token))).toBe(true);
      expect([true, false, null]).toContain(r.thirdParty);
    }
    const fbTr = ruleset.urlRules.find((r) => r.pattern === '||facebook.com/tr^');
    expect(fbTr).toMatchObject({ token: 'facebook', thirdParty: true, isException: false });
    const dai = ruleset.urlRules.find((r) => r.isException && r.pattern.includes('ima3_dai'));
    expect(dai?.domains).toEqual(expect.arrayContaining(['pluto.tv', 'cbs.com']));
    expect(dai?.resourceTypes).toEqual(['script']);
  });

  it('is deterministic', () => {
    const again = compileAndroid(buildTargetText(seed.lists, 'android'), {
      ...configs,
      degraded: true,
      generatedAt: '2026-01-01T00:00:00.000Z',
      extraBlockedDomains: readSeedDomains(),
    });
    expect(again.json).toBe(json);
  });

  it('parses ABP/uBO syntax variants', () => {
    expect(parseAndroidLine('||ads.example.com^')).toEqual({ kind: 'blockedDomain', domain: 'ads.example.com' });
    expect(parseAndroidLine('0.0.0.0 tracker.example.com')).toEqual({ kind: 'blockedDomain', domain: 'tracker.example.com' });
    expect(parseAndroidLine('@@||cdn.example.com^')).toEqual({ kind: 'exceptionDomain', domain: 'cdn.example.com' });
    const r = parseAndroidLine('||ads.example.com/banner/*$script,~third-party,domain=site.com|~sub.site.com');
    expect(r).toMatchObject({ kind: 'url', rule: { pattern: '||ads.example.com/banner/', thirdParty: false, domains: ['site.com'], excludedDomains: ['sub.site.com'], resourceTypes: ['script'] } });
    const neg = parseAndroidLine('/ads.js$~script,3p');
    expect(neg.kind === 'url' && neg.rule.resourceTypes.includes('script')).toBe(false);
    expect(neg.kind === 'url' && neg.rule.thirdParty).toBe(true);
    expect(parseAndroidLine('||example.com^$removeparam=utm_source').kind).toBe('skip');
    expect(parseAndroidLine('||example.com^$csp=script-src none').kind).toBe('skip');
    expect(parseAndroidLine('/ad[0-9]+\\.js/').kind).toBe('skip');
    expect(parseAndroidLine('example.com##.ad:has-text(Sponsored)').kind).toBe('skip');
    expect(parseAndroidLine('example.com##.ad:style(display:none)').kind).toBe('skip');
    expect(parseAndroidLine('example.com,~m.example.com##.banner')).toEqual({ kind: 'cosmetic', domains: ['example.com'], negDomains: ['m.example.com'], selector: '.banner', unhide: false });
    expect(parseAndroidLine('example.*#@#.ad')).toMatchObject({ kind: 'cosmetic', domains: ['example.*'], unhide: true });
    expect(parseAndroidLine('example.com##+js(set-constant.js, foo.bar, true)')).toEqual({ kind: 'scriptlet', domains: ['example.com'], name: 'set-constant', args: ['foo.bar', 'true'] });
    expect(parseAndroidLine('! comment').kind).toBe('skip');
    expect(parseAndroidLine('example.com##div:-abp-has(.sponsored)')).toMatchObject({ kind: 'cosmetic', selector: 'div:has(.sponsored)' });
  });

  it('computes whole-token prefilters', () => {
    expect(computeToken('||doubleclick.net^')).toBe('doubleclick');
    expect(computeToken('/pagead/')).toBe('pagead');
    expect(computeToken('/get_midroll_')).toBe('midroll');
    expect(computeToken('ads*banner')).toBe('');
    expect(computeToken('|https://adserver.example/')).toBe('adserver');
  });

  it('honours $badfilter, unhide and size caps', () => {
    const text = ['||a.example^', '||b.example^', '||b.example^$badfilter', '##.ad-box', '#@#.ad-box', 'site.com##.promo', 'site.com#@#.promo', 'other.com##.promo'].join('\n');
    const r = compileAndroid(text, { ...configs, generatedAt: 'x' }).ruleset;
    expect(r.blockedDomains).toContain('a.example');
    expect(r.blockedDomains).not.toContain('b.example');
    expect(r.cosmeticGlobal).not.toContain('.ad-box');
    expect(r.cosmeticByDomain['site.com']).toEqual({ hide: [], unhide: ['.promo'] });
    expect(r.cosmeticByDomain['other.com']).toEqual({ hide: ['.promo'], unhide: [] });

    const many = Array.from({ length: 5000 }, (_, i) => `||tracker${i}.example^`).join('\n');
    const capped = compileAndroid(many, { ...configs, generatedAt: 'x', limits: { maxBlockedDomains: 100 } });
    expect(capped.ruleset.blockedDomains).toHaveLength(100);
    expect(capped.stats.truncated.blockedDomains).toBe(4900);
    const budget = compileAndroid(many, { ...configs, generatedAt: 'x', limits: { maxBytes: 40_000 } });
    expect(budget.stats.bytes).toBeLessThanOrEqual(40_000);
  });

  it('matches shared adblock vectors (Android reference matcher)', () => {
    const m = createAndroidMatcher(ruleset);
    for (const c of vectors<MatchCase>('adblock-match.json')) {
      expect(m.match({ url: c.url, sourceUrl: c.sourceUrl, type: c.type }).blocked, c.name).toBe(c.expectBlocked);
    }
  });

  it('resolves cosmetics per host', () => {
    const yt = getAndroidCosmetics(ruleset, 'm.youtube.com');
    expect(yt.hide).toEqual(expect.arrayContaining(['ytm-promoted-sparkles-web-renderer', '.adsbygoogle']));
    expect(yt.scriptlets.length).toBeGreaterThan(0);
    const other = getAndroidCosmetics(ruleset, 'example.com', { includeGlobal: false });
    expect(other.hide).toEqual([]);
    // Host labels that are Object.prototype keys are plain hosts.
    expect(getAndroidCosmetics(ruleset, 'x.constructor').hide).toEqual(ruleset.cosmeticGlobal);
    expect(getAndroidCosmetics(ruleset, 'tostring.valueof').scriptlets).toEqual([]);
  });

  it('serializes ruleset.v1.json compactly', () => {
    expect(json).toBe(JSON.stringify(ruleset));
    expect(json).not.toContain('\n');
    expect(json.startsWith('{"version":1,')).toBe(true);
  });

  it('emits minimal, duplicate-free lists', () => {
    const blocked = new Set(ruleset.blockedDomains);
    const exceptions = new Set(ruleset.exceptionDomains);
    // Covered: a parent is in the same list and no entry of the other list sits in between.
    const covered = (d: string, own: ReadonlySet<string>, opposing: ReadonlySet<string>): boolean => {
      for (let dot = d.indexOf('.'); dot !== -1; dot = d.indexOf('.', dot + 1)) {
        const parent = d.slice(dot + 1);
        if (opposing.has(parent)) return false;
        if (own.has(parent)) return true;
      }
      return false;
    };
    expect(ruleset.blockedDomains.filter((d) => covered(d, blocked, exceptions))).toEqual([]);
    expect(ruleset.exceptionDomains.filter((d) => covered(d, exceptions, blocked))).toEqual([]);
    expect(blocked.size).toBe(ruleset.blockedDomains.length);
    expect(new Set(ruleset.cosmeticGlobal).size).toBe(ruleset.cosmeticGlobal.length);
    for (const [k, e] of Object.entries(ruleset.cosmeticByDomain)) {
      expect(new Set(e.hide).size, k).toBe(e.hide.length);
      expect(new Set(e.unhide).size, k).toBe(e.unhide.length);
      expect(e.hide.length + e.unhide.length, k).toBeGreaterThan(0);
    }
    const keys = ruleset.urlRules.map((r) => JSON.stringify([r.isException, r.pattern, r.thirdParty, r.domains, r.excludedDomains, r.resourceTypes]));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('prunes subdomains covered by a parent, but keeps one an exception sits above', () => {
    const lines = ['||ad.com^', '||sub.ad.com^', '||a.b.ad.com^', '@@||good.ad.com^', '||bad.good.ad.com^', '||x.bad.good.ad.com^', '||other.net^'];
    const { ruleset: r, stats } = compileAndroid(lines.join('\n'), { ...configs, generatedAt: 'x' });
    expect(r.blockedDomains).toEqual(['ad.com', 'bad.good.ad.com', 'other.net']);
    expect(r.exceptionDomains).toEqual(['good.ad.com']);
    expect(stats.redundantSubdomains).toBe(3);
    expect(stats.redundantExceptionDomains).toBe(0);

    // Same decisions as the unpruned lists for every host, under both matcher semantics.
    const fullBlocked = new Set(['ad.com', 'sub.ad.com', 'a.b.ad.com', 'bad.good.ad.com', 'x.bad.good.ad.com', 'other.net']);
    const fullExceptions = new Set(['good.ad.com']);
    const hosts = probeHosts([...fullBlocked, ...fullExceptions], ['b.ad.com', 'y.good.ad.com', 'q.x.bad.good.ad.com', 'net', 'unrelated.org']);
    for (const mode of ['any', 'nearest'] as const) {
      for (const h of hosts) {
        expect(domainDecision(h, new Set(r.blockedDomains), new Set(r.exceptionDomains), mode), `${mode} ${h}`).toBe(domainDecision(h, fullBlocked, fullExceptions, mode));
      }
    }
    const m = createAndroidMatcher(r);
    for (const h of hosts) {
      expect(m.match({ url: `https://${h}/x.js`, sourceUrl: 'https://site.example/', type: 'script' }).blocked, h).toBe(domainDecision(h, fullBlocked, fullExceptions, 'any'));
    }
  });

  it('prunes exception subdomains the same way', () => {
    const lines = ['@@||cdn.site.com^', '@@||img.cdn.site.com^', '||site.com^', '@@||api.site.com^', '||ads.api.site.com^', '@@||x.ads.api.site.com^'];
    const { ruleset: r, stats } = compileAndroid(lines.join('\n'), { ...configs, generatedAt: 'x' });
    expect(r.exceptionDomains).toEqual(['api.site.com', 'cdn.site.com', 'x.ads.api.site.com']);
    expect(r.blockedDomains).toEqual(['ads.api.site.com', 'site.com']);
    expect(stats.redundantExceptionDomains).toBe(1);
    expect(stats.redundantSubdomains).toBe(0);
    const fullBlocked = new Set(['site.com', 'ads.api.site.com']);
    const fullExceptions = new Set(['cdn.site.com', 'img.cdn.site.com', 'api.site.com', 'x.ads.api.site.com']);
    for (const mode of ['any', 'nearest'] as const) {
      for (const h of probeHosts([...fullBlocked, ...fullExceptions], ['www.site.com', 'y.img.cdn.site.com'])) {
        expect(domainDecision(h, new Set(r.blockedDomains), new Set(r.exceptionDomains), mode), `${mode} ${h}`).toBe(domainDecision(h, fullBlocked, fullExceptions, mode));
      }
    }
    expect(pruneRedundantSubdomains(['a.b.c', 'b.c', 'x.y'], new Set())).toEqual({ kept: ['b.c', 'x.y'], removed: 1 });
    expect(pruneRedundantSubdomains(['bad.good.ad.com', 'ad.com'], new Set(['good.ad.com']))).toEqual({ kept: ['bad.good.ad.com', 'ad.com'], removed: 0 });
    expect(pruneRedundantSubdomains(['ad.com', 'ad.com', 'x.ad.com'], new Set(['x.ad.com']))).toEqual({ kept: ['ad.com', 'x.ad.com'], removed: 0 });
  });

  it('keeps the coverage of high-priority entries under a blockedDomains cap', () => {
    const text = ['||x.parent.test^', '||one.test^', '||two.test^', '||parent.test^'].join('\n');
    const { ruleset: r, stats } = compileAndroid(text, { ...configs, generatedAt: 'x', limits: { maxBlockedDomains: 2 } });
    // parent.test inherits the priority of x.parent.test (listed first), so the cap drops two.test instead.
    expect(r.blockedDomains).toEqual(['one.test', 'parent.test']);
    expect(stats.redundantSubdomains).toBe(1);
    expect(stats.truncated.blockedDomains).toBe(1);
    expect(createAndroidMatcher(r).match({ url: 'https://x.parent.test/a.js', type: 'script' }).blocked).toBe(true);
  });

  it('buckets url rules under their rarest specific token', () => {
    expect([...GENERIC_TOKENS]).toEqual(expect.arrayContaining(['http', 'https', 'www', 'com', 'net', 'org', 'php', 'html', 'js', 'css', 'cdn', 'api', 'static', 'assets', 'images', 'img']));
    expect(tokenCandidates('/sidebar/ad_unit_')).toEqual([
      { token: 'sidebar', strict: true },
      { token: 'unit', strict: false },
    ]);
    expect(tokenCandidates('ads*banner')).toEqual([]);
    expect(computeToken('/banner/ads/')).toBe('banner'); // no frequencies: the longest
    expect(computeToken('/banner/ads/', new Map([['banner', 40], ['ads', 2]]))).toBe('ads');
    expect(computeToken('|https://www.tracker.com/')).toBe('tracker');
    expect(computeToken('/static/')).toBe('static'); // generic, but better than the wildcard bucket

    // `/x/*`, not `/x/`: a filter written between slashes is a regular expression.
    const lines = ['/banner/ads/*', '/banner/promo1/*', '/banner/sponsor/*', '/banner/topbar/*', '|https://www.tracker.com/', '/static/*', '/sidebar/ad_unit_', '/sidebar/widgets/*', '/get_midroll_'];
    const { ruleset: r } = compileAndroid(lines.join('\n'), { ...configs, generatedAt: 'x' });
    const tokenOf = (pattern: string) => r.urlRules.find((x) => x.pattern === pattern)?.token;
    expect(tokenOf('/banner/ads/')).toBe('ads');
    expect(tokenOf('/banner/promo1/')).toBe('promo1');
    expect(tokenOf('/banner/sponsor/')).toBe('sponsor');
    expect(tokenOf('/banner/topbar/')).toBe('topbar');
    expect(tokenOf('|https://www.tracker.com/')).toBe('tracker');
    expect(tokenOf('/static/')).toBe('static');
    expect(tokenOf('/sidebar/ad_unit_')).toBe('sidebar'); // "unit" is glued to "_", a token character for the Kotlin tokenizer
    expect(tokenOf('/sidebar/widgets/')).toBe('widgets');
    expect(tokenOf('/get_midroll_')).toBe('midroll');
    expect(r.urlRules.some((x) => x.token === 'banner')).toBe(false);

    // Every rule is still reached through its bucket.
    const m = createAndroidMatcher(r);
    const urls = [
      'https://x.example/banner/ads/1.gif',
      'https://x.example/banner/promo1/',
      'https://x.example/banner/sponsor/a',
      'https://x.example/banner/topbar/a',
      'https://www.tracker.com/p.gif',
      'https://x.example/static/app.js',
      'https://x.example/sidebar/ad_unit_1',
      'https://x.example/sidebar/widgets/a',
      'https://x.example/get_midroll_ad',
    ];
    for (const url of urls) expect(m.match({ url, sourceUrl: 'https://site.example/', type: 'image' }).blocked, url).toBe(true);
    expect(m.match({ url: 'https://x.example/banner/other/', sourceUrl: 'https://site.example/', type: 'image' }).blocked).toBe(false);
  });

  it('drops url block rules that a domain block already decides', () => {
    const lines = ['||doubleclick.net^', '||static.doubleclick.net/instream/', '||doubleclick.net^$script', '||other.example/ads/', '||cdn.site.com^', '@@||ok.cdn.site.com^', '||ok.cdn.site.com/ads/', '||x.cdn.site.com/ads/'];
    const { ruleset: r, stats } = compileAndroid(lines.join('\n'), { ...configs, generatedAt: 'x' });
    const patterns = r.urlRules.map((x) => x.pattern);
    expect(patterns).not.toContain('||static.doubleclick.net/instream/');
    expect(patterns).not.toContain('||x.cdn.site.com/ads/');
    // Kept: not under a blocked domain; an exception at the anchor; `^`-anchored (the separator can also match userinfo).
    expect(patterns).toEqual(expect.arrayContaining(['||other.example/ads/', '||ok.cdn.site.com/ads/', '||doubleclick.net^']));
    expect(stats.redundantUrlRules).toBe(2);
    const m = createAndroidMatcher(r);
    expect(m.match({ url: 'https://static.doubleclick.net/instream/ad.xml', type: 'xmlhttprequest' }).blocked).toBe(true);
    expect(m.match({ url: 'https://x.cdn.site.com/ads/a.js', type: 'script' }).blocked).toBe(true);
    expect(m.match({ url: 'https://ok.cdn.site.com/ads/a.js', type: 'script' }).blocked).toBe(false);
  });

  it('drops no-op cosmetic entries without changing what any host gets', () => {
    const lines = ['example.com##.ad', 'sub.example.com##.ad', 'sub.example.com##.sub-only', 'example.com#@#.never-hidden', 'other.com#@#.ad', 'example.*##.ent', 'a.example.*##.ent', '##.global', 'site.org#@#.global'];
    const { ruleset: r, stats } = compileAndroid(lines.join('\n'), { ...configs, generatedAt: 'x' });
    expect(r.cosmeticByDomain).toEqual({
      'example.*': { hide: ['.ent'], unhide: [] },
      'example.com': { hide: ['.ad'], unhide: [] },
      'other.com': { hide: [], unhide: ['.ad'] },
      'site.org': { hide: [], unhide: ['.global'] },
      'sub.example.com': { hide: ['.sub-only'], unhide: [] },
    });
    expect(stats.redundantCosmetics).toBe(3);
    const full: AndroidRulesetV1 = {
      ...r,
      cosmeticByDomain: {
        'example.com': { hide: ['.ad'], unhide: ['.never-hidden'] },
        'sub.example.com': { hide: ['.ad', '.sub-only'], unhide: [] },
        'other.com': { hide: [], unhide: ['.ad'] },
        'example.*': { hide: ['.ent'], unhide: [] },
        'a.example.*': { hide: ['.ent'], unhide: [] },
        'site.org': { hide: [], unhide: ['.global'] },
      },
    };
    const sorted = (a: string[]) => [...a].sort();
    for (const host of ['example.com', 'sub.example.com', 'x.sub.example.com', 'other.com', 'a.example.com', 'a.example.co.uk', 'b.example.net', 'site.org', 'unrelated.net']) {
      for (const includeGlobal of [true, false]) {
        expect(sorted(getAndroidCosmetics(r, host, { includeGlobal }).hide), `${host} ${includeGlobal}`).toEqual(sorted(getAndroidCosmetics(full, host, { includeGlobal }).hide));
      }
    }
  });

  it('rejects selectors that would invalidate a joined CSS rule', () => {
    for (const bad of ['.a[title="x"', '.a:not(.b', '.a]', '.a, , .b', ',.a', '.a,', '.a\\', 'div:matches(.x)', '.a { color: red }']) {
      expect(isSupportedSelector(bad), bad).toBe(false);
    }
    for (const good of ['a[title="("]', '.a, .b', 'div:has(> .ad)', '.x\\:y', "a[href*=')']", 'div:is(.a, .b)', '#ad-slot']) {
      expect(isSupportedSelector(good), good).toBe(true);
    }
  });
});

/* -------------------------------------------------------------------------- */

describe('compile-desktop (Ghostery)', () => {
  let text: string;

  beforeAll(async () => {
    const seed = await fetchAllLists({ mode: 'seed' });
    text = buildTargetText(seed.lists, 'desktop');
  });

  it('compiles, serializes and matches shared vectors', () => {
    const { engine, buffer, stats } = compileDesktop(text);
    expect(buffer).toBeInstanceOf(Uint8Array);
    expect(buffer.byteLength).toBeGreaterThan(1000);
    expect(stats.bytes).toBe(buffer.byteLength);
    const restored = deserializeDesktopEngine(buffer);
    for (const c of vectors<MatchCase>('adblock-match.json')) {
      expect(matchDesktop(engine, c).blocked, c.name).toBe(c.expectBlocked);
      expect(matchDesktop(restored, c).blocked, `${c.name} (deserialized)`).toBe(c.expectBlocked);
    }
  });

  it('provides YouTube cosmetic filters', () => {
    const { engine } = compileDesktop(text);
    const res = engine.getCosmeticsFilters({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      hostname: 'www.youtube.com',
      domain: 'youtube.com',
      getBaseRules: true,
      getInjectionRules: false,
      getExtendedRules: true,
      getRulesFromHostname: true,
      getRulesFromDOM: false,
    }) as { styles?: string };
    expect(res.styles ?? '').toContain('ytd-ad-slot-renderer');
  });
});

/* -------------------------------------------------------------------------- */

describe('bundle (seed, no sync)', () => {
  let tmp: string;
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyx-bundle-'));
  });
  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('writes manifest, engine, ruleset, rules and injectables', async () => {
    const { manifest, outDir, syncedTo } = await buildBundle({ outDir: tmp, sync: false, mode: 'seed', generatedAt: '2026-01-01T00:00:00.000Z' });
    expect(syncedTo).toEqual([]);
    for (const f of ['manifest.json', 'desktop-ghostery.bin', 'ruleset.v1.json', 'seed-domains.txt', 'rules/tracking-params.json', 'rules/https-first.json', 'rules/media-hosts.json', ...INJECTABLES.map((i) => `injectables/${i.file}`)]) {
      expect(fs.existsSync(path.join(outDir, f)), f).toBe(true);
    }
    expect(manifest.mode).toBe('seed');
    expect(manifest.degraded).toBe(true);
    expect(manifest.files['ruleset.v1.json']?.bytes).toBeGreaterThan(0);
    const onDisk = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    expect(onDisk).toEqual(manifest);
    const raw = fs.readFileSync(path.join(outDir, 'ruleset.v1.json'), 'utf8');
    const rs = JSON.parse(raw) as AndroidRulesetV1;
    expect(rs.version).toBe(1);
    expect(rs.degraded).toBe(true);
    // Compact: no indentation or newlines.
    expect(raw).toBe(JSON.stringify(rs));
    expect(manifest.files['ruleset.v1.json']?.bytes).toBe(Buffer.byteLength(raw));
  });
});

/* -------------------------------------------------------------------------- */

describe('injectables', () => {
  const files = fs.readdirSync(INJECTABLES_DIR).filter((f) => f.endsWith('.js'));

  it('all registered injectables exist', () => {
    for (const i of INJECTABLES) expect(files).toContain(i.file);
  });

  for (const file of files) {
    describe(file, () => {
      const src = fs.readFileSync(path.join(INJECTABLES_DIR, file), 'utf8');

      it('is valid JavaScript', () => {
        expect(() => new vm.Script(src, { filename: file })).not.toThrow();
      });

      it('uses no eval / innerHTML / Function constructor / imports', () => {
        expect(src).not.toMatch(/\beval\s*\(/);
        expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
        expect(src).not.toMatch(/new\s+Function\s*\(/);
        expect(src).not.toMatch(/^\s*(import|export)\s/m);
        expect(src).not.toMatch(/\brequire\s*\(/);
      });

      it('is an idempotent IIFE with a window.__nyx* guard', () => {
        expect(src).toMatch(/\(function\s+\w*\s*\(\)\s*\{/);
        expect(src).toMatch(/__nyx[A-Za-z]+/);
      });
    });
  }

  it('nyx-visibility spoofs visibility and keeps element blur working', () => {
    const src = fs.readFileSync(path.join(INJECTABLES_DIR, 'nyx-visibility.js'), 'utf8');
    const listeners: Array<{ target: string; type: string; fn: (e: unknown) => void }> = [];
    class Document {}
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const document = Object.assign(new Document(), {
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.push({ target: 'document', type, fn }),
    });
    const window: Record<string, unknown> = {
      Document,
      location: { hostname: 'music.youtube.com' },
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.push({ target: 'window', type, fn }),
    };
    window.top = window;
    const ctx = vm.createContext({ window, document, location: window.location, Object, Array, String });
    vm.runInContext(src, ctx);
    vm.runInContext(src, ctx); // idempotent
    const doc = document as unknown as { hidden: boolean; visibilityState: string; hasFocus(): boolean };
    expect(doc.hidden).toBe(false);
    expect(doc.visibilityState).toBe('visible');
    expect(doc.hasFocus()).toBe(true);
    expect(listeners.filter((l) => l.type === 'visibilitychange').length).toBe(2);
    const blur = listeners.find((l) => l.type === 'blur')!;
    let stopped = 0;
    blur.fn({ target: window, stopImmediatePropagation: () => stopped++ });
    blur.fn({ target: { tagName: 'INPUT' }, stopImmediatePropagation: () => stopped++ });
    expect(stopped).toBe(1);
  });

  it('nyx-visibility does nothing on excluded hosts', () => {
    const src = fs.readFileSync(path.join(INJECTABLES_DIR, 'nyx-visibility.js'), 'utf8');
    class Document {}
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => true });
    const document = Object.assign(new Document(), { addEventListener: () => undefined });
    const window: Record<string, unknown> = { Document, location: { hostname: 'meet.google.com' }, addEventListener: () => undefined };
    window.top = window;
    vm.runInContext(src, vm.createContext({ window, document, location: window.location, Object, Array, String }));
    expect((document as unknown as { hidden: boolean }).hidden).toBe(true);
  });

  it('nyx-yt-defuser prunes ad payloads from JSON.parse on YouTube only', () => {
    const src = fs.readFileSync(path.join(INJECTABLES_DIR, 'nyx-yt-defuser.js'), 'utf8');
    const run = (hostname: string) => {
      const JSONCopy = { parse: JSON.parse, stringify: JSON.stringify };
      const window: Record<string, unknown> = { location: { hostname } };
      const document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], documentElement: null };
      const ctx = vm.createContext({
        window,
        document,
        location: window.location,
        JSON: JSONCopy,
        Object,
        Array,
        String,
        WeakMap,
        setTimeout: () => 0,
        clearInterval: () => undefined,
        setInterval: () => 0,
        MutationObserver: class {
          observe() {}
          disconnect() {}
        },
      });
      vm.runInContext(src, ctx);
      const payload = '{"playabilityStatus":{"status":"OK"},"adPlacements":[{"x":1}],"playerAds":[1],"streamingData":{"adSlots":[2],"formats":[]}}';
      return JSONCopy.parse(payload) as Record<string, unknown>;
    };
    const yt = run('www.youtube.com');
    expect(yt.adPlacements).toBeUndefined();
    expect(yt.playerAds).toBeUndefined();
    expect((yt.streamingData as Record<string, unknown>).adSlots).toBeUndefined();
    expect(yt.playabilityStatus).toEqual({ status: 'OK' });
    const other = run('example.com');
    expect(other.adPlacements).toBeDefined();
  });

  it('nyx-yt-defuser scans the DOM at a bounded rate and releases a detached player', () => {
    const src = fs.readFileSync(path.join(INJECTABLES_DIR, 'nyx-yt-defuser.js'), 'utf8');
    let clock = 10_000;
    const timers: Array<{ fn: () => void; delay: number }> = [];
    const pendingDelays = () => timers.map((t) => t.delay);
    const runTimers = () => {
      for (const t of timers.splice(0)) t.fn();
    };
    const observers: FakeObserver[] = [];
    class FakeObserver {
      observed: unknown[] = [];
      disconnects = 0;
      constructor(public cb: () => void) {
        observers.push(this);
      }
      observe(target: unknown) {
        this.observed.push(target);
      }
      disconnect() {
        this.disconnects++;
        this.observed = [];
      }
    }
    type FakePlayer = { isConnected: boolean; classList: { contains: () => boolean }; querySelector: () => null };
    let player: FakePlayer | null = null;
    const enforcement: Array<{ closest: () => { remove: () => void } }> = [];
    const root = {};
    const document = {
      documentElement: root,
      getElementById: (id: string) => (id === 'movie_player' ? player : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementsByTagName: (tag: string) => (tag === 'ytd-enforcement-message-view-model' ? enforcement : []),
    };
    const window: Record<string, unknown> = { location: { hostname: 'www.youtube.com' } };
    vm.runInContext(
      src,
      vm.createContext({
        window,
        document,
        location: window.location,
        JSON: { parse: JSON.parse, stringify: JSON.stringify },
        Object,
        Array,
        String,
        WeakMap,
        Date: { now: () => clock },
        setTimeout: (fn: () => void, delay: number) => timers.push({ fn, delay }),
        setInterval: () => 1,
        clearInterval: () => undefined,
        MutationObserver: FakeObserver,
      }),
    );
    const doc = observers[0]!;
    expect(pendingDelays()).toEqual([50]); // first scan shortly after start
    runTimers();
    expect(doc.observed).toEqual([root]);

    // A burst of mutations: recording stops at the first one and one scan is scheduled, >= 250 ms after the last.
    clock += 10;
    for (let i = 0; i < 20; i++) doc.cb();
    expect(doc.observed).toEqual([]);
    expect(pendingDelays()).toEqual([240]);
    clock += 240;
    runTimers();
    expect(doc.observed).toEqual([root]); // recording resumes with the scan

    // A player appears: watched for `ad-showing`. It leaves the DOM: unwatched and released.
    player = { isConnected: true, classList: { contains: () => false }, querySelector: () => null };
    clock += 1000;
    doc.cb();
    expect(pendingDelays()).toEqual([50]);
    runTimers();
    const playerObserver = observers[1]!;
    expect(playerObserver.observed).toEqual([player]);
    player.isConnected = false;
    player = null;
    clock += 1000;
    doc.cb();
    runTimers();
    expect(playerObserver.disconnects).toBe(1);
    expect(playerObserver.observed).toEqual([]);

    // The enforcement dialog is removed by the next scan.
    let removed = 0;
    enforcement.push({ closest: () => ({ remove: () => removed++ }) });
    clock += 1000;
    doc.cb();
    runTimers();
    expect(removed).toBe(1);

    // A clock jumping backwards never postpones a scan beyond the minimum interval.
    clock -= 3_600_000;
    doc.cb();
    expect(pendingDelays()).toEqual([250]);
  });

  it('nyx-media-bridge holds a detached, idle element only weakly, unless the shell paused it', () => {
    const src = fs.readFileSync(path.join(INJECTABLES_DIR, 'nyx-media-bridge.js'), 'utf8');
    const refs: Array<{ target: unknown }> = [];
    class FakeWeakRef<T> {
      target: T | undefined;
      constructor(target: T) {
        this.target = target;
        refs.push(this);
      }
      deref(): T | undefined {
        return this.target;
      }
    }
    const collectGarbage = () => {
      for (const r of refs) r.target = undefined;
    };
    interface FakeMedia {
      tagName: string;
      isConnected: boolean;
      paused: boolean;
      play(): Promise<void>;
      pause(): void;
    }
    class HTMLMediaElement {}
    Object.assign(HTMLMediaElement.prototype, {
      play(this: FakeMedia) {
        this.paused = false;
        return Promise.resolve();
      },
    });
    const media = (tagName: 'AUDIO' | 'VIDEO', isConnected: boolean): FakeMedia =>
      Object.assign(Object.create(HTMLMediaElement.prototype) as FakeMedia, {
        tagName,
        isConnected,
        paused: true,
        ended: false,
        readyState: 4,
        currentSrc: 'https://cdn.example/a.mp3',
        duration: 100,
        currentTime: 0,
        playbackRate: 1,
        muted: false,
        volume: 1,
        pause(this: FakeMedia) {
          this.paused = true;
        },
        addEventListener: () => undefined,
        getRootNode: () => ({}),
      });
    const window: Record<string, unknown> = {
      location: { href: 'https://music.example/', hostname: 'music.example' },
      HTMLMediaElement,
      __nyxMediaReporter: () => undefined,
      addEventListener: () => undefined,
    };
    window.top = window;
    const document = { title: 'Song', addEventListener: () => undefined, querySelectorAll: () => [] };
    vm.runInContext(src, vm.createContext({ window, document, navigator: {}, location: window.location, WeakSet, WeakRef: FakeWeakRef, Object, JSON, setTimeout: () => 0 }));
    const snapshot = window.__nyxMediaSnapshot as () => { mediaKind: string | null; playbackState: string };
    const control = window.__nyxMediaControl as (cmd: unknown) => boolean;

    // Detached `new Audio()` playing in the background: held.
    const audio = media('AUDIO', false);
    void audio.play();
    collectGarbage();
    expect(snapshot()).toMatchObject({ mediaKind: 'audio', playbackState: 'playing' });

    // Paused from the notification: still held (even across a GC) so it can be resumed.
    expect(control('pause')).toBe(true);
    expect(snapshot()).toMatchObject({ mediaKind: 'audio', playbackState: 'paused' });
    collectGarbage();
    expect(snapshot()).toMatchObject({ mediaKind: 'audio', playbackState: 'paused' });
    expect(control('play')).toBe(true);
    expect(audio.paused).toBe(false);

    // A detached element the page paused itself: reachable while the page keeps it, released once collected.
    const clip = media('VIDEO', false);
    void clip.play();
    clip.paused = true;
    expect(snapshot()).toMatchObject({ mediaKind: 'video', playbackState: 'paused' });
    collectGarbage();
    expect(snapshot()).toMatchObject({ mediaKind: null, playbackState: 'none' });

    // An element in the document stays held while paused.
    const inPage = media('VIDEO', true);
    void inPage.play();
    inPage.paused = true;
    snapshot();
    collectGarbage();
    expect(snapshot()).toMatchObject({ mediaKind: 'video', playbackState: 'paused' });
  });

  it('nyx-cosmetic-android applies shell CSS once and repairs rules an unsupported selector would drop', () => {
    const src = fs.readFileSync(path.join(INJECTABLES_DIR, 'nyx-cosmetic-android.js'), 'utf8');
    const prelude = (rule: string) => rule.slice(0, rule.indexOf('{'));
    let parses = 0;
    // A CSS engine without :has(): a rule whose selector list contains it is dropped as a whole.
    class FakeSheet {
      rules: string[] = [];
      get cssRules() {
        return this.rules;
      }
      replaceSync(text: string) {
        parses++;
        this.rules = text
          .split('}')
          .filter((r) => r.includes('{'))
          .map((r) => `${r.trimStart()}}`)
          .filter((r) => !prelude(r).includes(':has('));
      }
      insertRule(rule: string, index: number) {
        if (prelude(rule).includes(':has(')) throw new SyntaxError('unsupported selector');
        this.rules.splice(index, 0, rule);
        return index;
      }
      deleteRule(index: number) {
        this.rules.splice(index, 1);
      }
    }
    class Document {}
    Object.defineProperty(Document.prototype, 'adoptedStyleSheets', { configurable: true, writable: true, value: [] });
    let shellStyleRemoved = 0;
    const shellStyle = { tagName: 'STYLE', remove: () => shellStyleRemoved++ };
    const document = Object.assign(new Document(), {
      adoptedStyleSheets: [] as FakeSheet[],
      addEventListener: () => undefined,
      getElementById: (id: string) => (id === 'nyx-cosmetic-style' ? shellStyle : null),
    });
    const window: Record<string, unknown> = { addEventListener: () => undefined };
    vm.runInContext(src, vm.createContext({ window, document, Document, CSSStyleSheet: FakeSheet, Object, Array, JSON, String }));
    const applyCss = window.__nyxApplyCosmeticCss as (css: string) => boolean;
    const apply = window.__nyxApplyCosmetics as (payload: unknown) => boolean;

    // The shell joins every selector into one rule: the :has() selector would take .a and .d down with it.
    const css = '.a, .b:has(.c), .d { display: none !important; }\n.e, .f { display: none !important; }';
    expect(applyCss(css)).toBe(true);
    expect(document.adoptedStyleSheets).toHaveLength(1);
    const sheet = document.adoptedStyleSheets[0]!;
    expect(sheet.rules).toEqual(['.a{ display: none !important; }', '.d{ display: none !important; }', '.e,\n.f{ display: none !important; }']);
    expect(parses).toBe(2); // the CSS, then its repair
    expect(shellStyleRemoved).toBe(1); // the <style> an earlier shell call inserted is dropped: one copy only

    // The same CSS again (the shell applies on page start and finish): no re-parse; a dropped sheet is re-attached.
    document.adoptedStyleSheets = [];
    expect(applyCss(css)).toBe(true);
    expect(parses).toBe(2);
    expect(document.adoptedStyleSheets).toEqual([sheet]);

    // CSS that parses completely costs a single parse.
    expect(applyCss('.x, .y { display: none !important; }')).toBe(true);
    expect(parses).toBe(3);
    expect(sheet.rules).toEqual(['.x, .y { display: none !important; }']);

    // The selector-list payload still validates per selector.
    expect(apply({ hide: ['.p', '.q:has(.r)', '.p'], unhide: [] })).toBe(true);
    expect(sheet.rules).toEqual(['.p{display:none!important}']);
  });
});

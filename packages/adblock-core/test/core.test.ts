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
  isUnsafeFilterLine,
  loadRuleConfigs,
  matchDesktop,
  parseAndroidLine,
  preprocess,
  readSeedDomains,
  resolveFilterMode,
  shouldUpgradeToHttps,
  validateListText,
  type AndroidRulesetV1,
  type FetchAllResult,
  type FetchLike,
} from '../src/index';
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
    const rs = JSON.parse(fs.readFileSync(path.join(outDir, 'ruleset.v1.json'), 'utf8')) as AndroidRulesetV1;
    expect(rs.version).toBe(1);
    expect(rs.degraded).toBe(true);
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
});

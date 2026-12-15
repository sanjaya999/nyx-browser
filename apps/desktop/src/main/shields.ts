import { app, ipcMain, type Session, type WebContents } from 'electron';
import { resolveCname } from 'node:dns/promises';
import { isIP } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ElectronBlocker, fromElectronDetails } from '@ghostery/adblocker-electron';
import { cleanUrl, shouldUpgradeToHttps } from '@nyx/adblock-core';
import type { Storage } from './storage';
import { hostname } from './url';

type Details = Electron.OnBeforeRequestListenerDetails | Electron.OnHeadersReceivedListenerDetails;
const { visibilitySpoofExclude }: { visibilitySpoofExclude: string[] } =
  require('@nyx/adblock-core/rules/media-hosts.json');
const trackingParams = require('@nyx/adblock-core/rules/tracking-params.json');
const httpsFirst = require('@nyx/adblock-core/rules/https-first.json');
const network = /^(?:https?|wss?):\/\//i;

function loadEngine() {
  const dir = app.isPackaged ? join(process.resourcesPath, 'filters') : join(app.getAppPath(), 'resources/filters');
  try {
    return ElectronBlocker.deserialize(new Uint8Array(readFileSync(join(dir, 'desktop-ghostery.bin'))));
  } catch {
    return ElectronBlocker.parse(readFileSync(join(dir, 'seed.txt'), 'utf8'));
  }
}

// Only subsequent requests use DNS results. Never hold up the network callback.
class Aliases {
  private cache = new Map<string, { expires: number; name?: string }>();
  private pending = 0;
  get(host: string) {
    const cached = this.cache.get(host);
    if (cached && cached.expires > Date.now()) return cached.name;
    if (this.pending >= 16 || !host.includes('.') || isIP(host) || host.endsWith('.local')) return;
    if (this.cache.size >= 4096) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(host, { expires: Date.now() + 60000 });
    this.pending++;
    void resolveCname(host).then(names => {
      this.cache.set(host, { name: names[0], expires: Date.now() + 300000 });
    }).catch(() => {}).finally(() => this.pending--);
  }
}

export class NyxBlockingContext {
  private engine = loadEngine();
  private profiles = new WeakMap<Session, Storage>();
  private upgrades = new Map<number, { from: string; to: string }>();
  private fallbacks = new WeakMap<Session, Set<string>>();
  private counts = new Map<number, number>();

  constructor(private changed: (id: number) => void) {
    const enabled = (wc: WebContents) => {
      const url = wc.getURL();
      const profile = this.profiles.get(wc.session);
      return !!profile && network.test(url) && profile.mode(hostname(url)) !== 'off';
    };
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
      if (!enabled(event.sender) || event.senderFrame?.url !== url || !network.test(url)) return;
      const host = hostname(url);
      const isFirstRun = msg === undefined;
      const parts = host.split('.');
      const domain = parts.length >= 2 ? parts.slice(-2).join('.') : host;
      const { active, styles } = this.engine.getCosmeticsFilters({
        domain,
        hostname: host,
        url,
        classes: msg?.classes,
        hrefs: msg?.hrefs,
        ids: msg?.ids,
        getBaseRules: isFirstRun,
        // Never run async uBO scriptlets via executeJavaScript: they collide with
        // page bootstraps (e.g., YouTube Polymer / Trusted Types) and blank sites.
        // Safe CSS cosmetic hiding + our targeted main-world defuser handle ads cleanly.
        getInjectionRules: false,
        getExtendedRules: false,
        getRulesFromHostname: isFirstRun,
        getRulesFromDOM: !isFirstRun,
        callerContext: {
          frameId: event.frameId,
          processId: event.processId,
          lifecycle: msg?.lifecycle,
        },
      });
      if (active && styles.length > 0) {
        return event.sender.insertCSS(styles, { cssOrigin: 'user' });
      }
    });
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', event =>
      enabled(event.sender) && this.engine.onIsMutationObserverEnabled(event));
    ipcMain.on('nyx:page-options', event => {
      const profile = this.profiles.get(event.sender.session);
      const url = event.senderFrame?.top?.url || event.sender.getURL();
      const host = hostname(url);
      const excluded = visibilitySpoofExclude.some(site => host === site || host.endsWith('.' + site));
      event.returnValue = {
        logins: !!profile?.settings.autofill && event.sender.session.isPersistent() &&
          !app.commandLine.hasSwitch('no-sandbox'),
        keepAlive: !!profile?.settings.keepAlive && !excluded,
        strict: profile?.mode(host) === 'strict',
      };
    });
  }

  // Only live tab IDs can acquire counters or HTTPS fallback state. Late
  // requests are still filtered, but cannot recreate a detached tab's entries.
  track(id: number) { this.counts.set(id, 0); }
  count(id: number) { return this.counts.get(id) ?? 0; }
  forget(id: number) {
    this.counts.delete(id);
    this.upgrades.delete(id);
  }

  committed(id: number) {
    this.upgrades.delete(id);
  }

  // Only a bare host or an upgraded HTTP request may fall back.
  begin(ses: Session, id: number, url: string, implicit: boolean) {
    this.upgrades.delete(id);
    if (!implicit) return url;
    const from = url.replace(/^https:/, 'http:');
    if (!shouldUpgradeToHttps(from, httpsFirst, this.fallbacks.get(ses))) return from;
    const profile = this.profiles.get(ses);
    const to = profile?.mode(hostname(url)) === 'off' ? url : cleanUrl(url, trackingParams).url;
    if (this.counts.has(id)) this.upgrades.set(id, { from: to.replace(/^https:/, 'http:'), to });
    return to;
  }

  fallback(ses: Session, id: number, failed: string, error: string) {
    const upgrade = this.upgrades.get(id);
    if (upgrade?.to !== failed || !httpsFirst.fallbackErrors.includes(error.replace(/^net::/, ''))) return;
    this.upgrades.delete(id);
    this.fallbacks.get(ses)?.add(hostname(failed));
    return upgrade.from;
  }

  attach(ses: Session, profile: Storage) {
    if (this.profiles.has(ses)) return;
    this.profiles.set(ses, profile);
    const aliases = new Aliases();
    const fallbacks = new Set<string>();
    this.fallbacks.set(ses, fallbacks);
    for (const filePath of [require.resolve('@ghostery/adblocker-electron-preload'), join(__dirname, '../preload/page.js')])
      ses.registerPreloadScript({ type: 'frame', filePath });

    function mode(d: Details) {
      if (!network.test(d.url)) return 'off';
      const site = d.resourceType === 'mainFrame' ? d.url : d.webContents?.getURL() || d.referrer || d.url;
      return profile.mode(hostname(site));
    }

    ses.webRequest.onBeforeRequest((d, done) => {
      const level = mode(d);
      if (level === 'off') return done({});
      const id = d.webContentsId;
      const main = d.resourceType === 'mainFrame';
      if (main && d.method === 'GET' && id !== undefined) {
        let target = cleanUrl(d.url, trackingParams).url;
        const prior = this.upgrades.get(id);
        if (prior && prior.to !== target) this.upgrades.delete(id);
        if (prior?.from === target) fallbacks.add(hostname(target));
        if (target.startsWith('http:') && shouldUpgradeToHttps(target, httpsFirst, fallbacks)) {
          const to = target.replace(/^http:/, 'https:');
          if (this.counts.has(id)) this.upgrades.set(id, { from: target, to });
          target = to;
        }
        if (target !== d.url) return done({ redirectURL: target });
      }
      if (main) return done({});

      const source = d.referrer || d.webContents?.getURL() || '';
      const request = fromElectronDetails({ ...d, referrer: source });
      if (request.type === 'other') request.guessTypeOfRequest();
      let result = this.engine.match(request);
      if (!main && level === 'strict' && !result.match && !result.exception) {
        const url = new URL(d.url);
        const alias = aliases.get(url.hostname);
        if (alias && alias !== url.hostname) {
          url.hostname = alias;
          result = this.engine.match(fromElectronDetails({ ...d, referrer: source, url: url.href }));
        }
      }
      if (!result.match && !result.redirect) return done({});
      if (id !== undefined && this.counts.has(id)) {
        this.counts.set(id, this.count(id) + 1);
        this.changed(id);
      }
      done(result.redirect ? { redirectURL: result.redirect.dataUrl } : { cancel: true });
    });
  }
}

import { app, ipcMain, type Session, type WebContents } from 'electron';
import { resolveCname } from 'node:dns/promises';
import { isIP } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ElectronBlocker, fromElectronDetails } from '@ghostery/adblocker-electron';
import { transport } from './security';
import { cleanUrl } from '@nyx/adblock-core';
import type { Storage } from './storage';
import { hostname } from './url';

type Details = Electron.OnBeforeRequestListenerDetails | Electron.OnHeadersReceivedListenerDetails;
const { visibilitySpoofExclude }: { visibilitySpoofExclude: string[] } =
  require('@nyx/adblock-core/rules/media-hosts.json');
const trackingParams = require('@nyx/adblock-core/rules/tracking-params.json');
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

  track(id: number) { this.counts.set(id, 0); }
  count(id: number) { return this.counts.get(id) ?? 0; }
  forget(id: number) { this.counts.delete(id); }

  attach(ses: Session, profile: Storage) {
    if (this.profiles.has(ses)) return;
    this.profiles.set(ses, profile);
    const aliases = new Aliases();
    for (const filePath of [require.resolve('@ghostery/adblocker-electron-preload'), join(__dirname, '../preload/page.js')])
      ses.registerPreloadScript({ type: 'frame', filePath });

    function mode(d: Details) {
      if (!network.test(d.url)) return 'off';
      const site = d.resourceType === 'mainFrame' ? d.url : d.webContents?.getURL() || d.referrer || d.url;
      return profile.mode(hostname(site));
    }

    ses.webRequest.onBeforeRequest((d, done) => {
      const main = d.resourceType === 'mainFrame';
      const policy = transport(d.url, main, d.method);
      if (policy.cancel || policy.redirectURL) return done(policy);
      const level = mode(d);
      if (level === 'off' || !network.test(d.url)) return done({});
      const id = d.webContentsId;
      if (main) {
        if (d.method === 'GET') {
          const target = cleanUrl(d.url, trackingParams).url;
          if (target !== d.url) return done({ redirectURL: target });
        }
        return done({});
      }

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

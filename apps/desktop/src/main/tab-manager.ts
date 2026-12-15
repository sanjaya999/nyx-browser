import { WebContentsView, powerSaveBlocker, type BrowserWindow, type Session, type WebContents } from 'electron';
import { MediaHub } from './audio-manager';
import {
  MemoryManager, canHibernateTab, isInternalOrBlankUrl, pressurePolicy, systemFreeMB, type MemoryTabSnapshot,
} from './memory-manager';
import type { Storage } from './storage';
import type { NyxBlockingContext } from './shields';
import { webURL, transport } from './security';
import { parseAddress, HOME } from './url';

interface Tab {
  id: number;
  view: WebContentsView | null;
  wcId: number | null;
  url: string;
  title: string;
  icon: string;
  error: string;
  savedBlocked: number;
  sleeping: boolean;
  pinned: boolean;
  muted: boolean;
  lastActiveAt: number;
}


/** Height of the tab strip (40, = titleBarOverlay height) plus the toolbar (46). Keep in sync with styles.css. */
const CHROME_HEIGHT = 86;

export class TabManager {
  readonly tabs = new Map<number, Tab>();
  readonly media = new MediaHub(powerSaveBlocker, () => this.changed());
  readonly memory = new MemoryManager();
  active = 0;
  panel: Panel | null = null;
  suggestionCount = 0;
  find = false;
  matches = '';
  private closed: string[] = [];
  private wcToTab = new Map<number, number>();
  private nextId = 1;
  private lastCacheTrimAt = -Infinity;
  private critical = false;
  private trimming?: Promise<void>;

  constructor(readonly win: BrowserWindow, private ses: Session, readonly profile: Storage,
    private shields: NyxBlockingContext, private changed: () => void,
    private shortcuts: (wc: WebContents) => void) {
    win.on('resize', () => this.layout());
  }

  get current() { return this.tabs.get(this.active)!; }
  get wc() {
    const tab = this.current;
    if (!tab.view || tab.sleeping) this.wake(tab);
    return tab.view!.webContents;
  }

  hasWebContents(wcId: number): boolean {
    return this.wcToTab.has(wcId);
  }

  tabIdForWebContents(wcId: number): number | undefined {
    return this.wcToTab.get(wcId);
  }

  sleepingCount(): number {
    let count = 0;
    for (const tab of this.tabs.values()) if (tab.sleeping) count++;
    return count;
  }

  reportMedia(tabId: number, state: MediaState) {
    this.media.report(tabId, state);
    this.updateBackgroundThrottling();
  }

  private isTabPlayingMedia(id: number): boolean {
    return this.media.audible.has(id) || !!this.media.states.get(id)?.playing;
  }

  private updateBackgroundThrottling() {
    for (const [id, tab] of this.tabs) {
      const wc = tab.view?.webContents;
      if (!wc || wc.isDestroyed()) continue;
      const keepUnthrottled = id === this.active || this.isTabPlayingMedia(id);
      wc.setBackgroundThrottling(!keepUnthrottled);
    }
  }

  layout() {
    const { width, height } = this.win.getContentBounds();
    const y = CHROME_HEIGHT + this.suggestionCount * 36 + (this.media.player ? 44 : 0) + (this.find ? 40 : 0);
    for (const [id, { view, error }] of this.tabs) {
      if (!view) continue;
      view.setVisible(id === this.active && !error);
      view.setBounds({ x: 0, y, width: Math.max(1, width - (this.panel ? 340 : 0)), height: Math.max(1, height - y) });
    }
  }

  list(): TabInfo[] {
    return Array.from(this.tabs, ([id, tab]) => {
      const wc = tab.view?.webContents;
      if (tab.sleeping || !wc || wc.isDestroyed()) {
        return {
          id,
          url: tab.url,
          title: tab.title || (tab.url === HOME ? 'New tab' : tab.url),
          icon: tab.icon,
          error: tab.error,
          muted: tab.muted,
          audible: false,
          loading: false,
          back: false,
          forward: false,
          blocked: tab.savedBlocked,
          sleeping: true,
        };
      }
      return {
        id,
        url: tab.url,
        title: wc.getTitle() || tab.title || (tab.url === HOME ? 'New tab' : tab.url),
        icon: tab.icon,
        error: tab.error,
        muted: wc.isAudioMuted(),
        audible: this.media.audible.has(id),
        loading: wc.isLoading(),
        back: wc.navigationHistory.canGoBack(),
        forward: wc.navigationHistory.canGoForward(),
        blocked: tab.savedBlocked + this.shields.count(wc.id),
        sleeping: false,
      };
    });
  }

  private attachView(tab: Tab): WebContents {
    const view = new WebContentsView({ webPreferences: {
      session: this.ses, contextIsolation: true, sandbox: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false,
      webviewTag: false, backgroundThrottling: false, autoplayPolicy: 'document-user-activation-required',
    } });
    view.setBackgroundColor('#101114');
    const wc = view.webContents;
    const id = tab.id;
    const wcId = wc.id;
    tab.view = view;
    tab.wcId = wcId;
    tab.sleeping = false;
    this.wcToTab.set(wcId, id);
    this.shields.track(wcId);
    if (tab.muted) wc.setAudioMuted(true);
    this.win.contentView.addChildView(view);
    wc.setBackgroundThrottling(id !== this.active && !this.isTabPlayingMedia(id));
    this.shortcuts(wc);
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (this.active === id && webURL(url) && ['foreground-tab', 'background-tab'].includes(disposition)) {
        this.create(url);
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', e => {
      if (!webURL(e.url)) e.preventDefault();
    });
    wc.on('will-redirect', e => {
      if (e.isMainFrame && !webURL(e.url)) e.preventDefault();
    });
    wc.on('audio-state-changed', e => {
      this.media.setAudible(id, e.audible);
      this.updateBackgroundThrottling();
    });
    wc.on('page-favicon-updated', (_, icons) => {
      tab.icon = icons.find(icon => /^https?:\/\//.test(icon)) ?? '';
      this.changed();
    });
    wc.on('page-title-updated', (_, title) => {
      if (title) tab.title = title;
      this.changed();
    });
    wc.on('did-start-loading', this.changed);
    wc.on('did-stop-loading', () => {
      if (!tab.error && wc.getURL()) tab.url = wc.getURL();
      if (wc.getTitle()) tab.title = wc.getTitle();
      this.changed();
    });
    wc.on('did-start-navigation', e => {
      if (!e.isMainFrame || e.isSameDocument) return;
      tab.url = e.url;
      tab.icon = tab.error = '';
    });
    wc.on('did-navigate', (_, url, status) => {
      if ([404, 408, 410, 500, 502, 503, 504].includes(status)) tab.error = 'HTTP ' + status;
      // An aborted navigation leaves the old document and its player alive.
      this.media.remove(id);
      this.updateBackgroundThrottling();
      tab.url = url;
      this.changed();
    });
    wc.on('did-navigate-in-page', (_, url, main) => {
      if (main) { tab.url = url; this.changed(); }
    });
    wc.on('did-finish-load', () => {
      if (wc.getTitle()) tab.title = wc.getTitle();
      if (this.ses.isPersistent() && !tab.error && /^https?:/.test(wc.getURL())) {
        this.profile.recordVisit({ title: wc.getTitle() || tab.url, url: wc.getURL() });
      }
      this.changed();
    });
    wc.on('did-fail-load', (_, code, message, failed, main) => {
      if (!main) return;
      if (code === -3) {
        if (wc.getURL() && !wc.isLoadingMainFrame()) tab.url = wc.getURL();
        return;
      }
      tab.error = message.replace(/^net::/, '') || 'NETWORK_ERROR';
      tab.url = failed || tab.url;
      this.changed();
    });
    wc.on('found-in-page', (_, result) => {
      if (id !== this.active) return;
      this.matches = result.activeMatchOrdinal + ' / ' + result.matches;
      this.changed();
    });
    wc.once('destroyed', () => {
      this.wcToTab.delete(wcId);
      if (tab.view === view && this.tabs.has(id)) this.close(id);
    });
    return wc;
  }

  create(url = HOME) {
    const id = this.nextId++;
    const tab: Tab = {
      id,
      view: null,
      wcId: null,
      url,
      title: url === HOME ? 'New tab' : url,
      icon: '',
      error: '',
      savedBlocked: 0,
      sleeping: false,
      pinned: false,
      muted: false,
      lastActiveAt: Date.now(),
    };
    this.tabs.set(id, tab);
    this.attachView(tab);
    this.select(id);
    this.navigate(url);
    if (url === HOME) this.focusAddress();
  }

  private wake(tab: Tab) {
    if (!tab.sleeping && tab.view) return;
    const wc = this.attachView(tab);
    tab.lastActiveAt = Date.now();
    const url = webURL(tab.url) ? tab.url : HOME;
    void wc.loadURL(url).catch(() => {});
  }

  private detachView(tab: Tab) {
    const { view, wcId } = tab;
    tab.view = null;
    tab.wcId = null;
    if (wcId !== null) {
      this.shields.forget(wcId);
      this.wcToTab.delete(wcId);
    }
    this.media.remove(tab.id);
    if (!view) return;
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
    const wc = view.webContents;
    if (!wc.isDestroyed()) {
      wc.removeAllListeners();
      wc.close();
    }
  }

  private snapshot(tab: Tab): MemoryTabSnapshot {
    const wc = tab.view?.webContents;
    const live = wc && !wc.isDestroyed() ? wc : undefined;
    return {
      id: tab.id,
      url: tab.url,
      active: tab.id === this.active,
      audible: this.media.audible.has(tab.id) || !!live?.isCurrentlyAudible(),
      playing: !!this.media.states.get(tab.id)?.playing,
      loading: !!live?.isLoading(),
      pinned: tab.pinned,
      sleeping: tab.sleeping || !live,
      lastActiveAt: tab.lastActiveAt,
    };
  }

  hibernate(id: number): boolean {
    const tab = this.tabs.get(id);
    // Recheck live playback and loading at the point of teardown, even for manual purge.
    if (!tab?.view || !canHibernateTab(this.snapshot(tab))) return false;
    const wc = tab.view.webContents;
    const url = wc.getURL();
    if (isInternalOrBlankUrl(url)) return false;
    tab.title = wc.getTitle() || tab.title || tab.url;
    if (!tab.error) tab.url = url;
    tab.muted = wc.isAudioMuted();
    tab.savedBlocked += this.shields.count(wc.id);
    tab.sleeping = true;
    this.detachView(tab);
    return true;
  }

  // Iterate the live view index so a long list of sleeping tabs costs nothing per sweep.
  private liveSnapshots() {
    return Array.from(this.wcToTab.values(), id => this.snapshot(this.tabs.get(id)!));
  }

  rendererPids() {
    const pids = new Map<number, number>();
    for (const id of this.wcToTab.values()) {
      const wc = this.tabs.get(id)?.view?.webContents;
      if (wc && !wc.isDestroyed()) pids.set(id, wc.getOSProcessId());
    }
    return pids;
  }

  private sleepSelected(ids: number[]) {
    let slept = 0;
    for (const id of ids) if (this.hibernate(id)) slept++;
    if (slept) this.changed();
    return slept;
  }

  sweepIdleTabs(policy = pressurePolicy(systemFreeMB())): number {
    if (this.win.isDestroyed() || !this.profile.settings.memorySaver) return 0;
    const tabs = this.liveSnapshots();
    const slept = this.sleepSelected(this.memory.evaluate(tabs, true, Date.now(), policy));
    const critical = policy.tier === 'critical';
    // Trim immediately on entry, then at most once per critical idle period.
    if (critical) this.trimSessionCache(!this.critical, policy.idleTimeoutMs);
    else if (slept) this.trimSessionCache();
    this.critical = critical;
    return slept;
  }

  sleepIdleTabsNow(): number {
    if (this.win.isDestroyed()) return 0;
    const tabs = this.liveSnapshots();
    const slept = this.sleepSelected(this.memory.evaluateSleepNow(tabs));
    this.trimSessionCache(true);
    return slept;
  }

  private trimSessionCache(force = false, interval = 120_000) {
    const now = Date.now();
    if (this.trimming || (!force && now - this.lastCacheTrimAt < interval)) return;
    this.lastCacheTrimAt = now;
    // Only compiled code, never cookies, logins, media, or site storage.
    this.trimming = this.ses.clearCodeCaches({}).catch(() => {}).finally(() => {
      this.trimming = undefined;
    });
  }

  toggleBookmark() {
    const { url } = this.current;
    const p = this.profile;
    if (!/^https?:\/\//.test(url)) return;
    if (p.bookmarks.some(e => e.url === url)) p.bookmarks = p.bookmarks.filter(e => e.url !== url);
    else p.bookmarks.unshift({ url, title: this.wc.getTitle() || url });
    p.save();
  }

  focusAddress() {
    this.win.webContents.focus();
    this.win.webContents.send('nyx:focus');
  }

  select(id: number) {
    const next = this.tabs.get(id);
    if (!next) return;
    if (this.find) this.setFind(false);
    const now = Date.now();
    const prev = this.tabs.get(this.active);
    if (prev && prev.id !== id) prev.lastActiveAt = now;
    this.active = id;
    next.lastActiveAt = now;
    if (next.sleeping || !next.view) this.wake(next);
    this.updateBackgroundThrottling();
    this.layout();
    this.wc.focus();
    this.changed();
  }

  navigate(input: string) {
    const wc = this.wc;
    const parsed = parseAddress(input, this.profile.settings.engine);
    const url = transport(parsed.url, true, 'GET').redirectURL ?? parsed.url;
    this.current.url = url;
    void wc.loadURL(url).catch(() => {});
  }

  setFind(show: boolean) {
    this.find = show;
    this.matches = '';
    if (show) this.win.webContents.focus();
    else if (this.current) {
      this.wc.stopFindInPage('clearSelection');
      this.wc.focus();
    }
    this.changed();
  }

  mute(id: number) {
    const wc = this.tabs.get(id)?.view?.webContents;
    if (wc && !wc.isDestroyed()) wc.setAudioMuted(!wc.isAudioMuted());
    this.changed();
  }

  control(command: MediaCommand) {
    const wc = this.tabs.get(this.media.player?.id ?? -1)?.view?.webContents;
    if (wc && !wc.isDestroyed()) this.media.control(wc, command);
  }

  reopen() {
    const url = this.closed.pop();
    if (url) this.create(url);
  }

  close(id: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const index = [...this.tabs.keys()].indexOf(id);
    this.tabs.delete(id);
    this.closed.push(tab.url);
    if (this.closed.length > 25) this.closed.shift();
    this.detachView(tab);
    if (!tab.sleeping && this.profile.settings.memorySaver) this.trimSessionCache();
    if (!this.tabs.size) this.win.close();
    else if (id === this.active) this.select([...this.tabs.keys()][Math.min(index, this.tabs.size - 1)]);
    this.changed();
  }

  dispose() {
    this.memory.stop();
    for (const tab of this.tabs.values()) this.detachView(tab);
    this.tabs.clear();
    this.media.stop();
  }
}

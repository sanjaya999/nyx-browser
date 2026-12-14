import { WebContentsView, powerSaveBlocker, type BrowserWindow, type Session, type WebContents } from 'electron';
import { MediaHub } from './audio-manager';
import { MemoryManager, type MemoryTabSnapshot } from './memory-manager';
import type { Storage } from './storage';
import type { NyxBlockingContext } from './shields';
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
  lastActiveAt: number;
}

export class TabManager {
  readonly tabs = new Map<number, Tab>();
  readonly media = new MediaHub(powerSaveBlocker, () => this.changed());
  readonly memory = new MemoryManager();
  active = 0;
  panel: Panel | null = null;
  find = false;
  matches = '';
  private closed: string[] = [];
  private wcToTab = new Map<number, number>();
  private nextId = 1;
  private lastCacheTrimAt = 0;

  constructor(readonly win: BrowserWindow, private ses: Session, readonly profile: Storage,
    private shields: NyxBlockingContext, private changed: () => void,
    private shortcuts: (wc: WebContents) => void) {
    win.on('resize', () => this.layout());
    this.memory.start(() => this.sweepIdleTabs());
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
    const y = 80 + (this.media.player ? 44 : 0) + (this.find ? 40 : 0);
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
          muted: false,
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
      nodeIntegrationInSubFrames: true, webSecurity: true, allowRunningInsecureContent: false,
      webviewTag: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    } });
    view.setBackgroundColor('#101114');
    const wc = view.webContents;
    const id = tab.id;
    const wcId = wc.id;
    tab.view = view;
    tab.wcId = wcId;
    tab.sleeping = false;
    this.wcToTab.set(wcId, id);
    this.win.contentView.addChildView(view);
    wc.setBackgroundThrottling(id !== this.active && !this.isTabPlayingMedia(id));
    this.shortcuts(wc);
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) this.create(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', e => {
      if (e.url !== HOME && !/^https?:\/\//i.test(e.url)) e.preventDefault();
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
      this.media.remove(id);
      this.updateBackgroundThrottling();
    });
    wc.on('did-navigate', (_, url) => {
      this.shields.committed(wcId);
      tab.url = url;
      this.changed();
    });
    wc.on('did-navigate-in-page', (_, url, main) => {
      if (main) { tab.url = url; this.changed(); }
    });
    wc.on('did-finish-load', () => {
      if (wc.getTitle()) tab.title = wc.getTitle();
      if (this.ses.isPersistent() && !tab.error && /^https?:/.test(wc.getURL())) {
        this.profile.history.unshift({ title: wc.getTitle() || tab.url, url: wc.getURL() });
        this.profile.history.splice(2000);
        this.profile.save();
      }
      this.changed();
    });
    wc.on('did-fail-load', (_, code, message, failed, main) => {
      if (!main) return;
      if (code === -3) {
        if (wc.getURL() && !wc.isLoadingMainFrame()) tab.url = wc.getURL();
        return;
      }
      const retry = this.shields.fallback(this.ses, wcId, failed, message);
      if (retry) void wc.loadURL(retry).catch(() => {});
      else {
        tab.error = code === -20 ? 'Blocked by Shields' : message;
        tab.url = failed || tab.url;
        this.changed();
      }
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
    const url = this.shields.begin(this.ses, wc.id, tab.url, false);
    void wc.loadURL(url).catch(() => {});
  }

  hibernate(id: number): boolean {
    const tab = this.tabs.get(id);
    if (!tab || tab.sleeping || !tab.view) return false;
    const wc = tab.view.webContents;
    if (
      id === this.active ||
      this.isTabPlayingMedia(id) ||
      tab.pinned ||
      (!wc.isDestroyed() && wc.isLoading())
    ) {
      return false;
    }
    if (!wc.isDestroyed()) {
      tab.title = wc.getTitle() || tab.title || (tab.url === HOME ? 'New tab' : tab.url);
      if (!tab.error && wc.getURL()) tab.url = wc.getURL();
    }
    if (tab.wcId !== null) {
      tab.savedBlocked += this.shields.count(tab.wcId);
      this.shields.forget(tab.wcId);
      this.wcToTab.delete(tab.wcId);
    }
    const view = tab.view;
    tab.view = null;
    tab.wcId = null;
    tab.sleeping = true;
    this.media.remove(id);
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
    if (!wc.isDestroyed()) wc.close();
    return true;
  }

  private snapshotTabs(): MemoryTabSnapshot[] {
    return Array.from(this.tabs, ([id, tab]) => {
      const wc = tab.view?.webContents;
      return {
        id,
        url: tab.url,
        active: id === this.active,
        audible: this.media.audible.has(id),
        playing: this.isTabPlayingMedia(id),
        loading: !!wc && !wc.isDestroyed() && wc.isLoading(),
        pinned: tab.pinned,
        sleeping: tab.sleeping,
        lastActiveAt: tab.lastActiveAt,
      };
    });
  }

  sweepIdleTabs(): number {
    if (this.win.isDestroyed()) return 0;
    const ids = this.memory.evaluate(this.snapshotTabs(), this.profile.settings.memorySaver);
    let slept = 0;
    for (const id of ids) {
      if (this.hibernate(id)) slept++;
    }
    if (slept > 0) {
      this.trimSessionCache();
      this.changed();
    }
    return slept;
  }

  sleepIdleTabsNow(): number {
    if (this.win.isDestroyed()) return 0;
    const ids = this.memory.evaluateSleepNow(this.snapshotTabs());
    let slept = 0;
    for (const id of ids) {
      if (this.hibernate(id)) slept++;
    }
    if (slept > 0) {
      this.trimSessionCache(true);
      this.changed();
    }
    return slept;
  }

  private trimSessionCache(force = false) {
    const now = Date.now();
    if (!force && now - this.lastCacheTrimAt < 120_000) return;
    this.lastCacheTrimAt = now;
    // Clear compiled code caches only; never touches cookies, logins, or storage.
    void this.ses.clearCodeCaches({}).catch(() => {});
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
    const url = this.shields.begin(this.ses, wc.id, parsed.url, parsed.implicit);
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
    if (tab.wcId !== null) {
      this.shields.forget(tab.wcId);
      this.wcToTab.delete(tab.wcId);
    }
    this.media.remove(id);
    const view = tab.view;
    tab.view = null;
    tab.wcId = null;
    if (view) {
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
      if (!view.webContents.isDestroyed()) view.webContents.close();
      if (this.profile.settings.memorySaver) this.trimSessionCache();
    }
    if (!this.tabs.size) this.win.close();
    else if (id === this.active) this.select([...this.tabs.keys()][Math.min(index, this.tabs.size - 1)]);
    this.changed();
  }

  dispose() {
    this.memory.stop();
    for (const [id, tab] of this.tabs) {
      this.tabs.delete(id);
      if (tab.wcId !== null) {
        this.shields.forget(tab.wcId);
        this.wcToTab.delete(tab.wcId);
      }
      const view = tab.view;
      tab.view = null;
      tab.wcId = null;
      if (view && !view.webContents.isDestroyed()) view.webContents.close();
    }
    this.media.stop();
  }
}

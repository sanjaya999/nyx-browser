import { WebContentsView, powerSaveBlocker, type BrowserWindow, type Session, type WebContents } from 'electron';
import { MediaHub } from './audio-manager';
import {
  MemoryManager, canHibernateTab, isInternalOrBlankUrl, pressurePolicy, systemFreeMB, type MemoryTabSnapshot,
} from './memory-manager';
import { safeIcon, type Storage } from './storage';
import type { NyxBlockingContext } from './shields';
import { isSafeViewSourceURL, webURL, transport } from './security';
import { parseAddress, HOME, hostname } from './url';
import { installContextMenu, type ContextMenuOptions } from './context-menu';
import { DockedDevTools, dockedDevToolsWidth } from './devtools';
import type { SavedWindow } from './session-store';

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
  /** The tab whose link opened this one, so its children open beside it like Chrome. */
  openerId?: number;
  thumbnailTimer?: ReturnType<typeof setTimeout>;
}


/** Height of the tab strip (40, = titleBarOverlay height) plus the toolbar (46). Keep in sync with styles.css. */
export const CHROME_HEIGHT = 86;
/** Height of the optional bookmarks bar below the toolbar. Keep in sync with --bar-h in styles.css. */
export const BOOKMARKS_BAR_HEIGHT = 32;
const THUMBNAIL_DELAY_MS = 2000;

function internalExtensionURL(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (url.protocol === 'chrome-extension:' && /^[a-p]{32}$/.test(url.hostname) && !url.username && !url.password) return input;
  } catch { /* Not an extension URL. */ }
}

interface ClosedTab { url: string; index: number; pinned: boolean }

export interface TabExtensionUpdates {
  url?: string;
  title?: string;
  status?: 'loading' | 'complete';
  favIconUrl?: string;
}

export interface TabExtensionEvents {
  activated(tabId: number): void;
  updated(tabId: number, changeInfo: TabExtensionUpdates): void;
  removed(tabId: number, isWindowClosing: boolean): void;
}

export class TabManager {
  readonly tabs = new Map<number, Tab>();
  readonly media = new MediaHub(powerSaveBlocker, () => this.changed());
  readonly memory = new MemoryManager();
  readonly devtools: DockedDevTools;
  active = 0;
  panel: Panel | null = null;
  suggestionCount = 0;
  find = false;
  matches = '';
  extensionEvents?: TabExtensionEvents;
  /** Handles links between Nyx's own pages (e.g. removing a new-tab tile). Returns true when handled. */
  internalLink?: (wc: WebContents, url: string) => boolean;
  private closed: ClosedTab[] = [];
  private wcToTab = new Map<number, number>();
  private nextId = 1;
  private lastCacheTrimAt = -Infinity;
  private critical = false;
  private trimming?: Promise<void>;
  private disposed = false;
  private fullscreenTabId: number | null = null;

  constructor(readonly win: BrowserWindow, private ses: Session, readonly profile: Storage,
    private shields: NyxBlockingContext, private changed: () => void,
    private shortcuts: (wc: WebContents) => void, private openPrivate?: (url?: string) => void) {
    this.devtools = new DockedDevTools(win, () => {
      if (!this.disposed && !this.win.isDestroyed()) this.layout();
    });
    win.on('resize', () => this.layout());
    win.on('enter-full-screen', () => this.layout());
    win.on('leave-full-screen', () => this.layout());
  }

  get isHtmlFullscreen() { return this.fullscreenTabId === this.active; }

  /** The bookmarks bar shows once there is something on it, like Chrome's default. */
  get bookmarksBarVisible() {
    return this.profile.settings.bookmarksBar && this.profile.bookmarks.length > 0;
  }

  get chromeHeight() {
    return CHROME_HEIGHT + (this.bookmarksBarVisible ? BOOKMARKS_BAR_HEIGHT : 0);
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
    if (this.win.isDestroyed()) return;
    const { width, height } = this.win.getContentBounds();
    if (this.fullscreenTabId === this.active) {
      const fullWidth = Math.max(1, width);
      const fullHeight = Math.max(1, height);
      for (const [id, { view, error }] of this.tabs) {
        if (!view) continue;
        const active = id === this.active && !error;
        view.setVisible(active);
        if (active) view.setBounds({ x: 0, y: 0, width: fullWidth, height: fullHeight });
      }
      if (this.devtools.isOpen) this.devtools.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      return;
    }
    const y = this.chromeHeight + this.suggestionCount * 36 + (this.media.player ? 44 : 0) + (this.find ? 40 : 0);
    const contentHeight = Math.max(1, height - y);
    const available = Math.max(1, width - (this.panel ? 340 : 0));
    const docked = this.devtools.isOpen && this.devtools.tabId === this.active;
    const dockWidth = docked ? Math.min(Math.max(0, available - 1), dockedDevToolsWidth(available)) : 0;
    const pageWidth = Math.max(1, available - dockWidth);
    for (const [id, { view, error }] of this.tabs) {
      if (!view) continue;
      view.setVisible(id === this.active && !error);
      view.setBounds({ x: 0, y, width: id === this.active ? pageWidth : available, height: contentHeight });
    }
    if (docked) {
      this.devtools.setBounds({ x: pageWidth, y, width: dockWidth, height: contentHeight });
    }
  }

  private extensionUpdate(tabId: number, changeInfo: TabExtensionUpdates) {
    try { this.extensionEvents?.updated(tabId, changeInfo); } catch { /* Extension listeners are best effort. */ }
  }

  private extensionActivated(tabId: number) {
    try { this.extensionEvents?.activated(tabId); } catch { /* Extension listeners are best effort. */ }
  }

  private extensionRemoved(tabId: number) {
    try { this.extensionEvents?.removed(tabId, false); } catch { /* Extension listeners are best effort. */ }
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
          pinned: tab.pinned,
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
        pinned: tab.pinned,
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
        // Middle/Ctrl-click opens in the background, beside the page that opened it.
        this.create(url, { active: disposition === 'foreground-tab', openerId: id });
      }
      return { action: 'deny' };
    });
    const navigable = (url: string) => !!webURL(url) || isSafeViewSourceURL(url);
    wc.on('will-navigate', e => {
      if (this.internalLink?.(wc, e.url)) { e.preventDefault(); return; }
      if (!navigable(e.url)) e.preventDefault();
    });
    wc.on('will-redirect', e => {
      if (e.isMainFrame && !navigable(e.url)) e.preventDefault();
    });
    installContextMenu(wc, () => this.contextMenuOptions(tab), this.win);
    wc.on('audio-state-changed', e => {
      this.media.setAudible(id, e.audible);
      this.updateBackgroundThrottling();
    });
    wc.on('enter-html-full-screen', () => {
      this.fullscreenTabId = id;
      this.layout();
      this.changed();
    });
    wc.on('leave-html-full-screen', () => {
      if (this.fullscreenTabId === id) {
        this.fullscreenTabId = null;
        this.layout();
        this.changed();
      }
    });
    wc.on('page-favicon-updated', (_, icons) => {
      tab.icon = icons.find(icon => /^https?:\/\//.test(icon)) ?? '';
      if (tab.icon) this.extensionUpdate(id, { favIconUrl: tab.icon });
      this.changed();
    });
    wc.on('page-title-updated', (_, title) => {
      if (title) tab.title = title;
      if (title) this.extensionUpdate(id, { title });
      this.changed();
    });
    wc.on('did-start-loading', () => {
      this.changed();
      this.extensionUpdate(id, { status: 'loading' });
    });
    wc.on('did-stop-loading', () => {
      if (!tab.error && wc.getURL()) tab.url = wc.getURL();
      if (wc.getTitle()) tab.title = wc.getTitle();
      this.changed();
      this.extensionUpdate(id, { status: 'complete' });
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
      this.extensionUpdate(id, { url });
    });
    wc.on('did-navigate-in-page', (_, url, main) => {
      if (main) { tab.url = url; this.changed(); this.extensionUpdate(id, { url }); this.scheduleThumbnail(tab); }
    });
    wc.on('did-finish-load', () => {
      if (wc.getTitle()) tab.title = wc.getTitle();
      if (this.ses.isPersistent() && !tab.error && /^https?:/.test(wc.getURL())) {
        this.profile.recordVisit({ title: wc.getTitle() || tab.url, url: wc.getURL() });
      }
      if (id === this.active && tab.url === HOME) this.focusAddress();
      this.scheduleThumbnail(tab);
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
    wc.on('render-process-gone', (_, details) => {
      if (details.reason === 'clean-exit') return;
      tab.error = details.reason === 'oom' ? 'OUT_OF_MEMORY' : 'RENDERER_CRASHED';
      this.changed();
    });
    wc.once('destroyed', () => {
      this.wcToTab.delete(wcId);
      if (tab.view === view && this.tabs.has(id) && !tab.error) this.close(id);
    });
    return wc;
  }

  create(url = HOME, options: { active?: boolean; pinned?: boolean; index?: number; openerId?: number } = {}) {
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
      pinned: options.pinned === true,
      muted: false,
      lastActiveAt: Date.now(),
    };
    const opener = options.openerId !== undefined && this.tabs.has(options.openerId) ? options.openerId : undefined;
    if (opener !== undefined) tab.openerId = opener;
    const index = options.index !== undefined && Number.isInteger(options.index) ? options.index
      : opener !== undefined ? this.indexAfterOpener(opener) : undefined;
    this.tabs.set(id, tab);
    if (index !== undefined || tab.pinned) this.place(id, index ?? 0);
    const view = this.attachView(tab);
    if (options.active === false) {
      const internal = internalExtensionURL(url);
      const parsed = parseAddress(url, this.profile.settings.engine);
      const target = internal ?? (transport(parsed.url, true, 'GET').redirectURL ?? parsed.url);
      tab.url = target;
      void view.loadURL(target).catch(() => {});
      this.layout();
      this.changed();
    } else {
      const isHome = url === HOME;
      this.select(id, !isHome);
      if (isHome) {
        this.navigate(url);
        this.focusAddress();
      } else if (isSafeViewSourceURL(url)) {
        void this.wc.loadURL(url).catch(() => {});
      } else this.navigateTab(id, url);
    }
    return id;
  }

  /** Restore a saved window: every tab stays unloaded until it is selected, so startup stays light. */
  restore(saved: SavedWindow) {
    const ids: number[] = [];
    for (const entry of saved.tabs) {
      if (!webURL(entry.url)) continue;
      const id = this.nextId++;
      this.tabs.set(id, {
        id, view: null, wcId: null, url: entry.url, title: entry.title || entry.url, icon: '', error: '',
        savedBlocked: 0, sleeping: true, pinned: entry.pinned === true, muted: false, lastActiveAt: Date.now(),
      });
      ids.push(id);
    }
    if (!ids.length) return false;
    // Pinned tabs always sit at the left, whatever order an older session file had.
    const order = this.order;
    this.reorder([...order.filter(id => this.tabs.get(id)!.pinned), ...order.filter(id => !this.tabs.get(id)!.pinned)]);
    this.select(ids[Math.max(0, Math.min(ids.length - 1, saved.active))]);
    return true;
  }

  /** Open web pages in tab order, for "continue where you left off". */
  sessionSnapshot(): SavedWindow {
    const tabs: SavedWindow['tabs'] = [];
    let active = 0;
    for (const [id, tab] of this.tabs) {
      const wc = tab.view?.webContents;
      const live = !tab.sleeping && wc && !wc.isDestroyed() ? wc : undefined;
      const url = (!tab.error && live?.getURL()) || tab.url;
      if (!webURL(url)) continue;
      if (id === this.active) active = tabs.length;
      tabs.push({ url, title: live?.getTitle() || tab.title || url, ...(tab.pinned ? { pinned: true } : {}) });
    }
    return { tabs, active: Math.min(active, Math.max(0, tabs.length - 1)) };
  }

  /** Capture a small local preview of the visible page for the new-tab tiles. */
  private scheduleThumbnail(tab: Tab) {
    clearTimeout(tab.thumbnailTimer);
    if (!this.ses.isPersistent() || !this.profile.settings.rememberHistory) return;
    tab.thumbnailTimer = setTimeout(() => {
      tab.thumbnailTimer = undefined;
      const wc = tab.view?.webContents;
      if (this.disposed || tab.id !== this.active || tab.error || !wc || wc.isDestroyed() ||
          typeof wc.capturePage !== 'function' || this.fullscreenTabId !== null) return;
      const url = wc.getURL();
      if (!/^https:/.test(url)) return;
      wc.capturePage().then(image => {
        if (image.isEmpty() || wc.isDestroyed() || wc.getURL() !== url) return;
        const preview = image.resize({ width: 400, quality: 'good' });
        this.profile.thumbnails.set(url, 'data:image/jpeg;base64,' + preview.toJPEG(68).toString('base64'));
      }).catch(() => {});
    }, THUMBNAIL_DELAY_MS);
  }

  private contextMenuOptions(tab: Tab): ContextMenuOptions {
    return {
      engine: this.profile.settings.engine,
      window: this.win,
      openInNewTab: url => {
        if (webURL(url) || isSafeViewSourceURL(url)) this.create(url);
      },
      openInPrivateWindow: this.openPrivate
        ? url => {
            const safe = webURL(url);
            if (safe) this.openPrivate?.(safe.href);
          }
        : undefined,
      openDevTools: () => this.openDevTools(tab.id),
    };
  }

  openDevTools(id = this.active) {
    if (!this.tabs.has(id)) return;
    if (id !== this.active) this.select(id);
    const tab = this.tabs.get(id);
    if (!tab || id !== this.active) return;
    const wc = this.wc;
    if (this.devtools.isOpen && this.devtools.tabId === id) {
      this.devtools.focus();
      return;
    }
    this.devtools.open(id, wc);
  }

  closeDevTools() {
    this.devtools.close();
  }

  toggleDevTools() {
    const tab = this.current;
    if (!tab) return;
    if (this.devtools.isOpen && this.devtools.tabId === tab.id) this.closeDevTools();
    else this.openDevTools(tab.id);
  }

  private wake(tab: Tab) {
    if (!tab.sleeping && tab.view) return;
    const wc = this.attachView(tab);
    tab.lastActiveAt = Date.now();
    const url = internalExtensionURL(tab.url) ?? (webURL(tab.url) || isSafeViewSourceURL(tab.url) ? tab.url : HOME);
    void wc.loadURL(url).catch(() => {});
  }

  private detachView(tab: Tab) {
    clearTimeout(tab.thumbnailTimer);
    tab.thumbnailTimer = undefined;
    if (this.fullscreenTabId === tab.id) this.fullscreenTabId = null;
    if (this.devtools.tabId === tab.id) this.devtools.close();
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
    else {
      const icon = this.current.icon;
      p.bookmarks.unshift({ url, title: this.wc.getTitle() || url, ...(safeIcon(icon) ? { icon } : {}) });
    }
    this.layout();
    p.save();
  }

  focusAddress() {
    if (this.win.isDestroyed()) return;
    if (typeof this.win.isFocused === 'function' && !this.win.isFocused() && typeof this.win.focus === 'function') {
      this.win.focus();
    }
    this.win.webContents.focus();
    this.win.webContents.send('nyx:focus');
  }

  select(id: number, focusTab = true) {
    const next = this.tabs.get(id);
    if (!next) return;
    if (this.find) this.setFind(false);
    const now = Date.now();
    const prev = this.tabs.get(this.active);
    const changedTab = prev?.id !== id;
    if (prev && changedTab) {
      prev.lastActiveAt = now;
      if (this.devtools.isOpen) this.devtools.close();
    }
    this.active = id;
    next.lastActiveAt = now;
    if (next.sleeping || !next.view) this.wake(next);
    this.updateBackgroundThrottling();
    this.layout();
    if (focusTab && next.url !== HOME) this.wc.focus();
    else if (next.url === HOME) this.focusAddress();
    this.changed();
    if (changedTab) this.extensionActivated(id);
  }

  navigate(input: string) {
    const wc = this.wc;
    const parsed = parseAddress(input, this.profile.settings.engine);
    const url = transport(parsed.url, true, 'GET').redirectURL ?? parsed.url;
    this.current.url = url;
    void wc.loadURL(url).catch(() => {});
  }

  navigateTab(id: number, input: string) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const internal = internalExtensionURL(input);
    const parsed = parseAddress(input, this.profile.settings.engine);
    const url = internal ?? (transport(parsed.url, true, 'GET').redirectURL ?? parsed.url);
    tab.url = url;
    if (!tab.view || tab.sleeping) {
      this.wake(tab);
      this.layout();
    } else {
      void tab.view.webContents.loadURL(url).catch(() => {});
    }
    this.changed();
  }

  setMuted(id: number, muted: boolean) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.muted = muted;
    const wc = tab.view?.webContents;
    if (wc && !wc.isDestroyed()) wc.setAudioMuted(muted);
    this.changed();
  }

  reloadTab(id: number, bypassCache = false) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (!tab.view || tab.sleeping) {
      this.wake(tab);
      this.layout();
      this.changed();
      return;
    }
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return;
    if (bypassCache) wc.reloadIgnoringCache();
    else wc.reload();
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

  get canReopen() { return this.closed.length > 0; }

  /** Reopen the last closed tab where it was, pinned again if it was pinned. */
  reopen() {
    const entry = this.closed.pop();
    if (entry) this.create(entry.url, { index: entry.index, pinned: entry.pinned });
  }

  /** Tab ids in strip order. */
  get order() { return [...this.tabs.keys()]; }

  get pinnedCount() {
    let count = 0;
    for (const tab of this.tabs.values()) if (tab.pinned) count++;
    return count;
  }

  private reorder(ids: number[]) {
    const entries = ids.map(id => [id, this.tabs.get(id)!] as const);
    this.tabs.clear();
    for (const [id, tab] of entries) this.tabs.set(id, tab);
  }

  /** Put a tab at `index`, clamped so pinned tabs stay left of every unpinned tab. Returns true if it moved. */
  private place(id: number, index: number): boolean {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    const from = this.order.indexOf(id);
    const others = this.order.filter(other => other !== id);
    const pinned = others.filter(other => this.tabs.get(other)!.pinned).length;
    const target = tab.pinned ? Math.max(0, Math.min(pinned, index)) : Math.max(pinned, Math.min(others.length, index));
    if (target === from) return false;
    others.splice(target, 0, id);
    this.reorder(others);
    return true;
  }

  /** Children of a page open to its right, after the ones it already opened. */
  private indexAfterOpener(opener: number) {
    const ids = this.order;
    let index = ids.indexOf(opener) + 1;
    while (index < ids.length && this.tabs.get(ids[index])!.openerId === opener) index++;
    return index;
  }

  /** Move a tab to a strip position (drag, Ctrl+Shift+PageUp/PageDown). */
  move(id: number, index: number) {
    if (!Number.isSafeInteger(index) || !this.place(id, index)) return false;
    const tab = this.tabs.get(id)!;
    tab.openerId = undefined;
    this.changed();
    return true;
  }

  /** Move a tab one place left or right inside its pinned/unpinned group. */
  shift(id: number, step: -1 | 1) {
    const index = this.order.indexOf(id);
    return index >= 0 && this.move(id, index + step);
  }

  setPinned(id: number, pinned: boolean) {
    const tab = this.tabs.get(id);
    if (!tab || tab.pinned === pinned) return;
    tab.pinned = pinned;
    // Pinning appends to the pinned group; unpinning puts the tab first among the rest.
    this.place(id, this.order.filter(other => other !== id && this.tabs.get(other)!.pinned).length);
    this.changed();
  }

  isMuted(id: number) {
    const tab = this.tabs.get(id);
    const wc = tab?.view?.webContents;
    return wc && !wc.isDestroyed() ? wc.isAudioMuted() : !!tab?.muted;
  }

  /** Mute or unmute every tab in this window showing the same site as `id`. */
  toggleSiteMuted(id: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const muted = !this.isMuted(id);
    const host = /^https?:/.test(tab.url) ? hostname(tab.url) : '';
    for (const [other, entry] of this.tabs) {
      if (other === id || (host && /^https?:/.test(entry.url) && hostname(entry.url) === host)) this.setMuted(other, muted);
    }
  }

  duplicate(id: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const wc = tab.view?.webContents;
    const url = (!tab.sleeping && !tab.error && wc && !wc.isDestroyed() && wc.getURL()) || tab.url;
    if (url !== HOME && !webURL(url)) return;
    return this.create(url, { index: this.order.indexOf(id) + 1, pinned: tab.pinned });
  }

  newTabRight(id: number) {
    if (!this.tabs.has(id)) return;
    return this.create(HOME, { index: this.order.indexOf(id) + 1 });
  }

  /** Close many tabs without waking or flashing the ones that are going away. */
  private closeMany(keep: number, ids: number[]) {
    if (!ids.length) return;
    if (ids.includes(this.active)) this.select(keep);
    for (const id of ids) this.close(id);
  }

  /** Pinned tabs survive bulk closes, like Firefox and Brave. */
  closeOthers(id: number) {
    if (!this.tabs.has(id)) return;
    this.closeMany(id, this.order.filter(other => other !== id && !this.tabs.get(other)!.pinned));
  }

  closeToRight(id: number) {
    const ids = this.order;
    const index = ids.indexOf(id);
    if (index < 0) return;
    this.closeMany(id, ids.slice(index + 1).filter(other => !this.tabs.get(other)!.pinned));
  }

  close(id: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const index = [...this.tabs.keys()].indexOf(id);
    this.tabs.delete(id);
    for (const other of this.tabs.values()) if (other.openerId === id) other.openerId = undefined;
    this.closed.push({ url: tab.url, index, pinned: tab.pinned });
    if (this.closed.length > 25) this.closed.shift();
    this.detachView(tab);
    if (!tab.sleeping && this.profile.settings.memorySaver) this.trimSessionCache();
    this.extensionRemoved(id);
    if (!this.tabs.size) this.win.close();
    else if (id === this.active) this.select([...this.tabs.keys()][Math.min(index, this.tabs.size - 1)]);
    this.changed();
  }

  dispose() {
    this.disposed = true;
    this.devtools.dispose();
    this.memory.stop();
    for (const [id, tab] of this.tabs) {
      this.detachView(tab);
      try { this.extensionEvents?.removed(id, true); } catch { /* Extension listeners are best effort. */ }
    }
    this.tabs.clear();
    this.media.stop();
  }
}

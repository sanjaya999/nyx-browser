import { allowWidevinePermission, widevineStatus } from './widevine';
import { listingId } from './web-store';
import { shellAsset, shellURL } from './shell-assets';
import { app, BrowserWindow, dialog, Menu, session, type Session, type WebContents } from 'electron';
import { editMenuTemplate } from './tab-menu';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pageFailure } from './page-failure';
import { ExtensionManager } from './extensions';
import { Downloads } from './downloads';
import { attributeMemory, pressurePolicy, systemFreeMB } from './memory-manager';
import { loginOrigin, vaultAvailable } from './logins';
import { Storage } from './storage';
import type { NyxBlockingContext } from './shields';
import { TabManager } from './tab-manager';
import { isQuitting, PlaybackTray } from './tray';
import { applyNewTabCommand, newTabCSP, newTabPage } from './newtab';
import { Toasts } from './toast';
import { groupHistory } from './history';
import type { SavedWindow } from './session-store';
import type { Updater } from './updates';
import { HOME, hostname } from './url';
import { webURL } from './security';

const sessions = new WeakMap<Electron.Session, {
  windows: Set<Browser>; downloads: Downloads; extensions?: ExtensionManager;
}>();

export class Browser {
  readonly win = new BrowserWindow({
    title: 'Nyx Browser', width: 1260, height: 840, minWidth: 850, minHeight: 480,
    backgroundColor: '#0c0d10', icon: join(__dirname, '../../resources/icon.png'),
    // Tabs live in the title bar (Chrome/Brave style); the OS draws themed window controls.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0c0d10', symbolColor: '#c9cedb', height: 40 },
    webPreferences: { preload: join(__dirname, '../preload/chrome.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, partition: 'nyx-shell-' + randomUUID() },
  });
  readonly extensions?: ExtensionManager;
  readonly tabs: TabManager;
  readonly downloads: Downloads;
  readonly tray: PlaybackTray;
  readonly toasts: Toasts;
  readonly session: Session;
  private disposed = false;
  private pending?: ReturnType<typeof setTimeout>;
  private closeConfirmed = false;
  private shownPanel: Panel | null = null;
  private confirming = false;
  /** Called after every state push, so the app can remember open tabs. */
  onStateChange?: () => void;
  /** Called once a close is going ahead (after any confirmation), before the window tears down. */
  onClosing?: () => void;

  constructor(readonly incognito: boolean, profile: Storage, shields: NyxBlockingContext,
    readonly openPrivate: (url?: string) => void, readonly openNormal?: () => void, readonly updater?: Updater,
    initialUrl?: string, restore?: SavedWindow) {
    const ses = session.fromPartition(incognito ? 'nyx-private-' + randomUUID() : 'persist:nyx');
    this.session = ses;
    shields.attach(ses, profile);
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      callback(allowWidevinePermission(permission, details?.requestingUrl));
    });
    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) =>
      allowWidevinePermission(permission, details?.requestingUrl || requestingOrigin));
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_request, respond) => respond(null));
    let shared = sessions.get(ses);
    if (!shared) ses.protocol.handle('nyx', request => {
      if (request.url !== HOME) return new Response('', { status: 404 });
      return new Response(newTabPage(profile, incognito),
        { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': newTabCSP(profile.settings.engine), 'cache-control': 'no-store' } });
    });
    const { win } = this;
    const shellProtocol = win.webContents.session.protocol;
    shellProtocol.handle('nyx', shellAsset);
    win.setMenu(null);
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Cut/copy/paste for the toolbar's text fields (the address bar asks for its own menu with Paste and go).
    win.webContents.on('context-menu', (_event, params) => {
      if (params.isEditable && !win.isDestroyed()) {
        Menu.buildFromTemplate(editMenuTemplate(win.webContents, params.editFlags)).popup({ window: win });
      }
    });
    this.tabs = new TabManager(win, ses, profile, shields, this.refresh, this.shortcuts, this.openPrivate);
    this.tray = new PlaybackTray(this.tabs);
    this.toasts = new Toasts(win, () => this.pageArea());
    win.on('resize', () => this.toasts.layout());
    this.tabs.internalLink = (wc, target) => this.newTabCommand(wc, target);
    win.on('close', event => this.confirmClose(event, profile));
    if (!shared) {
      const windows = new Set<Browser>();
      const refresh = () => { for (const b of windows) b.refresh(); };
      const focused = () => [...windows].find(b => !b.incognito && b.win?.isFocused?.())
        ?? [...windows].find(b => !b.incognito);
      // Toasts go to the window the user is looking at.
      const front = () => [...windows].find(b => b.win?.isFocused?.()) ?? [...windows].at(-1);
      shared = { windows, downloads: new Downloads(ses, refresh, (event, info) => front()?.downloadToast(event, info)),
        extensions: incognito ? undefined : new ExtensionManager(ses, profile, win, refresh, () => windows, focused) };
      sessions.set(ses, shared);
      void shared.extensions?.restore();
      if (app.isPackaged) shared.extensions?.startUpdates();
    }
    shared.windows.add(this);
    this.downloads = shared.downloads;
    this.extensions = shared.extensions;
    if (this.extensions) {
      const manager = this.extensions;
      this.tabs.extensionEvents = {
        activated: tabId => manager.apis.tabActivated(this, tabId),
        updated: (tabId, changeInfo) => manager.apis.tabUpdated(this, tabId, changeInfo),
        removed: (tabId, closing) => manager.apis.tabRemoved(this, tabId, closing),
      };
    }
    this.shortcuts(win.webContents);
    this.tabs.memory.start(() => {
      const policy = pressurePolicy(systemFreeMB());
      this.tabs.sweepIdleTabs(policy);
      this.refreshMemory(policy.tier);
    });
    win.on('show', () => this.refreshMemory());
    win.on('restore', () => this.refreshMemory());
    win.once('closed', () => {
      this.disposed = true;
      shellProtocol.unhandle('nyx');
      clearTimeout(this.pending);
      this.toasts.dispose();
      this.tabs.dispose();
      this.extensions?.forgetBrowser(this);
      shared.windows.delete(this);
      const remaining = shared.windows.values().next().value;
      if (remaining) shared.extensions?.replaceOwner(win, remaining.win);
      else {
        shared.extensions?.dispose();
        this.downloads.dispose();
        ses.protocol.unhandle('nyx');
        sessions.delete(ses);
      }
      if (incognito) void ses.clearStorageData();
    });
    void win.loadURL(shellURL).catch(error => {
      if (this.disposed || win.isDestroyed()) return;
      console.error('Nyx toolbar failed to load', error);
      dialog.showErrorBox('Nyx could not load its toolbar', 'Reinstall Nyx from the official release and open the new installation.');
      win.destroy();
    });
    const restored = !!restore && this.tabs.restore(restore);
    if (!restored || (initialUrl && webURL(initialUrl))) this.tabs.create(initialUrl && webURL(initialUrl) ? initialUrl : HOME);
  }

  /** True when closing would lose something: more than one tab, or any open page. */
  private get hasPages() {
    const tabs = [...this.tabs.tabs.values()];
    return tabs.length > 1 || tabs.some(tab => tab.url !== HOME);
  }

  private confirmClose(event: Electron.Event, profile: Storage) {
    const t = this.tabs;
    // The playback tray keeps the window alive instead of closing it; nothing to confirm.
    const toTray = !!t.tabs.size && !!t.media.player?.playing &&
      (profile.settings.closeToTrayWhilePlaying || process.platform === 'linux');
    if (isQuitting || toTray) {
      if (isQuitting) this.onClosing?.();
      return;
    }
    if (this.closeConfirmed || !profile.settings.confirmClose || !this.hasPages || !t.tabs.size) {
      this.onClosing?.();
      return;
    }
    event.preventDefault();
    if (this.confirming) return;
    this.confirming = true;
    const count = t.tabs.size;
    void dialog.showMessageBox(this.win, {
      type: 'question',
      title: 'Close Nyx Browser?',
      message: count === 1 ? 'Close this window and its tab?' : `Close this window and its ${count} tabs?`,
      detail: this.incognito
        ? 'Private tabs, cookies and history from this window will be erased.'
        : profile.settings.restoreSession
          ? 'Your tabs will be reopened the next time you start Nyx.'
          : 'Turn on "Continue where you left off" in Settings to reopen tabs next time.',
      buttons: ['Close', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      checkboxLabel: this.incognito ? undefined : "Don't ask again",
    }).then(({ response, checkboxChecked }) => {
      this.confirming = false;
      if (response !== 0 || this.disposed || this.win.isDestroyed()) return;
      if (checkboxChecked && !this.incognito) {
        profile.settings.confirmClose = false;
        profile.save();
      }
      this.closeConfirmed = true;
      this.win.close();
    }).catch(() => { this.confirming = false; });
  }

  private shortcuts = (wc: WebContents) => {
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      const t = this.tabs;
      const key = input.key.toLowerCase();
      const strip = t.current && this.stripShortcut(wc, input, key);
      if (strip) { e.preventDefault(); strip(); this.refreshNow(); return; }
      if (input.alt || input.meta || !t.current) return;
      if (!input.control && !['escape', 'f5', 'f12'].includes(key)) return;
      const cycle = (step: number) => {
        const ids = [...t.tabs.keys()];
        t.select(ids[(ids.indexOf(t.active) + step + ids.length) % ids.length]);
      };
      const zoom = (step: number) => t.wc.setZoomLevel(step
        ? Math.max(-6, Math.min(8, t.wc.getZoomLevel() + step)) : 0);
      const commands: Record<string, (() => void) | undefined> = {
        l: () => t.focusAddress(), k: () => t.focusAddress(), t: () => t.create(),
        w: () => t.close(t.active), f: () => t.setFind(true), r: () => t.current.error ? t.navigate(t.current.url) : t.wc.reload(),
        h: () => { t.panel = 'history'; }, j: () => { t.panel = 'downloads'; },
        d: () => this.toggleBookmark(), p: () => t.wc.print(), ',': () => { t.panel = 'settings'; },
        n: this.openNormal, tab: () => cycle(1), pageup: () => cycle(-1), pagedown: () => cycle(1),
        '0': () => zoom(0), '=': () => zoom(1), '+': () => zoom(1), '-': () => zoom(-1),
        f5: () => t.wc.reloadIgnoringCache(),
      };
      const shifted: typeof commands = {
        n: this.openPrivate, t: () => t.reopen(), tab: () => cycle(-1), i: () => t.toggleDevTools(),
        r: () => t.wc.reloadIgnoringCache(), o: () => { t.panel = 'bookmarks'; },
        b: () => {
          t.profile.settings.bookmarksBar = !t.profile.settings.bookmarksBar;
          t.profile.save();
          t.layout();
        },
        '+': () => zoom(1), '=': () => zoom(1),
      };
      const bindings = input.shift ? shifted : commands;
      const command = input.control && !input.shift && /^[1-9]$/.test(key) ? () => {
        const id = [...t.tabs.keys()].at(key === '9' ? -1 : Number(key) - 1);
        if (id !== undefined) t.select(id);
      } : input.control && Object.hasOwn(bindings, key) ? bindings[key]
        : key === 'escape' ? (t.isHtmlFullscreen ? undefined : () => { if (t.find) t.setFind(false); else t.panel = null; })
        : key === 'f12' ? () => t.toggleDevTools()
        : key === 'f5' ? () => t.wc.reload() : undefined;
      if (command) { e.preventDefault(); command(); this.refreshNow(); }
    });
  };

  /** Chrome's tab, navigation and focus keys that the Ctrl-only table below cannot express. */
  private stripShortcut(wc: WebContents, input: Electron.Input, key: string): (() => void) | undefined {
    const t = this.tabs;
    if (input.meta) return;
    // Alt alone (AltGr arrives as Ctrl+Alt and must keep typing characters).
    if (input.alt && !input.control && !input.shift) {
      if (key === 'arrowleft') return () => { if (t.wc.navigationHistory.canGoBack()) t.wc.navigationHistory.goBack(); };
      if (key === 'arrowright') return () => { if (t.wc.navigationHistory.canGoForward()) t.wc.navigationHistory.goForward(); };
      if (key === 'home') return () => t.navigate(HOME);
      if (key === 'd') return () => t.focusAddress();
      return;
    }
    if (input.alt) return;
    if (!input.control && !input.shift && key === 'f6') {
      // F6 swaps focus between the address bar and the page.
      return wc === this.win.webContents && t.current.url !== HOME ? () => t.wc.focus() : () => t.focusAddress();
    }
    if (!input.control) return;
    if (input.shift && (key === 'pageup' || key === 'pagedown')) return () => t.shift(t.active, key === 'pageup' ? -1 : 1);
    if (input.shift && key === 'w') return () => this.win.close();
    if (!input.shift && key === 'f4') return () => t.close(t.active);
    if (!input.shift && key === 'e') return () => t.focusAddress();
  }

  /** The page region: below the toolbar bars, left of the side panel. */
  private pageArea() {
    const t = this.tabs;
    const { width, height } = this.win.getContentBounds();
    const y = t.isHtmlFullscreen ? 0 : t.chromeHeight + (t.media.player ? 44 : 0) + (t.find ? 40 : 0);
    return { x: 0, y, width: Math.max(1, width - (t.panel && !t.isHtmlFullscreen ? 340 : 0)), height: Math.max(1, height - y) };
  }

  /** Show a short message above the page, optionally with one action button. */
  toast(message: string, action?: { label: string; run: () => void }) {
    if (!this.disposed) this.toasts.show(message, action);
  }

  downloadToast(event: 'started' | 'completed' | 'failed', info: DownloadInfo) {
    if (this.disposed || this.win.isDestroyed()) return;
    const name = info.name.length > 48 ? info.name.slice(0, 45) + '…' : info.name;
    const showPanel = { label: 'Show', run: () => { this.tabs.panel = 'downloads'; this.refreshNow(); } };
    if (event === 'started') this.toast('Downloading ' + name, showPanel);
    else if (event === 'completed') this.toast(name + ' downloaded', {
      label: 'Show in folder', run: () => this.downloads.run('reveal', info.id),
    });
    else if (info.status === 'interrupted') this.toast(name + ' failed', info.retry
      ? { label: 'Retry', run: () => { this.downloads.run('retry', info.id); this.refreshNow(); } } : showPanel);
  }

  /** Star or unstar the current page, with an Edit / Undo toast. */
  toggleBookmark() {
    const t = this.tabs;
    const p = t.profile;
    const url = t.current.url;
    const index = p.bookmarks.findIndex(e => e.url === url);
    const removed = p.bookmarks[index];
    t.toggleBookmark();
    const added = p.bookmarks.some(e => e.url === url);
    if (added && index < 0) {
      this.toast('Bookmark added', { label: 'Edit', run: () => { t.panel = 'bookmarks'; this.refreshNow(); } });
    } else if (!added && removed) {
      this.toast('Bookmark removed', { label: 'Undo', run: () => {
        if (p.bookmarks.some(e => e.url === removed.url)) return;
        p.bookmarks.splice(Math.min(index, p.bookmarks.length), 0, removed);
        p.save();
        t.layout();
        this.refreshNow();
      } });
    }
  }

  /** Links on the script-less new-tab page that change local data (remove or restore a tile). */
  private newTabCommand(wc: WebContents, target: string) {
    const profile = this.tabs.profile;
    if (this.incognito) return false;
    const command = applyNewTabCommand(profile, wc.getURL(), target);
    if (!command) return false;
    const reload = () => setImmediate(() => { if (!wc.isDestroyed() && wc.getURL() === HOME) wc.reload(); });
    reload();
    if (command.type === 'remove') {
      this.toast('Removed ' + command.site + ' from new tab', { label: 'Undo', run: () => {
        profile.unhideSites(command.site);
        reload();
      } });
    }
    return true;
  }

  zoom(step: -1 | 0 | 1) {
    const wc = this.tabs.wc;
    wc.setZoomLevel(step ? Math.max(-6, Math.min(8, wc.getZoomLevel() + step)) : 0);
  }

  private get zoomPercent() {
    const tab = this.tabs.current;
    const wc = tab.sleeping ? undefined : tab.view?.webContents;
    if (!wc || wc.isDestroyed() || typeof wc.getZoomFactor !== 'function') return 100;
    return Math.round(wc.getZoomFactor() * 100);
  }

  refreshMemory(tier = pressurePolicy(systemFreeMB()).tier) {
    const { win, tabs } = this;
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || win.webContents.isDestroyed()) return;
    // Keep periodic metrics independent of expensive history, layout and tray updates.
    let usage: ReturnType<typeof attributeMemory>;
    try {
      usage = attributeMemory(app.getAppMetrics(), tabs.rendererPids());
    } catch {
      usage = { totalMB: null, tabMB: {} };
    }
    const report: MemoryReport = { tier, ...usage };
    win.webContents.send('nyx:memory', report);
  }

  // One trailing snapshot per burst, even during continuous request/download traffic.
  refresh = () => {
    if (this.disposed || this.pending || this.win.isDestroyed()) return;
    this.pending = setTimeout(() => this.refreshNow(), 100);
  };

  refreshNow() {
    clearTimeout(this.pending);
    this.pending = undefined;
    const { win, tabs: t } = this;
    if (win.isDestroyed() || !t.current || win.webContents.isDestroyed()) return;
    t.layout();
    this.toasts.layout();
    if (t.panel !== this.shownPanel) {
      // Keyboard focus follows the side panel so arrow keys and Escape work, then returns to the page.
      if (t.panel && !this.shownPanel) win.webContents.focus();
      else if (!t.panel && win.webContents.isFocused?.() && !t.current.error && t.current.url !== HOME) t.wc.focus();
      this.shownPanel = t.panel;
    }
    this.tray.update();
    const p = t.profile;
    const loginSite = this.incognito || t.current.error ? '' : loginOrigin(t.current.url);
    const listing = !this.incognito && !t.current.error && listingId(t.current.url);
    const state: BrowserState = {
      listing: listing ? { id: listing, installed: p.extensions.some(e => e.id === listing) } : undefined,
      widevine: widevineStatus, updates: this.updater?.state,
      extensions: t.panel === 'extensions' ? this.extensions?.state() : undefined,
      extensionActions: !this.incognito && this.extensions ? this.extensions.actionsForBrowser(this) : undefined,
      suggestions: p.settings.suggestions, rememberHistory: p.settings.rememberHistory, autofill: p.settings.autofill,
      failure: t.current.error ? pageFailure(t.current.error) : undefined,
      loginSite, vault: !this.incognito && t.panel === 'passwords' && vaultAvailable(),
      accounts: loginSite ? p.logins.filter(l => l.origin === loginSite).map(l => l.username) : [],
      active: t.active, tabs: t.list(), private: this.incognito, panel: t.panel,
      find: t.find, matches: t.matches, mode: p.mode(hostname(t.current.url)),
      keepAlive: p.settings.keepAlive, tray: p.settings.closeToTrayWhilePlaying,
      memorySaver: p.settings.memorySaver, sleepingCount: t.sleepingCount(), engine: p.settings.engine,
      player: t.media.player, bookmarks: p.bookmarks,
      bookmarksBar: p.settings.bookmarksBar, bookmarksBarVisible: t.bookmarksBarVisible,
      confirmClose: p.settings.confirmClose, restoreSession: p.settings.restoreSession,
      ...(() => {
        const all = this.downloads.list();
        return { downloadCount: all.length, downloading: all.filter(d => d.status === 'progressing').length };
      })(),
      history: t.panel === 'history' ? groupHistory(p.history) : [],
      downloads: t.panel === 'downloads' ? this.downloads.list(true) : [],
      version: app.getVersion(), zoom: this.zoomPercent,
    };
    win.webContents.send('nyx:state', state);
    try { this.onStateChange?.(); } catch (error) { console.warn('Cannot remember Nyx tabs', error); }
  }
}

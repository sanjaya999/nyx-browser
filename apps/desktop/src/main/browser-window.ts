import { app, BrowserWindow, session, type WebContents } from 'electron';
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
import { PlaybackTray } from './tray';
import { HOME, hostname } from './url';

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
  private disposed = false;
  private pending?: ReturnType<typeof setTimeout>;

  constructor(readonly incognito: boolean, profile: Storage, shields: NyxBlockingContext,
    readonly openPrivate: () => void) {
    const ses = session.fromPartition(incognito ? 'nyx-private-' + randomUUID() : 'persist:nyx');
    shields.attach(ses, profile);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_request, respond) => respond(null));
    ses.protocol.handle('nyx', request => {
      if (request.url !== HOME) return new Response('', { status: 404 });
      return new Response(`<!doctype html><meta charset="utf-8"><title>New tab</title>
        <style>body{background:radial-gradient(ellipse at 50% 30%,#20243a,#101114 65%);color:#eff0fa;
        margin:0;display:grid;place-content:center;min-height:90vh;text-align:center;font:16px system-ui}
        h1{font-size:54px;margin:0;letter-spacing:-3px}span{color:#98a4ff}p{color:#acb0c3}</style>
        <h1><span>☾</span> Nyx</h1><p>${incognito ? 'Private browsing · ' : ''}Press Ctrl + L to search or enter an address</p>`,
        { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } });
    });
    const { win } = this;
    win.setMenu(null);
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.tabs = new TabManager(win, ses, profile, shields, this.refresh, this.shortcuts);
    this.tray = new PlaybackTray(this.tabs);
    this.downloads = new Downloads(ses, this.refresh);
    if (!incognito) {
      this.extensions = new ExtensionManager(ses, profile, win, this.refresh);
      void this.extensions.restore();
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
      clearTimeout(this.pending);
      this.downloads.dispose();
      this.tabs.dispose();
      ses.protocol.unhandle('nyx');
      if (incognito) void ses.clearStorageData();
    });
    void win.loadFile(join(__dirname, '../renderer/index.html'));
    this.tabs.create();
  }

  private shortcuts = (wc: WebContents) => {
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      const t = this.tabs;
      const key = input.key.toLowerCase();
      const commands: Record<string, () => void> = {
        l: () => t.focusAddress(), t: () => input.shift ? t.reopen() : t.create(),
        w: () => t.close(t.active), f: () => t.setFind(true), r: () => t.wc.reload(),
        h: () => { t.panel = 'history'; }, j: () => { t.panel = 'downloads'; },
        n: this.openPrivate, tab: () => {
          const ids = [...t.tabs.keys()];
          t.select(ids[(ids.indexOf(t.active) + (input.shift ? -1 : 1) + ids.length) % ids.length]);
        },
      };
      const command = input.control && Object.hasOwn(commands, key) ? commands[key]
        : key === 'escape' ? () => { if (t.find) t.setFind(false); else t.panel = null; }
        : key === 'f12' || (input.control && input.shift && key === 'i') ? () => t.wc.toggleDevTools()
        : key === 'f5' ? () => t.wc.reload() : undefined;
      if (command) { e.preventDefault(); command(); this.refreshNow(); }
    });
  };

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
    this.tray.update();
    const p = t.profile;
    const loginSite = this.incognito || t.current.error ? '' : loginOrigin(t.current.url);
    const state: BrowserState = {
      extensions: t.panel === 'extensions' ? this.extensions?.state() : undefined,
      suggestions: p.settings.suggestions, rememberHistory: p.settings.rememberHistory, autofill: p.settings.autofill,
      failure: t.current.error ? pageFailure(t.current.error) : undefined,
      loginSite, vault: !this.incognito && t.panel === 'passwords' && vaultAvailable(),
      accounts: loginSite ? p.logins.filter(l => l.origin === loginSite).map(l => l.username) : [],
      active: t.active, tabs: t.list(), private: this.incognito, panel: t.panel,
      find: t.find, matches: t.matches, mode: p.mode(hostname(t.current.url)),
      keepAlive: p.settings.keepAlive, tray: p.settings.closeToTrayWhilePlaying,
      memorySaver: p.settings.memorySaver, sleepingCount: t.sleepingCount(), engine: p.settings.engine,
      player: t.media.player, bookmarks: p.bookmarks,
      history: t.panel === 'history' ? p.history : [],
      downloads: t.panel === 'downloads' ? this.downloads.list() : [],
    };
    win.webContents.send('nyx:state', state);
  }
}

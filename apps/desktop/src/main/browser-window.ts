import { BrowserWindow, session, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Downloads } from './downloads';
import { Storage } from './storage';
import type { NyxBlockingContext } from './shields';
import { TabManager } from './tab-manager';
import { PlaybackTray } from './tray';
import { HOME, hostname } from './url';

export class Browser {
  readonly win = new BrowserWindow({
    title: 'Nyx Browser', width: 1260, height: 840, minWidth: 850, minHeight: 480,
    backgroundColor: '#101114', icon: join(__dirname, '../../resources/icon.png'),
    webPreferences: { preload: join(__dirname, '../preload/chrome.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, partition: 'nyx-shell-' + randomUUID() },
  });
  readonly tabs: TabManager;
  readonly downloads: Downloads;
  readonly tray: PlaybackTray;
  private queued = false;

  constructor(readonly incognito: boolean, profile: Storage, shields: NyxBlockingContext,
    readonly openPrivate: () => void) {
    const ses = session.fromPartition(incognito ? 'nyx-private-' + randomUUID() : 'persist:nyx');
    shields.attach(ses, profile);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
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
    this.shortcuts(win.webContents);
    win.once('closed', () => {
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
        : key === 'f5' ? () => t.wc.reload() : undefined;
      if (command) { e.preventDefault(); command(); this.refresh(); }
    });
  };

  refresh = () => {
    if (this.queued) return;
    this.queued = true;
    setImmediate(() => {
      this.queued = false;
      const { win, tabs: t } = this;
      if (win.isDestroyed() || !t.current || win.webContents.isDestroyed()) return;
      t.layout();
      this.tray.update();
      const p = t.profile;
      const state: BrowserState = {
        active: t.active, tabs: t.list(), private: this.incognito, panel: t.panel,
        find: t.find, matches: t.matches, mode: p.mode(hostname(t.current.url)),
        keepAlive: p.settings.keepAlive, tray: p.settings.closeToTrayWhilePlaying,
        memorySaver: p.settings.memorySaver, sleepingCount: t.sleepingCount(), engine: p.settings.engine,
        player: t.media.player, bookmarks: p.bookmarks,
        history: t.panel === 'history' ? p.history : [],
        downloads: t.panel === 'downloads' ? this.downloads.list() : [],
      };
      win.webContents.send('nyx:state', state);
    });
  };
}

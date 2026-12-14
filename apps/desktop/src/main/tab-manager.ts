import { WebContentsView, powerSaveBlocker, type BrowserWindow, type Session, type WebContents } from 'electron';
import { MediaHub } from './audio-manager';
import type { Storage } from './storage';
import type { NyxBlockingContext } from './shields';
import { parseAddress, HOME } from './url';

interface Tab { view: WebContentsView; url: string; icon: string; error: string }

export class TabManager {
  readonly tabs = new Map<number, Tab>();
  readonly media = new MediaHub(powerSaveBlocker, () => this.changed());
  active = 0;
  panel: Panel | null = null;
  find = false;
  matches = '';
  private closed: string[] = [];

  constructor(readonly win: BrowserWindow, private ses: Session, readonly profile: Storage,
    private shields: NyxBlockingContext, private changed: () => void,
    private shortcuts: (wc: WebContents) => void) {
    win.on('resize', () => this.layout());
  }

  get current() { return this.tabs.get(this.active)!; }
  get wc() { return this.current.view.webContents; }

  layout() {
    const { width, height } = this.win.getContentBounds();
    const y = 80 + (this.media.player ? 44 : 0) + (this.find ? 40 : 0);
    for (const [id, { view, error }] of this.tabs) {
      view.setVisible(id === this.active && !error);
      view.setBounds({ x: 0, y, width: Math.max(1, width - (this.panel ? 340 : 0)), height: Math.max(1, height - y) });
    }
  }

  list(): TabInfo[] {
    return Array.from(this.tabs, ([id, tab]) => {
      const wc = tab.view.webContents;
      return { id, url: tab.url, title: wc.getTitle() || (tab.url === HOME ? 'New tab' : tab.url),
        icon: tab.icon, error: tab.error, muted: wc.isAudioMuted(), audible: this.media.audible.has(id),
        loading: wc.isLoading(), back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward(),
        blocked: this.shields.count(id) };
    });
  }

  create(url = HOME) {
    const view = new WebContentsView({ webPreferences: {
      session: this.ses, contextIsolation: true, sandbox: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: true, webSecurity: true, allowRunningInsecureContent: false,
      webviewTag: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    } });
    view.setBackgroundColor('#101114');
    const wc = view.webContents;
    const id = wc.id;
    const tab = { view, url, icon: '', error: '' };
    this.tabs.set(id, tab);
    this.win.contentView.addChildView(view);
    wc.setBackgroundThrottling(false);
    this.shortcuts(wc);
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) this.create(url);
      return { action: 'deny' };
    });
    wc.on('will-navigate', e => {
      if (e.url !== HOME && !/^https?:\/\//i.test(e.url)) e.preventDefault();
    });
    wc.on('audio-state-changed', e => this.media.setAudible(id, e.audible));
    wc.on('page-favicon-updated', (_, icons) => {
      tab.icon = icons.find(icon => /^https?:\/\//.test(icon)) ?? '';
      this.changed();
    });
    wc.on('page-title-updated', () => this.changed());
    wc.on('did-start-loading', this.changed);
    wc.on('did-stop-loading', () => {
      if (!tab.error && wc.getURL()) tab.url = wc.getURL();
      this.changed();
    });
    wc.on('did-start-navigation', e => {
      if (!e.isMainFrame || e.isSameDocument) return;
      tab.url = e.url;
      tab.icon = tab.error = '';
      this.media.remove(id);
    });
    wc.on('did-navigate', (_, url) => {
      this.shields.committed(id);
      tab.url = url;
      this.changed();
    });
    wc.on('did-navigate-in-page', (_, url, main) => {
      if (main) { tab.url = url; this.changed(); }
    });
    wc.on('did-finish-load', () => {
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
      const retry = this.shields.fallback(this.ses, id, failed, message);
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
    wc.once('destroyed', () => { if (this.tabs.has(id)) this.close(id); });
    this.select(id);
    this.navigate(url);
    if (url === HOME) this.focusAddress();
  }

  focusAddress() {
    this.win.webContents.focus();
    this.win.webContents.send('nyx:focus');
  }

  select(id: number) {
    if (!this.tabs.has(id)) return;
    if (this.find) this.setFind(false);
    this.active = id;
    this.layout();
    this.wc.focus();
    this.changed();
  }

  navigate(input: string) {
    const parsed = parseAddress(input, this.profile.settings.engine);
    const url = this.shields.begin(this.ses, this.active, parsed.url, parsed.implicit);
    this.current.url = url;
    void this.wc.loadURL(url).catch(() => {});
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
    const wc = this.tabs.get(id)?.view.webContents;
    if (wc) wc.setAudioMuted(!wc.isAudioMuted());
    this.changed();
  }

  control(command: MediaCommand) {
    const tab = this.tabs.get(this.media.player?.id ?? -1);
    if (tab) this.media.control(tab.view.webContents, command);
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
    this.shields.forget(id);
    this.media.remove(id);
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    if (!this.tabs.size) this.win.close();
    else if (id === this.active) this.select([...this.tabs.keys()][Math.min(index, this.tabs.size - 1)]);
    this.changed();
  }

  dispose() {
    for (const [id, { view }] of this.tabs) {
      this.tabs.delete(id);
      this.shields.forget(id);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    this.media.stop();
  }
}

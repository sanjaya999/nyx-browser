import { ipcMain } from 'electron';
import type { Browser } from './browser-window';
import { isMode } from './storage';
import { hostname } from './url';

export function installIPC(windows: Set<Browser>) {
  ipcMain.on('nyx:media-state', (event, state) => {
    const wcId = event.sender.id;
    const browser = [...windows].find(b => b.tabs.hasWebContents(wcId));
    const tabId = browser?.tabs.tabIdForWebContents(wcId);
    if (!browser || tabId === undefined || typeof state?.playing !== 'boolean') return;
    const text = (v: unknown) => typeof v === 'string' ? v.slice(0, 256) : '';
    browser.tabs.reportMedia(tabId, { playing: state.playing, title: text(state.title), artist: text(state.artist) });
  });

  ipcMain.on('nyx:command', (event, action: keyof Actions, arg, forward, next) => {
    const browser = [...windows].find(b => b.win.webContents === event.sender);
    if (!browser || event.senderFrame !== event.sender.mainFrame) return;
    const t = browser.tabs;
    if (!t.current) return;
    const p = t.profile;
    const url = t.current.url;
    const validId = Number.isSafeInteger(arg) && arg > 0;
    switch (action) {
      case 'ready': t.focusAddress(); browser.refreshMemory(); break;
      case 'new': t.create(); break;
      case 'private': browser.openPrivate(); break;
      case 'switch': if (validId) t.select(arg); break;
      case 'close': if (validId) t.close(arg); break;
      case 'mute': if (validId) t.mute(arg); break;
      case 'reopen': t.reopen(); break;
      case 'navigate':
        if (typeof arg === 'string' && arg.length <= 32768) { t.navigate(arg); t.wc.focus(); }
        break;
      case 'back': if (t.wc.navigationHistory.canGoBack()) t.wc.navigationHistory.goBack(); break;
      case 'forward': if (t.wc.navigationHistory.canGoForward()) t.wc.navigationHistory.goForward(); break;
      case 'reload':
        if (t.wc.isLoading()) t.wc.stop();
        else if (t.current.error) t.navigate(url);
        else t.wc.reload();
        break;
      case 'bookmark':
        if (!/^https?:\/\//.test(url)) return;
        if (p.bookmarks.some(e => e.url === url)) p.bookmarks = p.bookmarks.filter(e => e.url !== url);
        else p.bookmarks.unshift({ url, title: t.wc.getTitle() || url });
        p.save();
        break;
      case 'remove': p.bookmarks = p.bookmarks.filter(e => e.url !== arg); p.save(); break;
      case 'clear': p.history = []; p.save(); break;
      case 'panel':
        if (arg === null || ['shields', 'bookmarks', 'history', 'downloads'].includes(arg)) t.panel = arg;
        break;
      case 'mode':
        if (!isMode(arg) || !/^https?:/.test(url)) return;
        p.modes[hostname(url)] = arg;
        p.save();
        t.navigate(url);
        break;
      case 'keepAlive':
        if (typeof arg !== 'boolean') return;
        p.settings.keepAlive = arg;
        p.save();
        t.wc.reload();
        break;
      case 'tray':
        if (typeof arg !== 'boolean') return;
        p.settings.closeToTrayWhilePlaying = arg;
        p.save();
        break;
      case 'memorySaver':
        if (typeof arg !== 'boolean') return;
        p.settings.memorySaver = arg;
        p.save();
        if (arg) t.sweepIdleTabs();
        break;
      case 'sleepIdle':
        event.reply('nyx:purged', t.sleepIdleTabsNow());
        browser.refreshMemory();
        break;
      case 'engine':
        if (arg !== 'Google' && arg !== 'DuckDuckGo') return;
        p.settings.engine = arg;
        p.save();
        break;
      case 'find': if (typeof arg === 'boolean') t.setFind(arg); break;
      case 'search':
        if (!t.find || typeof arg !== 'string' || arg.length > 4096) return;
        if (arg) t.wc.findInPage(arg, { forward: forward === true, findNext: next !== true });
        else { t.wc.stopFindInPage('clearSelection'); t.matches = ''; }
        break;
      case 'media': if (['toggle', 'next', 'previous'].includes(arg)) t.control(arg); break;
      case 'cancel': if (validId) browser.downloads.cancel(arg); break;
      case 'reveal': if (validId) browser.downloads.reveal(arg); break;
      default: return;
    }
    browser.refreshNow();
  });
}

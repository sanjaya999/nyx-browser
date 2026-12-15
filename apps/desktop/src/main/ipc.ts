import { formatWidevineProbe } from './widevine';
import { listingId } from './web-store';
import { loginOrigin, readLogin, saveLogin, vaultAvailable } from './logins';
import { app, clipboard, dialog, ipcMain, Menu, shell } from 'electron';
import { thumbnailKey } from './thumbnails';
import { webURL } from './security';
import type { Browser } from './browser-window';
import { isMode } from './storage';
import { HOME, hostname, parseAddress } from './url';
import { editMenuTemplate, pasteAndGoLabel, tabMenuTemplate } from './tab-menu';
import { inlineCompletion } from './omnibox';

/** A popup position from the toolbar, or none for one at the cursor. */
function menuPoint(raw: unknown): { x?: number; y?: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const { x, y } = raw as Record<string, unknown>;
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) &&
    Math.abs(x) <= 100_000 && Math.abs(y) <= 100_000 ? { x: Math.round(x), y: Math.round(y) } : {};
}
import { editBookmark, moveBookmark } from './bookmarks';
import { clearDataOptions, clearHistoryRange } from './history';

const DOWNLOAD_COMMANDS: readonly DownloadCommand[] = ['open', 'reveal', 'cancel', 'pause', 'resume', 'retry', 'remove'];


export function installIPC(windows: Set<Browser>) {
  ipcMain.on('nyx:renderer-security', (event, sandboxed, isolated) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const browser = [...windows].find(b => b.win.webContents === event.sender || b.tabs.hasWebContents(event.sender.id));
    if (!browser) return;
    if (sandboxed !== true || isolated !== true) {
      app.exit(1);
      return;
    }
    if (event.sender === browser.win.webContents || event.senderFrame.url === 'nyx://newtab/') {
      console.info('NYX_PROTECTED_RENDERER=' + (event.sender === browser.win.webContents ? 'shell' : 'tab'));
    }
  });
  const prompting = new WeakSet<Browser>();
  ipcMain.on('nyx:save-login', async (event, origin, username, password) => {
    const b = [...windows].find(w => w.tabs.current?.wcId === event.sender.id);
    if (!b || b.incognito || prompting.has(b) || !b.tabs.profile.settings.autofill ||
        !origin || event.senderFrame !== event.sender.mainFrame || loginOrigin(event.sender.getURL()) !== origin ||
        typeof username !== 'string' || username.length > 256 || typeof password !== 'string' ||
        !password || password.length > 4096 || !vaultAvailable()) return;
    const profile = b.tabs.profile;
    prompting.add(b);
    try {
      const existing = readLogin(profile, origin, username);
      if (existing?.password === password) return;
      const action = existing ? 'Update' : 'Save';
      const { response } = await dialog.showMessageBox(b.win, {
        message: action + ' password for ' + origin + '?',
        detail: username.replace(/[\r\n]/g, ' ') || 'No username',
        buttons: [action, 'Not now'], cancelId: 1, defaultId: 1,
      });
      if (response === 0 && profile.settings.autofill) {
        saveLogin(profile, origin, username, password);
        b.refresh();
      }
    } catch {
      if (!b.win.isDestroyed()) dialog.showErrorBox('Nyx passwords', 'Could not access your system key store.');
    } finally { prompting.delete(b); }
  });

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
      case 'update':
        if (!browser.incognito && t.panel === 'updates' && ['check', 'download', 'install'].includes(arg))
          void browser.updater?.run(arg, browser.win);
        return;
      case 'autoUpdate':
        if (!browser.incognito && t.panel === 'updates' && typeof arg === 'boolean') browser.updater?.automatic(arg);
        return;
      case 'addListing':
        if (!browser.incognito && !t.current.error && typeof arg === 'string' && listingId(t.wc.getURL()) === arg) {
          t.panel = 'extensions';
          browser.refreshNow();
          if (!p.extensions.some(entry => entry.id === arg)) void browser.extensions?.run('store', arg, browser.win);
        }
        return;
      case 'extensionUpdates':
        if (!browser.incognito && t.panel === 'extensions' && typeof arg === 'boolean') {
          p.settings.extensionUpdates = arg;
          p.save();
        }
        break;
      case 'extension':
        if (!browser.incognito && t.panel === 'extensions' && typeof forward === 'string') {
          if (arg === 'store') return; // requires a verified active listing through addListing
          void browser.extensions?.run(arg, forward, browser.win);
        }
        return;
      case 'extensionClick':
        if (!browser.incognito && typeof arg === 'string' && /^[a-p]{32}$/.test(arg)) {
          let anchor: { x: number; y: number; width?: number; height?: number } | undefined;
          if (forward && typeof forward === 'object' && !Array.isArray(forward)) {
            const raw = forward as Record<string, unknown>;
            if (typeof raw.x === 'number' && Number.isFinite(raw.x) && typeof raw.y === 'number' && Number.isFinite(raw.y) &&
                Math.abs(raw.x) <= 100_000 && Math.abs(raw.y) <= 100_000) {
              const width = typeof raw.width === 'number' && Number.isFinite(raw.width) ? Math.max(0, raw.width) : undefined;
              const height = typeof raw.height === 'number' && Number.isFinite(raw.height) ? Math.max(0, raw.height) : undefined;
              anchor = { x: raw.x, y: raw.y, ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
            }
          }
          void browser.extensions?.clickAction(arg, browser.win, anchor);
        }
        return;
      case 'devtools': t.panel = null; t.toggleDevTools(); break;
      case 'suggest': {
        const items = !browser.incognito && typeof arg === 'string' && arg.length <= 4096 ? p.suggest(arg) : [];
        t.suggestionCount = items.length;
        t.layout();
        // Inline completion follows the same privacy switches as the suggestion list.
        const inline = items.length && typeof arg === 'string' ? inlineCompletion(arg, p.history) : '';
        event.reply('nyx:suggestions', items, inline);
        return;
      }
      case 'suggestions': case 'rememberHistory': case 'autofill':
        if (typeof arg !== 'boolean' || browser.incognito) return;
        p.settings[action] = arg;
        p.save();
        if (action === 'autofill') t.wc.reload();
        break;
      case 'fill': case 'forget': {
        if (browser.incognito || !arg || arg !== loginOrigin(url) || arg !== loginOrigin(t.wc.getURL()) ||
            typeof forward !== 'string' || t.current.error) return;
        if (action === 'forget') {
          p.logins = p.logins.filter(l => l.origin !== arg || l.username !== forward);
          p.save();
        } else if (p.settings.autofill) {
          try {
            const login = readLogin(p, arg, forward);
            if (login) { t.wc.mainFrame.send('nyx:fill', login); t.panel = null; }
          } catch { dialog.showErrorBox('Nyx passwords', 'Could not unlock this login.'); }
        }
        break;
      }
      case 'mediaProbe': console.info('NYX_WIDEVINE=' + formatWidevineProbe(arg).log); return;
      case 'toolbarReady': console.info('NYX_TOOLBAR_READY=ok'); return;
      case 'ready':
        // A restored page keeps focus; a fresh window starts typing in the address bar.
        if (t.current.url === HOME) t.focusAddress(); else t.wc.focus();
        browser.refreshMemory();
        break;
      case 'new': t.create(); break;
      case 'private': browser.openPrivate(); break;
      case 'newWindow': if (browser.openNormal) browser.openNormal(); else return; break;
      case 'print': t.wc.print(); break;
      case 'switch': if (validId) t.select(arg); break;
      case 'close': if (validId) t.close(arg); break;
      case 'mute': if (validId) t.mute(arg); break;
      case 'reopen': t.reopen(); break;
      case 'moveTab':
        if (!validId || !Number.isSafeInteger(forward) || forward < 0 || forward > 10_000) return;
        t.move(arg, forward);
        break;
      case 'tabMenu': {
        if (!validId || !t.tabs.has(arg)) return;
        const done = () => { if (!browser.win.isDestroyed()) browser.refreshNow(); };
        Menu.buildFromTemplate(tabMenuTemplate(t, arg, done)).popup({ window: browser.win, ...menuPoint(forward) });
        return;
      }
      case 'addressMenu': {
        const wc = browser.win.webContents;
        const point = menuPoint(arg);
        void clipboard.readText().catch(() => '').then(raw => {
          if (browser.win.isDestroyed()) return;
          const text = typeof raw === 'string' ? raw.trim() : '';
          const label = pasteAndGoLabel(text);
          const go = () => {
            if (browser.win.isDestroyed() || !t.current) return;
            t.navigate(text);
            if (!browser.incognito) p.recordVisit({ url: t.current.url, title: text });
            t.wc.focus();
            browser.refreshNow();
          };
          Menu.buildFromTemplate(editMenuTemplate(wc, { canPaste: !!text }, label ? { label, go } : undefined))
            .popup({ window: browser.win, ...point });
        });
        return;
      }
      case 'openAddress': {
        // Alt+Enter: the typed address or search in a new foreground tab. Only web URLs come out of parseAddress.
        if (typeof arg !== 'string' || arg.length > 32768 || !arg.trim()) return;
        const target = parseAddress(arg, p.settings.engine).url;
        if (target === HOME) t.create();
        else if (webURL(target)) t.create(target);
        break;
      }
      case 'navigate':
        if (typeof arg === 'string' && arg.length <= 32768) {
          t.navigate(arg);
          if (!browser.incognito && arg.trim()) p.recordVisit({ url: t.current.url, title: arg.trim() });
          t.wc.focus();
        }
        break;
      case 'back': if (t.wc.navigationHistory.canGoBack()) t.wc.navigationHistory.goBack(); break;
      case 'forward': if (t.wc.navigationHistory.canGoForward()) t.wc.navigationHistory.goForward(); break;
      case 'reload':
        if (t.wc.isLoading()) t.wc.stop();
        else if (t.current.error) t.navigate(url);
        else t.wc.reload();
        break;
      case 'openTab':
        if (typeof arg === 'string' && arg.length <= 32768 && webURL(arg)) t.create(arg);
        break;
      case 'bookmarkMenu': {
        const bookmark = typeof arg === 'string' ? p.bookmarks.find(e => e.url === arg) : undefined;
        if (!bookmark) return;
        const point = forward && typeof forward === 'object' && Number.isFinite(forward.x) && Number.isFinite(forward.y)
          ? { x: Math.round(forward.x), y: Math.round(forward.y) } : {};
        const done = () => { if (!browser.win.isDestroyed()) browser.refreshNow(); };
        Menu.buildFromTemplate([
          { label: 'Open', click: () => { t.navigate(bookmark.url); t.wc.focus(); done(); } },
          { label: 'Open in new tab', click: () => { t.create(bookmark.url); done(); } },
          ...(browser.incognito ? [] : [{ label: 'Open in private window', click: () => browser.openPrivate(bookmark.url) }]),
          { type: 'separator' },
          { label: 'Copy link', click: () => clipboard.writeText(bookmark.url) },
          { label: 'Delete', click: () => {
            p.bookmarks = p.bookmarks.filter(e => e.url !== bookmark.url);
            p.save();
            t.layout();
            done();
          } },
          { type: 'separator' },
          { label: p.settings.bookmarksBar ? 'Hide bookmarks bar' : 'Show bookmarks bar', click: () => {
            p.settings.bookmarksBar = !p.settings.bookmarksBar;
            p.save();
            t.layout();
            done();
          } },
        ]).popup({ window: browser.win, ...point });
        return;
      }
      case 'bookmarksBar': case 'confirmClose': case 'restoreSession':
        if (typeof arg !== 'boolean' || browser.incognito) return;
        p.settings[action] = arg;
        p.save();
        if (action === 'bookmarksBar') t.layout();
        break;
      case 'bookmark': browser.toggleBookmark(); break;
      case 'remove': p.bookmarks = p.bookmarks.filter(e => e.url !== arg); p.save(); t.layout(); break;
      case 'clear': p.history = []; p.thumbnails.clear(); p.save(); break;
      case 'panel':
        if (arg === null || ['menu', 'updates', 'extensions', 'passwords', 'settings', 'shields', 'bookmarks', 'history', 'downloads'].includes(arg)) t.panel = arg;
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
      case 'download':
        if (!DOWNLOAD_COMMANDS.includes(arg) || !Number.isSafeInteger(forward) || forward <= 0) return;
        if (!browser.downloads.run(arg, forward) && (arg === 'open' || arg === 'reveal'))
          browser.toast('That file was moved or deleted');
        break;
      case 'clearDownloads': browser.downloads.clearFinished(); break;
      case 'downloadsFolder': void shell.openPath(app.getPath('downloads')).catch(() => {}); return;
      case 'forgetVisit':
        if (browser.incognito || typeof arg !== 'string' || arg.length > 32768) return;
        if (p.forgetVisit(arg) && !p.history.some(e => thumbnailKey(e.url) === thumbnailKey(arg)))
          p.thumbnails.forget([thumbnailKey(arg)]);
        break;
      case 'clearData': {
        const options = clearDataOptions(arg);
        if (!options || browser.incognito || t.panel !== 'history') return;
        const done: string[] = [];
        if (options.history) {
          const { kept, removed, forgottenSites } = clearHistoryRange(p.history, options.range);
          p.history = kept;
          if (options.range === 'all') p.thumbnails.clear();
          else p.thumbnails.forget(forgottenSites);
          p.save();
          done.push(removed === 1 ? '1 visit' : removed + ' visits');
        }
        const ses = browser.session;
        const work: Promise<unknown>[] = [];
        if (options.cache) { work.push(ses.clearCache()); done.push('cached files'); }
        // Cookies only; extension and site storage stay, so extensions keep their settings.
        if (options.cookies) { work.push(ses.clearStorageData({ storages: ['cookies'] })); done.push('cookies'); }
        void Promise.allSettled(work).then(() => {
          if (!browser.win.isDestroyed()) browser.toast(done.length ? 'Cleared ' + done.join(', ') : 'Nothing to clear');
        });
        break;
      }
      case 'editBookmark': {
        const next = typeof arg === 'string' ? editBookmark(p.bookmarks, arg, forward) : undefined;
        if (!next) return;
        p.bookmarks = next;
        p.save();
        break;
      }
      case 'moveBookmark': {
        const next = typeof arg === 'string' && (forward === 'earlier' || forward === 'later')
          ? moveBookmark(p.bookmarks, arg, forward) : undefined;
        if (!next) return;
        p.bookmarks = next;
        p.save();
        break;
      }
      case 'zoom': if (arg === -1 || arg === 0 || arg === 1) browser.zoom(arg); break;
      case 'reveal': if (validId) browser.downloads.reveal(arg); break;
      default: return;
    }
    browser.refreshNow();
  });
}

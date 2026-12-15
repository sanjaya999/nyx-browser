import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ipcMain, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { Browser } from '../src/main/browser-window';
import { installIPC } from '../src/main/ipc';
import { inlineCompletion } from '../src/main/omnibox';
import { SessionStore } from '../src/main/session-store';
import { Storage } from '../src/main/storage';
import { editMenuTemplate, pasteAndGoLabel, tabMenuTemplate } from '../src/main/tab-menu';
import type { NyxBlockingContext } from '../src/main/shields';

const mocks = vi.hoisted(() => ({
  popup: vi.fn(),
  clipboardText: '',
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  let nextId = 100;
  class Contents extends EventEmitter {
    id = ++nextId;
    mainFrame = {};
    session = { protocol: { handle: vi.fn(), unhandle: vi.fn() } };
    url = '';
    muted = false;
    navigationHistory = { canGoBack: vi.fn(() => true), canGoForward: vi.fn(() => true), goBack: vi.fn(), goForward: vi.fn() };
    getURL() { return this.url; }
    getTitle() { return this.url; }
    getOSProcessId() { return this.id + 1000; }
    async loadURL(url: string) { this.url = url; }
    isCurrentlyAudible = vi.fn(() => false);
    isLoading = vi.fn(() => false);
    isAudioMuted = vi.fn(() => this.muted);
    setAudioMuted = vi.fn((muted: boolean) => { this.muted = muted; });
    isDestroyed = () => false;
    setWindowOpenHandler = vi.fn((handler: unknown) => { this.openHandler = handler; });
    openHandler: unknown;
    setBackgroundThrottling = vi.fn();
    send = vi.fn();
    focus = vi.fn();
    reload = vi.fn();
    reloadIgnoringCache = vi.fn();
    undo = vi.fn(); redo = vi.fn(); cut = vi.fn(); copy = vi.fn(); paste = vi.fn(); delete = vi.fn(); selectAll = vi.fn();
    close = vi.fn();
  }
  class BrowserWindow extends EventEmitter {
    webContents = new Contents();
    contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    isDestroyed = () => false;
    isVisible = () => true;
    isMinimized = () => false;
    isFocused = () => true;
    focus = vi.fn();
    close = vi.fn();
    setMenu = vi.fn();
    getContentBounds = () => ({ width: 1260, height: 840 });
    loadURL = vi.fn().mockResolvedValue(undefined);
  }
  class WebContentsView {
    webContents = new Contents();
    setBackgroundColor = vi.fn();
    setVisible = vi.fn();
    setBounds = vi.fn();
  }
  const ses = Object.assign(new EventEmitter(), {
    isPersistent: () => true,
    protocol: { handle: vi.fn(), unhandle: vi.fn() },
    setDevicePermissionHandler: vi.fn(), setDisplayMediaRequestHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
    clearCodeCaches: vi.fn().mockResolvedValue(undefined),
  });
  return {
    BrowserWindow, WebContentsView, ipcMain: new EventEmitter(),
    app: { getAppMetrics: vi.fn(() => []), getVersion: () => '0.0.0-test', commandLine: { appendSwitch: vi.fn() } },
    session: { fromPartition: () => ses },
    powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() },
    clipboard: { readText: vi.fn(async () => mocks.clipboardText), writeText: vi.fn() },
    dialog: { showMessageBox: vi.fn(), showErrorBox: vi.fn() },
    Menu: { buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => ({ template, popup: mocks.popup })) },
  };
});
vi.mock('../src/main/tray', () => ({ PlaybackTray: class { update() {} } }));

const shields = {
  attach: vi.fn(), track: vi.fn(), count: () => 0, forget: vi.fn(),
  begin: (_ses: unknown, _id: number, url: string) => url,
};

function item(template: MenuItemConstructorOptions[], label: string) {
  const found = template.find(entry => entry.label === label);
  if (!found) throw new Error('No menu item ' + label + ' in ' + template.map(entry => entry.label).join(', '));
  return found;
}

describe('tab strip', () => {
  let browser: Browser;
  const urls = () => browser.tabs.list().map(tab => tab.url.replace('https://', ''));

  beforeEach(() => {
    browser = new Browser(false, new Storage(), shields as unknown as NyxBlockingContext, vi.fn());
    installIPC(new Set([browser]));
    for (const site of ['a.com', 'b.com', 'c.com', 'd.com']) browser.tabs.create('https://' + site + '/');
    browser.tabs.close(1);
  });
  afterEach(() => {
    browser.win.emit('closed');
    ipcMain.removeAllListeners();
    vi.clearAllMocks();
  });

  function command(action: string, ...args: unknown[]) {
    ipcMain.emit('nyx:command', {
      sender: browser.win.webContents, senderFrame: browser.win.webContents.mainFrame, reply: vi.fn(),
    }, action, ...args);
  }

  it('moves tabs and keeps pinned tabs left of the rest', () => {
    const t = browser.tabs;
    expect(urls()).toEqual(['a.com/', 'b.com/', 'c.com/', 'd.com/']);
    expect(t.move(2, 3)).toBe(true);
    expect(urls()).toEqual(['b.com/', 'c.com/', 'd.com/', 'a.com/']);
    expect(t.move(2, 3)).toBe(false);
    expect(t.move(2, 1.5)).toBe(false);

    t.setPinned(5, true); // d.com
    expect(urls()).toEqual(['d.com/', 'b.com/', 'c.com/', 'a.com/']);
    expect(t.list()[0].pinned).toBe(true);
    // An unpinned tab cannot be dropped among pinned tabs, nor a pinned one among the rest.
    t.move(2, 0);
    expect(urls()).toEqual(['d.com/', 'a.com/', 'b.com/', 'c.com/']);
    t.move(5, 3);
    expect(urls()[0]).toBe('d.com/');
    t.setPinned(4, true); // c.com goes to the end of the pinned group
    expect(urls()).toEqual(['d.com/', 'c.com/', 'a.com/', 'b.com/']);
    t.setPinned(5, false); // d.com becomes the first unpinned tab
    expect(urls()).toEqual(['c.com/', 'd.com/', 'a.com/', 'b.com/']);
    t.shift(5, 1);
    expect(urls()).toEqual(['c.com/', 'a.com/', 'd.com/', 'b.com/']);
    t.shift(5, -1);
    t.shift(5, -1); // cannot pass the pinned c.com
    expect(urls()).toEqual(['c.com/', 'd.com/', 'a.com/', 'b.com/']);
  });

  it('places new tabs from links beside their opener, in the background for middle-click', () => {
    const t = browser.tabs;
    t.select(2);
    const page = t.wc as unknown as { openHandler: (details: { url: string; disposition: string }) => unknown };
    page.openHandler({ url: 'https://x.com/', disposition: 'background-tab' });
    page.openHandler({ url: 'https://y.com/', disposition: 'background-tab' });
    expect(urls()).toEqual(['a.com/', 'x.com/', 'y.com/', 'b.com/', 'c.com/', 'd.com/']);
    expect(t.active).toBe(2);
    page.openHandler({ url: 'https://z.com/', disposition: 'foreground-tab' });
    expect(urls()[3]).toBe('z.com/');
    expect(t.current.url).toBe('https://z.com/');
  });

  it('closes other tabs and tabs to the right, sparing pinned tabs, and reopens them in place', () => {
    const t = browser.tabs;
    t.setPinned(5, true); // d.com
    t.select(5);
    t.closeToRight(3); // b.com: closes c.com only
    expect(urls()).toEqual(['d.com/', 'a.com/', 'b.com/']);
    t.closeOthers(2); // a.com: closes b.com, keeps pinned d.com
    expect(urls()).toEqual(['d.com/', 'a.com/']);
    t.select(5);
    t.closeOthers(5);
    expect(urls()).toEqual(['d.com/']);
    expect(t.active).toBe(5);
    t.reopen(); // a.com back at index 1
    expect(urls()).toEqual(['d.com/', 'a.com/']);
    t.close(5);
    t.reopen(); // pinned d.com back, still pinned and leftmost
    expect(urls()).toEqual(['d.com/', 'a.com/']);
    expect(t.list()[0].pinned).toBe(true);
  });

  it('duplicates beside the tab, opens a new tab to its right and mutes the whole site', () => {
    const t = browser.tabs;
    t.create('https://a.com/other');
    t.duplicate(2);
    expect(urls()).toEqual(['a.com/', 'a.com/', 'b.com/', 'c.com/', 'd.com/', 'a.com/other']);
    t.newTabRight(3);
    expect(t.list()[3].url).toBe('nyx://newtab/');
    t.toggleSiteMuted(2);
    expect(t.list().filter(tab => tab.muted).map(tab => tab.url))
      .toEqual(['https://a.com/', 'https://a.com/', 'https://a.com/other']);
    expect(t.isMuted(3)).toBe(false);
    t.toggleSiteMuted(2);
    expect(t.list().some(tab => tab.muted)).toBe(false);
  });

  it('builds the tab context menu with Chrome actions and enables them by context', () => {
    const t = browser.tabs;
    const done = vi.fn();
    let menu = tabMenuTemplate(t, 5, done); // d.com, rightmost
    expect(menu.filter(entry => entry.label).map(entry => entry.label)).toEqual([
      'New tab to the right', 'Reload', 'Duplicate', 'Pin', 'Mute site', 'Close', 'Close other tabs',
      'Close tabs to the right', 'Reopen closed tab',
    ]);
    expect(item(menu, 'Close tabs to the right').enabled).toBe(false);
    expect(item(menu, 'Close other tabs').enabled).toBe(true);
    expect(item(menu, 'Reopen closed tab').enabled).toBe(true);
    (item(menu, 'Pin').click as () => void)();
    expect(done).toHaveBeenCalledOnce();
    expect(urls()[0]).toBe('d.com/');
    menu = tabMenuTemplate(t, 5, done);
    expect(item(menu, 'Unpin')).toBeTruthy();
    (item(menu, 'Close other tabs').click as () => void)();
    expect(urls()).toEqual(['d.com/']);
    expect(tabMenuTemplate(t, 999)).toEqual([]);
  });

  it('validates tab IPC and pops menus at the toolbar point', async () => {
    command('moveTab', 2, 2);
    expect(urls()).toEqual(['b.com/', 'c.com/', 'a.com/', 'd.com/']);
    for (const bad of [[0, 1], [2, -1], [2, 1.5], ['2', 1], [2, 1e9]]) command('moveTab', ...bad);
    expect(urls()).toEqual(['b.com/', 'c.com/', 'a.com/', 'd.com/']);

    command('tabMenu', 999, { x: 1, y: 2 });
    expect(Menu.buildFromTemplate).not.toHaveBeenCalled();
    command('tabMenu', 2, { x: 10.4, y: 20 });
    expect(mocks.popup).toHaveBeenCalledWith({ window: browser.win, x: 10, y: 20 });
    command('tabMenu', 2, { x: Infinity, y: 'no' });
    expect(mocks.popup).toHaveBeenLastCalledWith({ window: browser.win });

    command('openAddress', 'example.org');
    expect(browser.tabs.current.url).toBe('https://example.org/');
    command('openAddress', 'two words');
    expect(browser.tabs.current.url).toMatch(/^https:\/\/duckduckgo\.com\/\?q=two%20words$/);
    const count = browser.tabs.tabs.size;
    command('openAddress', 'javascript:alert(1)');
    expect(browser.tabs.current.url).toMatch(/^https:\/\/duckduckgo\.com\/\?q=javascript/);
    command('openAddress', 42);
    command('openAddress', '   ');
    expect(browser.tabs.tabs.size).toBe(count + 1);

    mocks.clipboardText = '  news.example.com/today ';
    vi.mocked(Menu.buildFromTemplate).mockClear();
    command('addressMenu', { x: 5, y: 6 });
    await vi.waitFor(() => expect(Menu.buildFromTemplate).toHaveBeenCalled());
    const template = vi.mocked(Menu.buildFromTemplate).mock.calls[0][0];
    (item(template, 'Paste and go').click as () => void)();
    expect(browser.tabs.current.url).toBe('https://news.example.com/today');
  });

  it('handles Chrome tab, navigation and focus shortcuts without breaking AltGr', () => {
    const t = browser.tabs;
    const page = t.wc;
    const toolbar = browser.win.webContents;
    function key(target: WebContents, k: string, mods: { control?: boolean; shift?: boolean; alt?: boolean } = {}) {
      const preventDefault = vi.fn();
      target.emit('before-input-event', { preventDefault },
        { type: 'keyDown', key: k, control: !!mods.control, shift: !!mods.shift, alt: !!mods.alt, meta: false });
      return preventDefault.mock.calls.length;
    }
    expect(t.active).toBe(5);
    key(toolbar, 'PageUp', { control: true, shift: true });
    expect(urls()).toEqual(['a.com/', 'b.com/', 'd.com/', 'c.com/']);
    key(page, 'PageDown', { control: true, shift: true });
    expect(urls()).toEqual(['a.com/', 'b.com/', 'c.com/', 'd.com/']);

    expect(key(page, 'ArrowLeft', { alt: true })).toBe(1);
    expect(page.navigationHistory.goBack).toHaveBeenCalledOnce();
    key(page, 'ArrowRight', { alt: true });
    expect(page.navigationHistory.goForward).toHaveBeenCalledOnce();
    // AltGr (Ctrl+Alt) still types.
    expect(key(page, 'ArrowLeft', { alt: true, control: true })).toBe(0);
    expect(key(page, 'd', { alt: true, control: true })).toBe(0);

    vi.mocked(toolbar.send).mockClear();
    key(page, 'F6');
    expect(toolbar.send).toHaveBeenCalledWith('nyx:focus');
    vi.mocked(page.focus).mockClear();
    key(toolbar, 'F6');
    expect(page.focus).toHaveBeenCalled();

    key(page, 'F4', { control: true });
    expect(t.tabs.has(5)).toBe(false);
    key(toolbar, 'w', { control: true, shift: true });
    expect(browser.win.close).toHaveBeenCalledOnce();
    key(t.wc, 'Home', { alt: true });
    expect(t.current.url).toBe('nyx://newtab/');
  });

  it('remembers pinned tabs in the saved session and restores them first', () => {
    const t = browser.tabs;
    t.setPinned(4, true);
    const snapshot = t.sessionSnapshot();
    expect(snapshot.tabs).toEqual([
      { url: 'https://c.com/', title: 'https://c.com/', pinned: true },
      { url: 'https://a.com/', title: 'https://a.com/' },
      { url: 'https://b.com/', title: 'https://b.com/' },
      { url: 'https://d.com/', title: 'https://d.com/' },
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'nyx-session-'));
    try {
      const store = new SessionStore(dir);
      store.save([snapshot, {
        tabs: [{ url: 'https://x.com/', title: 'x' }, { url: 'https://y.com/', title: 'y', pinned: 'yes' as unknown as boolean },
          { url: 'https://z.com/', title: 'z', pinned: true }],
        active: 0,
      }], true);
      const [first, second] = new SessionStore(dir).load();
      expect(first).toEqual(snapshot);
      expect(second.tabs.map(tab => tab.pinned)).toEqual([undefined, undefined, true]);

      const restored = new Browser(false, new Storage(), shields as unknown as NyxBlockingContext, vi.fn(),
        undefined, undefined, undefined, second);
      expect(restored.tabs.list().map(tab => [tab.url, tab.pinned])).toEqual([
        ['https://z.com/', true], ['https://x.com/', false], ['https://y.com/', false],
      ]);
      expect(restored.tabs.current.url).toBe('https://x.com/');
      restored.win.emit('closed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('address bar helpers', () => {
  const history: Entry[] = [
    { url: 'https://www.youtube.com/watch?v=1', title: 'Video' },
    { url: 'https://yahoo.com/', title: 'Yahoo' },
    { url: 'https://www.youtube.com/feed', title: 'Feed' },
    { url: 'https://github.com/openai/repo', title: 'Repo' },
    { url: 'https://github.com/', title: 'GitHub' },
  ];

  it('completes the most visited matching host, keeping what was typed', () => {
    expect(inlineCompletion('y', history)).toBe('youtube.com');
    expect(inlineCompletion('ya', history)).toBe('yahoo.com');
    expect(inlineCompletion('YouT', history)).toBe('YouTube.com');
    expect(inlineCompletion('www.git', history)).toBe('www.github.com');
    expect(inlineCompletion('https://gi', history)).toBe('https://github.com');
    expect(inlineCompletion('github.com/o', history)).toBe('github.com/openai/repo');
    expect(inlineCompletion('github.com', history)).toBe('');
    expect(inlineCompletion('git hub', history)).toBe('');
    expect(inlineCompletion('', history)).toBe('');
    expect(inlineCompletion('zzz', history)).toBe('');
  });

  it('labels Paste and go for addresses and Paste and search for text', () => {
    expect(pasteAndGoLabel('https://example.com/a b')).toBe('Paste and go');
    expect(pasteAndGoLabel(' example.com/path ')).toBe('Paste and go');
    expect(pasteAndGoLabel('hello world')).toBe('Paste and search');
    expect(pasteAndGoLabel('   ')).toBeUndefined();
    expect(pasteAndGoLabel('x'.repeat(40000))).toBeUndefined();
  });

  it('builds a toolbar edit menu that respects edit flags', () => {
    const wc = { undo: vi.fn(), redo: vi.fn(), cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), delete: vi.fn(), selectAll: vi.fn() };
    const go = vi.fn();
    const menu = editMenuTemplate(wc, { canCut: false }, { label: 'Paste and go', go });
    expect(item(menu, 'Cut').enabled).toBe(false);
    expect(item(menu, 'Paste').enabled).toBe(true);
    (item(menu, 'Paste and go').click as () => void)();
    expect(go).toHaveBeenCalledOnce();
    (item(menu, 'Select all').click as () => void)();
    expect(wc.selectAll).toHaveBeenCalledOnce();
    expect(editMenuTemplate(wc).some(entry => entry.label === 'Paste and go')).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  DEVTOOLS_MAX_WIDTH, DEVTOOLS_MIN_WIDTH, DockedDevTools, dockedDevToolsWidth,
} from '../src/main/devtools';
import { TabManager } from '../src/main/tab-manager';
import { Storage } from '../src/main/storage';
import type { NyxBlockingContext } from '../src/main/shields';

const mocks = vi.hoisted(() => ({
  views: [] as any[],
  menuTemplate: null as any[] | null,
}));

class FakeContents extends EventEmitter {
  id = 1;
  mainFrame = {};
  session = { protocol: { handle: vi.fn(), unhandle: vi.fn() } };
  url = '';
  navigationHistory = {
    canGoBack: vi.fn(() => false), canGoForward: vi.fn(() => false),
    goBack: vi.fn(), goForward: vi.fn(),
  };
  loadURL = vi.fn(async (url: string) => { this.url = url; });
  getURL = vi.fn(() => this.url);
  getTitle = vi.fn(() => this.url);
  getOSProcessId = vi.fn(() => 1234);
  isCurrentlyAudible = vi.fn(() => false);
  isLoading = vi.fn(() => false);
  isAudioMuted = vi.fn(() => false);
  isDestroyed = vi.fn(() => false);
  setWindowOpenHandler = vi.fn();
  setAudioMuted = vi.fn();
  setBackgroundThrottling = vi.fn();
  setZoomLevel = vi.fn();
  send = vi.fn();
  focus = vi.fn();
  setDevToolsWebContents = vi.fn();
  openDevTools = vi.fn();
  closeDevTools = vi.fn();
  isDevToolsOpened = vi.fn(() => false);
  inspectElement = vi.fn();
  downloadURL = vi.fn();
  reload = vi.fn();
  reloadIgnoringCache = vi.fn();
  print = vi.fn();
  stop = vi.fn();
  close = vi.fn();
}

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class ViewContents extends EventEmitter {
    id = 2;
    url = '';
    session = { protocol: { handle: vi.fn(), unhandle: vi.fn() } };
    navigationHistory = {
      canGoBack: vi.fn(() => false), canGoForward: vi.fn(() => false),
      goBack: vi.fn(), goForward: vi.fn(),
    };
    loadURL = vi.fn(async (url: string) => { this.url = url; });
    getURL = vi.fn(() => this.url);
    getTitle = vi.fn(() => this.url);
    getOSProcessId = vi.fn(() => 1234);
    isCurrentlyAudible = vi.fn(() => false);
    isLoading = vi.fn(() => false);
    isAudioMuted = vi.fn(() => false);
    isDestroyed = vi.fn(() => false);
    setWindowOpenHandler = vi.fn();
    setAudioMuted = vi.fn();
    setBackgroundThrottling = vi.fn();
    setZoomLevel = vi.fn();
    send = vi.fn();
    focus = vi.fn();
    setDevToolsWebContents = vi.fn();
    openDevTools = vi.fn();
    closeDevTools = vi.fn();
    isDevToolsOpened = vi.fn(() => false);
    inspectElement = vi.fn();
    downloadURL = vi.fn();
    reload = vi.fn();
    reloadIgnoringCache = vi.fn();
    print = vi.fn();
    stop = vi.fn();
    close = vi.fn();
  }
  class FakeView {
    webContents = new ViewContents();
    setBackgroundColor = vi.fn();
    setVisible = vi.fn();
    setBounds = vi.fn();
    constructor() { mocks.views.push(this); }
  }
  return {
    WebContentsView: FakeView,
    powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() },
    clipboard: { writeText: vi.fn() },
    dialog: { showSaveDialog: vi.fn() },
    Menu: {
      buildFromTemplate: vi.fn((template: any[]) => {
        mocks.menuTemplate = template;
        return { popup: vi.fn() };
      }),
    },
  };
});

function makeWin() {
  return Object.assign(new EventEmitter(), {
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    getContentBounds: vi.fn(() => ({ width: 1260, height: 840 })),
    isDestroyed: vi.fn(() => false),
  });
}

const shields = {
  attach: vi.fn(), track: vi.fn(), count: () => 0, forget: vi.fn(), begin: (_s: unknown, _i: number, url: string) => url,
};

describe('docked DevTools', () => {
  beforeEach(() => {
    mocks.views.length = 0;
    vi.clearAllMocks();
  });

  it('clamps the right-docked width to ~42% with sensible bounds', () => {
    expect(dockedDevToolsWidth(1260)).toBe(Math.round(1260 * 0.42));
    expect(dockedDevToolsWidth(850)).toBe(Math.round(850 * 0.42));
    expect(dockedDevToolsWidth(1920)).toBe(DEVTOOLS_MAX_WIDTH);
    expect(dockedDevToolsWidth(0)).toBe(0);
    // With a narrow available area, keep room for the page instead of the minimum width.
    expect(dockedDevToolsWidth(500)).toBe(220);
    expect(dockedDevToolsWidth(500)).toBeLessThanOrEqual(500);
    expect(dockedDevToolsWidth(1260)).toBeGreaterThanOrEqual(DEVTOOLS_MIN_WIDTH);
  });

  it('renders DevTools in a WebContentsView via setDevToolsWebContents and detach mode', () => {
    const win = makeWin();
    const layout = vi.fn();
    const dock = new DockedDevTools(win as never, layout);
    const host = new FakeContents();
    dock.open(1, host as never);
    expect(mocks.views).toHaveLength(1);
    const view = mocks.views[0];
    expect(win.contentView.addChildView).toHaveBeenCalledWith(view);
    expect(host.setDevToolsWebContents).toHaveBeenCalledWith(view.webContents);
    expect(host.openDevTools).toHaveBeenCalledWith({ mode: 'detach' });
    expect(view.webContents.focus).toHaveBeenCalled();
    expect(layout).toHaveBeenCalled();
    expect(dock.isOpen).toBe(true);
    expect(dock.tabId).toBe(1);

    dock.setBounds({ x: 731, y: 86, width: 529, height: 754 });
    expect(view.setBounds).toHaveBeenCalledWith({ x: 731, y: 86, width: 529, height: 754 });

    // Opening the same host again only focuses the existing pane.
    dock.open(1, host as never);
    expect(mocks.views).toHaveLength(1);
    expect(host.openDevTools).toHaveBeenCalledOnce();
  });

  it('cleans up when the DevTools close button emits devtools-closed', () => {
    const win = makeWin();
    const layout = vi.fn();
    const dock = new DockedDevTools(win as never, layout);
    const host = new FakeContents();
    dock.open(1, host as never);
    const view = mocks.views[0];
    layout.mockClear();
    host.emit('devtools-closed');
    expect(dock.isOpen).toBe(false);
    expect(dock.tabId).toBeNull();
    expect(host.closeDevTools).not.toHaveBeenCalled();
    expect(win.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(view.webContents.close).toHaveBeenCalled();
    expect(layout).toHaveBeenCalledOnce();
    expect(host.listenerCount('devtools-closed')).toBe(0);
  });

  it('closing explicitly removes the listener, closes host DevTools and disposes the view', () => {
    const win = makeWin();
    const dock = new DockedDevTools(win as never, vi.fn());
    const host = new FakeContents();
    dock.open(1, host as never);
    const view = mocks.views[0];
    dock.close();
    expect(host.closeDevTools).toHaveBeenCalledOnce();
    expect(host.listenerCount('devtools-closed')).toBe(0);
    expect(win.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(view.webContents.close).toHaveBeenCalled();
    expect(dock.isOpen).toBe(false);
    // A late native close event after explicit teardown is harmless.
    host.emit('devtools-closed');
    expect(win.contentView.removeChildView).toHaveBeenCalledTimes(1);
  });

  it('replaces the pane cleanly when opened for a different tab', () => {
    const win = makeWin();
    const dock = new DockedDevTools(win as never, vi.fn());
    const first = new FakeContents();
    const second = new FakeContents();
    dock.open(1, first as never);
    dock.open(2, second as never);
    expect(first.closeDevTools).toHaveBeenCalledOnce();
    expect(mocks.views).toHaveLength(2);
    expect(win.contentView.removeChildView).toHaveBeenCalledWith(mocks.views[0]);
    expect(second.setDevToolsWebContents).toHaveBeenCalledWith(mocks.views[1].webContents);
    expect(dock.tabId).toBe(2);
  });
});

describe('TabManager docked DevTools layout and cleanup', () => {
  let tabs: TabManager;
  let win: ReturnType<typeof makeWin>;

  beforeEach(() => {
    mocks.views.length = 0;
    vi.clearAllMocks();
    win = makeWin();
    const ses = { isPersistent: () => true, clearCodeCaches: vi.fn().mockResolvedValue(undefined) };
    tabs = new TabManager(win as never, ses as never, new Storage(), shields as unknown as NyxBlockingContext,
      vi.fn(), vi.fn(), vi.fn());
    tabs.create('https://example.com/');
  });

  afterEach(() => {
    tabs.dispose();
    vi.clearAllMocks();
  });

  it('docks DevTools to the right of the active tab and restores width on toggle', () => {
    const tabView = tabs.current.view!;
    const wc = tabView.webContents;
    tabs.toggleDevTools();
    expect(tabs.devtools.isOpen).toBe(true);
    expect(mocks.views).toHaveLength(2); // tab view + DevTools view
    const devtoolsView = mocks.views[1] as unknown as FakeView;
    expect(wc.openDevTools).toHaveBeenCalledWith({ mode: 'detach' });
    expect(wc.setDevToolsWebContents).toHaveBeenCalledWith(devtoolsView.webContents);
    expect(win.contentView.addChildView).toHaveBeenLastCalledWith(devtoolsView);
    const width = Math.round(1260 * 0.42);
    expect(tabView.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 86, width: 1260 - width, height: 754 });
    expect(devtoolsView.setBounds).toHaveBeenLastCalledWith({ x: 1260 - width, y: 86, width, height: 754 });

    tabs.toggleDevTools();
    expect(wc.closeDevTools).toHaveBeenCalledOnce();
    expect(win.contentView.removeChildView).toHaveBeenCalledWith(devtoolsView);
    expect(tabs.devtools.isOpen).toBe(false);
    expect(tabView.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 86, width: 1260, height: 754 });
  });

  it('restores the full tab width when DevTools closes itself with the close button', () => {
    const tabView = tabs.current.view!;
    const wc = tabView.webContents;
    tabs.toggleDevTools();
    const devtoolsView = mocks.views[1] as unknown as FakeView;
    wc.emit('devtools-closed');
    expect(tabs.devtools.isOpen).toBe(false);
    expect(win.contentView.removeChildView).toHaveBeenCalledWith(devtoolsView);
    expect(devtoolsView.webContents.close).toHaveBeenCalled();
    expect(tabView.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 86, width: 1260, height: 754 });
  });

  it('closes docked DevTools when switching tabs and when closing a tab', () => {
    const firstWc = tabs.current.view!.webContents;
    const firstView = tabs.current.view!;
    tabs.toggleDevTools();
    tabs.create('https://example.org/');
    expect(firstWc.closeDevTools).toHaveBeenCalledOnce();
    expect(firstWc.listenerCount('devtools-closed')).toBe(0);
    expect(tabs.devtools.isOpen).toBe(false);
    expect(win.contentView.removeChildView).toHaveBeenCalled();

    // Now open DevTools on the second tab and close that tab.
    const secondWc = tabs.current.view!.webContents;
    tabs.toggleDevTools();
    expect(tabs.devtools.isOpen).toBe(true);
    tabs.close(tabs.active);
    expect(secondWc.closeDevTools).toHaveBeenCalledOnce();
    expect(tabs.devtools.isOpen).toBe(false);
    expect(tabs.tabs.size).toBe(1);
    expect(tabs.active).toBe(1);
    expect(firstView).toBeDefined();
  });

  it('keeps the docked pane inside the panel-adjusted available width', () => {
    const tabView = tabs.current.view!;
    tabs.panel = 'history';
    tabs.toggleDevTools();
    const devtoolsView = mocks.views[1] as unknown as FakeView;
    const available = 1260 - 340;
    const width = Math.min(Math.max(320, Math.round(available * 0.42)), 720, available - 280);
    expect(tabView.setBounds).toHaveBeenLastCalledWith({
      x: 0, y: 86, width: available - width, height: 754,
    });
    expect(devtoolsView.setBounds).toHaveBeenLastCalledWith({
      x: available - width, y: 86, width, height: 754,
    });
  });

  it('updates docked bounds on window resize', () => {
    tabs.toggleDevTools();
    const devtoolsView = mocks.views[1] as unknown as FakeView;
    const wc = tabs.current.view!.webContents;
    wc.getTitle.mockReturnValue('Example');
    win.getContentBounds.mockReturnValueOnce({ width: 1000, height: 700 });
    win.emit('resize');
    const width = Math.round(1000 * 0.42);
    expect(devtoolsView.setBounds).toHaveBeenLastCalledWith({
      x: 1000 - width, y: 86, width, height: 614,
    });
  });

  it('opens docked DevTools and inspects the clicked element from the tab context menu', () => {
    const tabView = tabs.current.view!;
    const wc = tabView.webContents;
    wc.emit('context-menu', {}, {
      x: 12, y: 34, frame: null, linkURL: '', linkText: '', pageURL: 'https://example.com/',
      frameURL: 'https://example.com/', srcURL: '', mediaType: 'none', hasImageContents: false,
      isEditable: false, selectionText: '', titleText: '', altText: '', suggestedFilename: '',
      selectionRect: { x: 0, y: 0, width: 0, height: 0 }, selectionStartOffset: 0,
      referrerPolicy: 'default', misspelledWord: '', dictionarySuggestions: [],
      frameCharset: 'UTF-8', formControlType: 'none', spellcheckEnabled: true,
      menuSourceType: 'mouse', mediaFlags: {}, editFlags: {},
    });
    const inspect = mocks.menuTemplate?.find(item => item.label === 'Inspect');
    expect(inspect?.click).toBeTypeOf('function');
    inspect.click();
    expect(tabs.devtools.isOpen).toBe(true);
    expect(wc.openDevTools).toHaveBeenCalledWith({ mode: 'detach' });
    expect(wc.inspectElement).toHaveBeenCalledWith(12, 34);
    expect(mocks.views).toHaveLength(2);
  });

  it('opens a private window with the clicked link URL and never for unsafe schemes', () => {
    const openPrivate = vi.fn();
    const privateTabs = new TabManager(win as never, { isPersistent: () => true, clearCodeCaches: vi.fn() } as never,
      new Storage(), shields as unknown as NyxBlockingContext, vi.fn(), vi.fn(), openPrivate);
    privateTabs.create('https://example.com/');
    try {
      const privateWc = privateTabs.current.view!.webContents;
      const linkParams = {
        x: 0, y: 0, frame: null, linkURL: 'https://example.com/target', linkText: '', pageURL: 'https://example.com/',
        frameURL: '', srcURL: '', mediaType: 'none', hasImageContents: false, isEditable: false,
        selectionText: '', titleText: '', altText: '', suggestedFilename: '', selectionRect: {}, selectionStartOffset: 0,
        referrerPolicy: 'default', misspelledWord: '', dictionarySuggestions: [], frameCharset: 'UTF-8',
        formControlType: 'none', spellcheckEnabled: false, menuSourceType: 'mouse', mediaFlags: {}, editFlags: {},
      };
      privateWc.emit('context-menu', {}, linkParams);
      const open = mocks.menuTemplate?.find(item => item.label === 'Open link in new private window');
      open.click();
      expect(openPrivate).toHaveBeenCalledWith('https://example.com/target');

      openPrivate.mockClear();
      mocks.menuTemplate = null;
      privateWc.emit('context-menu', {}, { ...linkParams, linkURL: 'javascript:alert(1)' });
      expect(mocks.menuTemplate?.some(item => item.label === 'Open link in new private window')).toBe(false);
      expect(openPrivate).not.toHaveBeenCalled();
    } finally {
      privateTabs.dispose();
    }
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { app, ipcMain, session as electronSession } from 'electron';
import { Browser } from '../src/main/browser-window';
import { installIPC } from '../src/main/ipc';
import { pressurePolicy } from '../src/main/memory-manager';
import { Storage } from '../src/main/storage';
import type { NyxBlockingContext } from '../src/main/shields';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  let nextId = 100;
  class Contents extends EventEmitter {
    id = ++nextId;
    mainFrame = {};
    session = { protocol: { handle: vi.fn(), unhandle: vi.fn() } };
    url = '';
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    getURL() { return this.url; }
    getTitle() { return this.url; }
    getOSProcessId() { return this.id + 1000; }
    async loadURL(url: string) { this.url = url; }
    isCurrentlyAudible = vi.fn(() => false);
    isLoading = vi.fn(() => false);
    isAudioMuted = vi.fn(() => false);
    isDestroyed = () => false;
    setWindowOpenHandler = vi.fn();
    setAudioMuted = vi.fn();
    setBackgroundThrottling = vi.fn();
    send = vi.fn();
    focus = vi.fn();
    toggleDevTools = vi.fn();
    setDevToolsWebContents = vi.fn();
    openDevTools = vi.fn();
    closeDevTools = vi.fn();
    isDevToolsOpened = vi.fn(() => false);
    inspectElement = vi.fn();
    downloadURL = vi.fn();
    reload = vi.fn();
    reloadIgnoringCache = vi.fn();
    print = vi.fn();
    close = vi.fn(() => expect(this.eventNames()).toEqual([]));
  }
  class BrowserWindow extends EventEmitter {
    webContents = new Contents();
    contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    isDestroyed = () => false;
    isVisible = () => true;
    isMinimized = () => false;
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
  };
});
vi.mock('../src/main/tray', () => ({ PlaybackTray: class { update() {} } }));

describe('desktop memory and state IPC', () => {
  let browser: Browser;
  let blocked: number;
  const shields = {
    attach: vi.fn(), track: vi.fn(), count: () => blocked, forget: vi.fn(),
    begin: (_ses: unknown, _id: number, url: string) => url,
  };
  const ses = electronSession.fromPartition('persist:nyx');

  beforeEach(() => {
    vi.useFakeTimers();
    blocked = 0;
    browser = new Browser(false, new Storage(), shields as unknown as NyxBlockingContext, vi.fn());
    installIPC(new Set([browser]));
    vi.mocked(browser.win.webContents.send).mockClear();
  });
  afterEach(() => {
    browser.win.emit('closed');
    ipcMain.removeAllListeners();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('routes shortcuts from the page and toolbar and preserves editing and AltGr keys', () => {
    const page = browser.tabs.wc;
    const toolbar = browser.win.webContents;
    function ctrl(key: string, shift = false, target = page, alt = false) {
      const preventDefault = vi.fn();
      target.emit('before-input-event', { preventDefault }, { type: 'keyDown', control: true, shift, alt, key });
      return preventDefault.mock.calls.length;
    }
    for (const key of ['a', 'c', 'v', 'x', 'z', 'y']) expect(ctrl(key)).toBe(0);
    expect(ctrl('t', false, toolbar, true)).toBe(0);
    expect(ctrl('r')).toBe(1);
    ctrl('R', true);
    ctrl('I', true);
    ctrl('p');
    expect(page.reload).toHaveBeenCalledOnce();
    expect(page.reloadIgnoringCache).toHaveBeenCalledOnce();
    expect(page.openDevTools).toHaveBeenCalledWith({ mode: 'detach' });
    expect(page.toggleDevTools).not.toHaveBeenCalled();
    expect(browser.tabs.devtools.isOpen).toBe(true);
    expect(page.print).toHaveBeenCalledOnce();
    ctrl('n', true);
    expect(browser.openPrivate).toHaveBeenCalledOnce();
    ctrl('t', false, toolbar);
    expect(browser.tabs.active).toBe(2);
    ctrl('PageUp', false, toolbar);
    expect(browser.tabs.active).toBe(1);
    ctrl('9');
    expect(browser.tabs.active).toBe(2);
    ctrl('Tab', true, toolbar);
    expect(browser.tabs.active).toBe(1);
  });

  it('shares services until the last regular window closes', () => {
    const second = new Browser(false, browser.tabs.profile, shields as unknown as NyxBlockingContext, vi.fn());
    expect(second.extensions).toBe(browser.extensions);
    expect(second.downloads).toBe(browser.downloads);
    expect(ses.listenerCount('will-download')).toBe(1);
    second.win.emit('closed');
    expect(ses.protocol.unhandle).not.toHaveBeenCalled();
    expect(ses.listenerCount('will-download')).toBe(1);
  });

  it('coalesces 100 requests into one latest snapshot and flushes user actions immediately', () => {
    const sender = browser.win.webContents;
    for (let i = 0; i < 100; i++) {
      blocked++;
      browser.refresh();
    }
    vi.advanceTimersByTime(99);
    expect(sender.send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith('nyx:state', expect.objectContaining({
      active: 1, mode: 'strict', tabs: [expect.objectContaining({ blocked: 100 })],
    }));
    browser.refresh();
    ipcMain.emit('nyx:command', { sender, senderFrame: sender.mainFrame }, 'panel', 'history');
    expect(sender.send).toHaveBeenLastCalledWith('nyx:state', expect.objectContaining({ panel: 'history' }));
    vi.advanceTimersByTime(100);
    expect(sender.send).toHaveBeenCalledTimes(2);
    browser.refresh();
    browser.win.emit('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens settings and active-tab DevTools only for shell commands', () => {
    const sender = browser.win.webContents;
    const wc = browser.tabs.wc;
    ipcMain.emit('nyx:command', { sender: wc, senderFrame: wc.mainFrame }, 'devtools');
    expect(wc.openDevTools).not.toHaveBeenCalled();
    ipcMain.emit('nyx:command', { sender, senderFrame: sender.mainFrame }, 'panel', 'settings');
    expect(browser.tabs.panel).toBe('settings');
    ipcMain.emit('nyx:command', { sender, senderFrame: sender.mainFrame }, 'devtools');
    expect(wc.openDevTools).toHaveBeenCalledWith({ mode: 'detach' });
    expect(wc.setDevToolsWebContents).toHaveBeenCalledOnce();
    expect(wc.toggleDevTools).not.toHaveBeenCalled();
    expect(browser.tabs.devtools.isOpen).toBe(true);
    expect(browser.tabs.panel).toBeNull();
    ipcMain.emit('nyx:command', { sender, senderFrame: sender.mainFrame }, 'devtools');
    expect(wc.closeDevTools).toHaveBeenCalledOnce();
    expect(browser.tabs.devtools.isOpen).toBe(false);
  });

  it('drops download progress listeners when a window closes', () => {
    const item = Object.assign(new EventEmitter(), {
      getURLChain: () => ['https://example.org/file.zip'], getFilename: () => 'file.zip', getTotalBytes: () => 1024, getReceivedBytes: () => 512,
      getURL: () => 'https://example.org/file.zip', isPaused: () => false,
    });
    ses.emit('will-download', {}, item);
    item.emit('updated', {}, 'progressing');
    expect(browser.downloads.list()[0].received).toBe(512);
    browser.win.emit('closed');
    expect(item.eventNames()).toEqual([]);
    expect(ses.listenerCount('will-download')).toBe(0);
  });

  it('keeps one feature switch and preserves background audio flags', async () => {
    await import('../src/main/flags');
    const calls = vi.mocked(app.commandLine.appendSwitch).mock.calls;
    const features = calls.filter(([flag]) => flag === 'disable-features');
    expect(features).toHaveLength(1);
    expect(features[0][1]?.split(',')).toEqual(expect.arrayContaining([
      'CalculateNativeWinOcclusion', 'IntensiveWakeUpThrottling', 'UseEcoQoSForBackgroundProcess',
      'BackForwardCache',
    ]));
    expect(calls.some(([flag]) => flag === 'site-per-process')).toBe(true);
    expect(calls.some(([flag]) => flag === 'renderer-process-limit')).toBe(false);
    expect(Object.fromEntries(calls)).toMatchObject({
      'js-flags': '--max-old-space-size=1024',
      'disk-cache-size': '67108864', 'media-cache-size': '33554432',
    });
  });

  it('sends a separate memory sample using live renderer PIDs without resending state', () => {
    const pid = browser.tabs.wc.getOSProcessId();
    vi.mocked(app.getAppMetrics).mockReturnValueOnce([
      { pid, memory: { workingSetSize: 10240 } }, { pid: 2, memory: { workingSetSize: 2048 } },
    ] as Electron.ProcessMetric[]);
    browser.refreshMemory('moderate');
    expect(browser.win.webContents.send).toHaveBeenCalledWith('nyx:memory', {
      tier: 'moderate', totalMB: 12, tabMB: { 1: 10 },
    });
    expect(browser.win.webContents.send).toHaveBeenCalledTimes(1);
  });

  it('protects playback, pinned, loading, internal and active tabs in critical and manual sweeps', () => {
    const t = browser.tabs;
    for (let i = 2; i <= 8; i++) t.create('https://example.com/' + i);
    t.media.setAudible(2, true);
    t.reportMedia(3, { title: 'Track', artist: 'A', playing: true });
    t.tabs.get(4)!.pinned = true;
    vi.mocked(t.tabs.get(5)!.view!.webContents.isLoading).mockReturnValue(true);
    const lateAudio = t.tabs.get(6)!.view!.webContents;
    vi.mocked(lateAudio.isCurrentlyAudible).mockReturnValueOnce(false).mockReturnValue(true);
    const silent = t.tabs.get(7)!.view!.webContents;
    blocked = 37;
    expect(t.sweepIdleTabs(pressurePolicy(0))).toBe(1);
    expect(ses.clearCodeCaches).toHaveBeenCalledWith({});
    expect(t.sleepIdleTabsNow()).toBe(0);
    expect(t.hibernate(1)).toBe(false);
    expect(t.sleepingCount()).toBe(1);
    expect(silent.close).toHaveBeenCalledOnce();
    expect(lateAudio.close).not.toHaveBeenCalled();
    expect(shields.forget).toHaveBeenCalledWith(silent.id);
    expect(t.hasWebContents(silent.id)).toBe(false);
    expect(t.list().find(tab => tab.id === 7)).toMatchObject({ sleeping: true, blocked: 37 });
    expect(t.rendererPids().has(7)).toBe(false);
    blocked = 0;
    t.select(7);
    expect(t.wc.id).not.toBe(silent.id);
    expect(t.list().find(tab => tab.id === 7)).toMatchObject({ sleeping: false, blocked: 37 });
    const woken = t.wc;
    t.close(7);
    expect(woken.close).toHaveBeenCalledOnce();
    expect(shields.forget).toHaveBeenCalledWith(woken.id);
  });

  it('clears code cache under critical pressure even with no victims, without a five-second loop', async () => {
    const critical = pressurePolicy(500);
    browser.tabs.sweepIdleTabs(critical);
    await vi.advanceTimersByTimeAsync(0);
    browser.tabs.sweepIdleTabs(critical);
    expect(ses.clearCodeCaches).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 45_000);
    browser.tabs.sweepIdleTabs(critical);
    expect(ses.clearCodeCaches).toHaveBeenCalledTimes(2);
  });

  it('allows only the shell main frame to purge and reports the actual count even with saver off', async () => {
    const sender = browser.win.webContents;
    const reply = vi.fn();
    const t = browser.tabs;
    t.profile.settings.memorySaver = false;
    t.create('https://example.com/');
    t.create('https://example.org/');
    expect(t.sweepIdleTabs(pressurePolicy(0))).toBe(0);
    ipcMain.emit('nyx:command', { sender, senderFrame: {}, reply }, 'sleepIdle');
    expect(reply).not.toHaveBeenCalled();
    expect(ses.clearCodeCaches).not.toHaveBeenCalled();
    const event = { sender, senderFrame: sender.mainFrame, reply };
    ipcMain.emit('nyx:command', event, 'sleepIdle');
    expect(reply).toHaveBeenCalledWith('nyx:purged', 1);
    expect(sender.send).toHaveBeenLastCalledWith('nyx:state', expect.objectContaining({ sleepingCount: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    ipcMain.emit('nyx:command', event, 'sleepIdle');
    expect(reply).toHaveBeenLastCalledWith('nyx:purged', 0);
    expect(ses.clearCodeCaches).toHaveBeenCalledTimes(2);
  });
});

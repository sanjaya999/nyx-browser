import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Extension, Session } from 'electron';
import {
  ExtensionApis, EXTENSION_API_CHANNEL, extensionIdFromURL, hasExtensionPermission,
  normalizeBadgeColor, safeExtensionTabURL, type ChromeTab,
} from '../src/main/extension-apis';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}));

const id = 'a'.repeat(32);
const otherId = 'b'.repeat(32);
const permissionExtensions = { manifest: { manifest_version: 3, name: 'Helper', version: '1.0', permissions: ['cookies'], action: { default_title: 'Helper action' } } };

function extension(permissions: string[] = []): Extension {
  const manifest = { ...permissionExtensions.manifest, permissions };
  return { id, name: 'Helper', version: '1.0', manifest, url: `chrome-extension://${id}/`, path: '/tmp/helper' } as unknown as Extension;
}

interface TabRow {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  icon: string;
  audible: boolean;
  muted: boolean;
  sleeping: boolean;
}

function fakeBrowser(session: Session, options: {
  windowId?: number; focused?: boolean; incognito?: boolean; destroyed?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  active?: number; tabs?: TabRow[]; state?: 'normal' | 'minimized' | 'maximized' | 'fullscreen';
} = {}) {
  const rows = new Map<number, TabRow>();
  const pinned = new Map<number, { pinned: boolean }>();
  for (const row of options.tabs ?? [{ id: 1, url: 'https://example.com/', title: 'Example', loading: false, icon: '', audible: false, muted: false, sleeping: false }]) {
    rows.set(row.id, { ...row });
    pinned.set(row.id, { pinned: false });
  }
  let active = options.active ?? 1;
  let next = Math.max(0, ...rows.keys()) + 10;
  const create = vi.fn((url: string, props: { active?: boolean; pinned?: boolean; index?: number } = {}) => {
    const localId = next++;
    rows.set(localId, { id: localId, url, title: url, loading: false, icon: '', audible: false, muted: false, sleeping: false });
    pinned.set(localId, { pinned: props.pinned === true });
    if (props.active !== false) active = localId;
    return localId;
  });
  const select = vi.fn((tabId: number) => { if (rows.has(tabId)) active = tabId; });
  const close = vi.fn((tabId: number) => {
    rows.delete(tabId);
    pinned.delete(tabId);
    if (active === tabId) active = [...rows.keys()][0] ?? active;
  });
  const navigateTab = vi.fn((tabId: number, url: string) => {
    const row = rows.get(tabId);
    if (row) row.url = url;
  });
  const setMuted = vi.fn((tabId: number, muted: boolean) => {
    const row = rows.get(tabId);
    if (row) row.muted = muted;
  });
  const reloadTab = vi.fn();
  const setPinned = vi.fn((tabId: number, value: boolean) => {
    const entry = pinned.get(tabId);
    if (entry) entry.pinned = value;
  });
  const browser = {
    incognito: options.incognito === true,
    session,
    win: {
      isDestroyed: () => options.destroyed === true,
      isFocused: () => options.focused === true,
      isMinimized: () => options.state === 'minimized',
      isMaximized: () => options.state === 'maximized',
      isFullScreen: () => options.state === 'fullscreen',
      getContentBounds: () => options.bounds ?? { x: 10, y: 20, width: 1200, height: 800 },
    },
    tabs: {
      get active() { return active; },
      tabs: pinned,
      rows,
      list: () => [...rows.values()].map(row => ({
        id: row.id, url: row.url, title: row.title, icon: row.icon, error: '', muted: row.muted,
        audible: row.audible, loading: row.loading, back: false, forward: false, blocked: 0, sleeping: row.sleeping,
      })),
      current: { ...rows.values() },
      create, select, close, navigateTab, setMuted, reloadTab, setPinned,
    },
  };
  return browser as unknown as import('../src/main/browser-window').Browser & {
    tabs: {
      active: number; tabs: Map<number, { pinned: boolean }>; rows: Map<number, TabRow>;
      list(): unknown[]; create: typeof create; select: typeof select; close: typeof close;
      navigateTab: typeof navigateTab; setMuted: typeof setMuted; reloadTab: typeof reloadTab;
    };
  };
}

function setup(options: {
  extension?: Extension; persistent?: boolean; browser?: ReturnType<typeof fakeBrowser>;
  focused?: ReturnType<typeof fakeBrowser>; cookies?: Record<string, unknown>;
} = {}) {
  const ext = options.extension ?? extension();
  const session = {
    isPersistent: () => options.persistent !== false,
    cookies: options.cookies,
  } as unknown as Session;
  const browser = options.browser ?? fakeBrowser(session);
  const focused = options.focused ?? browser;
  const events: Array<{ extensionId: string; event: string; args: unknown[] }> = [];
  const refresh = vi.fn();
  let enabled = ext;
  const apis = new ExtensionApis({
    session,
    getExtension: extensionId => extensionId === id ? enabled : undefined,
    extensionIds: () => enabled && enabled.id === id ? [id] : [],
    windows: () => browser === focused ? [browser] : [browser, focused],
    focusedBrowser: () => focused,
    refresh,
    broadcast: (extensionId, payload) => events.push({ extensionId, ...payload }),
  });
  return {
    apis, session, browser, focused, events, refresh, ext,
    setEnabled: (value: Extension | undefined) => { enabled = value; },
  };
}

describe('extension API helpers', () => {
  it('validates extension origins and tab URLs', () => {
    expect(extensionIdFromURL(`chrome-extension://${id}/popup.html?a=1`)).toBe(id);
    for (const url of [
      `https://${id}/`, `chrome-extension://${id}.evil.example/`, `chrome-extension://${'z'.repeat(32)}/`,
      `chrome-extension://user:pass@${id}/`, 'not a url',
    ]) expect(extensionIdFromURL(url)).toBeUndefined();
    expect(safeExtensionTabURL('https://example.com/path', id)).toBe('https://example.com/path');
    expect(safeExtensionTabURL(`chrome-extension://${id}/options.html`, id)).toBe(`chrome-extension://${id}/options.html`);
    for (const url of [
      'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'http://user:pass@example.com/',
      `chrome-extension://${otherId}/options.html`, 'https://example.com/' + 'a'.repeat(8192), 42, null,
    ]) expect(safeExtensionTabURL(url, id)).toBeUndefined();
  });

  it('checks manifest permission strings conservatively and normalizes badge colors', () => {
    expect(hasExtensionPermission(extension(['cookies']), 'cookies')).toBe(true);
    expect(hasExtensionPermission(extension(), 'cookies')).toBe(false);
    expect(hasExtensionPermission(undefined, 'cookies')).toBe(false);
    expect(normalizeBadgeColor('#AbC')).toBe('#AbC');
    expect(normalizeBadgeColor([255, 0, 128])).toBe('#ff0080');
    expect(normalizeBadgeColor([255, 0, 128, 128])).toBe('#ff008080');
    for (const bad of [null, {}, 'url(https://evil.example)', '#12', [1, 2], [1, 2, NaN]]) {
      expect(() => normalizeBadgeColor(bad)).toThrow('Invalid badge color');
    }
  });
});

describe('chrome.tabs and chrome.windows bridge', () => {
  it('queries only regular persistent windows and filters tab properties', async () => {
    const { apis, session, browser } = setup();
    const popup = fakeBrowser(session, { windowId: 2, tabs: [{ id: 1, url: 'https://popup.example/', title: 'Popup', loading: true, icon: 'https://example.com/i.png', audible: true, muted: true, sleeping: false }] });
    const privateBrowser = fakeBrowser(session, { incognito: true });
    const destroyed = fakeBrowser(session, { destroyed: true });
    apis.options.windows = () => [browser, popup, privateBrowser, destroyed];
    const caller = { session, extensionId: id, browser };

    const all = await apis.handle(caller, 'tabs.query', [{}]) as ChromeTab[];
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({
      windowId: expect.any(Number), index: 0, active: true, highlighted: true, pinned: false,
      url: 'https://example.com/', title: 'Example', status: 'complete', incognito: false,
      mutedInfo: { muted: false }, discarded: false,
    });
    expect(all[1]).toMatchObject({
      url: 'https://popup.example/', title: 'Popup', status: 'loading', audible: true,
      mutedInfo: { muted: true }, favIconUrl: 'https://example.com/i.png',
    });
    expect(await apis.handle(caller, 'tabs.query', [{ active: true, currentWindow: true }])).toHaveLength(1);
    expect(await apis.handle(caller, 'tabs.query', [{ lastFocusedWindow: true, url: ['https://example.*'] }]))
      .toEqual([expect.objectContaining({ url: 'https://example.com/' })]);
    expect(await apis.handle(caller, 'tabs.query', [{ url: 'https://popup.example/*', status: 'loading' }]))
      .toEqual([expect.objectContaining({ title: 'Popup' })]);
    expect(await apis.handle(caller, 'tabs.query', [{ windowId: 999 }])).toEqual([]);
    expect(await apis.handle(caller, 'tabs.query', [{ pinned: true }])).toEqual([]);
  });

  it('creates, gets, updates, reloads and removes tabs with validated arguments', async () => {
    const { apis, session, browser, refresh } = setup();
    const caller = { session, extensionId: id, browser };
    const first = (await apis.handle(caller, 'tabs.query', [{}]) as ChromeTab[])[0];
    expect(await apis.handle(caller, 'tabs.get', [first.id])).toEqual(first);

    const created = await apis.handle(caller, 'tabs.create', [{
      url: 'https://example.org/new', active: false, pinned: true, index: 0,
    }]) as ChromeTab;
    expect(browser.tabs.create).toHaveBeenCalledWith('https://example.org/new', { active: false, pinned: true, index: 0 });
    expect(created).toMatchObject({ url: 'https://example.org/new', active: false, pinned: true });
    expect(await apis.handle(caller, 'tabs.get', [created.id])).toEqual(created);

    const updated = await apis.handle(caller, 'tabs.update', [created.id, {
      url: 'https://example.org/updated', active: true, pinned: false, muted: true,
    }]) as ChromeTab;
    // The extension-facing tab ID (2) is stable and mapped to the internal local ID (11).
    expect(created.id).toBe(2);
    expect(browser.tabs.navigateTab).toHaveBeenCalledWith(11, 'https://example.org/updated');
    expect(browser.tabs.select).toHaveBeenCalledWith(11);
    expect(browser.tabs.setMuted).toHaveBeenCalledWith(11, true);
    expect(updated).toMatchObject({ active: true, pinned: false, mutedInfo: { muted: true }, url: 'https://example.org/updated' });
    expect(refresh).toHaveBeenCalled();

    const own = await apis.handle(caller, 'tabs.update', [{ url: `chrome-extension://${id}/options.html` }]) as ChromeTab;
    expect(own.url).toBe(`chrome-extension://${id}/options.html`);

    await apis.handle(caller, 'tabs.reload', [created.id, { bypassCache: true }]);
    expect(browser.tabs.reloadTab).toHaveBeenCalledWith(11, true);
    await apis.handle(caller, 'tabs.reload', []);
    expect(browser.tabs.reloadTab).toHaveBeenLastCalledWith(11, false);

    for (const [method, args] of [
      ['tabs.create', [{ url: 'javascript:alert(1)' }]],
      ['tabs.create', [{ url: `chrome-extension://${otherId}/page.html` }]],
      ['tabs.create', [{ active: 'yes' }]],
      ['tabs.create', [{ pinned: 1 }]],
      ['tabs.create', [{ index: 1.5 }]],
      ['tabs.update', [created.id, { url: 'file:///etc/passwd' }]],
      ['tabs.update', [created.id, { active: 'yes' }]],
      ['tabs.update', [created.id, { pinned: 'yes' }]],
      ['tabs.update', [created.id, { muted: 'yes' }]],
      ['tabs.update', [created.id, { url: 'https://valid.example/', muted: 'bad' }]],
      ['tabs.reload', [created.id, { bypassCache: 'yes' }]],
      ['tabs.get', [9999]],
      ['tabs.remove', [9999]],
    ] as const) {
      await expect(apis.handle(caller, method, args)).rejects.toThrow();
    }
    // Validation failures must not start a navigation or change the tab.
    expect(browser.tabs.navigateTab).not.toHaveBeenCalledWith(11, 'https://valid.example/');

    await apis.handle(caller, 'tabs.remove', [[created.id, first.id]]);
    expect(browser.tabs.close).toHaveBeenCalledWith(11);
    expect(browser.tabs.close).toHaveBeenCalledWith(1);
    await expect(apis.handle(caller, 'tabs.get', [created.id])).rejects.toThrow('No tab with id');
  });

  it('describes regular windows and honors caller and focused-window hints', async () => {
    const { apis, session, browser } = setup();
    const focused = fakeBrowser(session, {
      focused: true, bounds: { x: 100, y: 200, width: 1300, height: 900 }, active: 2,
      state: 'maximized',
      tabs: [{ id: 2, url: 'https://focused.example/', title: 'Focused', loading: false, icon: '', audible: false, muted: false, sleeping: false }],
    });
    const privateBrowser = fakeBrowser(session, { incognito: true });
    apis.options.windows = () => [browser, focused, privateBrowser];
    apiFocused(apis, focused);
    const caller = { session, extensionId: id, browser };

    expect(await apis.handle(caller, 'windows.getCurrent', [{ populate: true }])).toMatchObject({
      focused: false, left: 10, top: 20, width: 1200, height: 800, type: 'normal', state: 'normal', incognito: false,
      tabs: [expect.objectContaining({ url: 'https://example.com/' })],
    });
    const all = await apis.handle(caller, 'windows.getAll', [{}]) as unknown[];
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ focused: true, left: 100, top: 200, width: 1300, height: 900, state: 'maximized' });
    expect(all[1]).not.toHaveProperty('tabs');
    expect(await apis.handle(caller, 'windows.getLastFocused', [{ populate: true }])).toMatchObject({
      focused: true, tabs: [expect.objectContaining({ title: 'Focused' })],
    });
  });

  it('broadcasts tab events with stable API IDs and ignores disabled or private targets', async () => {
    const { apis, session, browser, events, setEnabled } = setup();
    const caller = { session, extensionId: id, browser };
    const tab = (await apis.handle(caller, 'tabs.query', [{}]) as ChromeTab[])[0];
    const windowId = (await apis.handle(caller, 'windows.getCurrent', []) as { id: number }).id;
    apis.tabActivated(browser, 1);
    const row = browser.tabs.rows.get(1)!;
    row.url = 'https://example.com/a';
    row.title = 'A';
    row.loading = true;
    apis.tabUpdated(browser, 1, { status: 'loading', url: 'https://example.com/a', title: 'A', favIconUrl: 'https://example.com/i.png' });
    expect(events).toEqual([
      { extensionId: id, event: 'tabs.onActivated', args: [{ tabId: tab.id, windowId }] },
      { extensionId: id, event: 'tabs.onUpdated', args: [tab.id, {
        url: 'https://example.com/a', title: 'A', status: 'loading', favIconUrl: 'https://example.com/i.png',
      }, expect.objectContaining({ id: tab.id, url: 'https://example.com/a', title: 'A', status: 'loading' })] },
    ]);

    const privateBrowser = fakeBrowser(session, { incognito: true });
    apis.tabRemoved(privateBrowser, 1, false);
    expect(events).toHaveLength(2);

    setEnabled(undefined);
    apis.tabActivated(browser, 1);
    expect(events).toHaveLength(2);

    setEnabled(extension());
    browser.tabs.rows.delete(1);
    apis.tabRemoved(browser, 1, true);
    expect(events.at(-1)).toEqual({
      extensionId: id, event: 'tabs.onRemoved', args: [tab.id, { windowId, isWindowClosing: true }],
    });
  });
});

function apiFocused(apis: ExtensionApis, focused: ReturnType<typeof fakeBrowser>) {
  apis.options.focusedBrowser = () => focused;
}

describe('chrome.action bridge', () => {
  it('stores global and per-tab titles, badge text and colors and refreshes the shell', async () => {
    const { apis, session, browser, refresh, ext } = setup();
    const caller = { session, extensionId: id, browser };
    const tab = (await apis.handle(caller, 'tabs.query', [{}]) as ChromeTab[])[0];
    expect(apis.actionState(id, ext)).toEqual({ title: 'Helper action', badgeText: '', badgeColor: '#8b96ff' });

    await apis.handle(caller, 'action.setTitle', [{ title: 'Global title' }]);
    await apis.handle(caller, 'action.setBadgeText', [{ text: '9' }]);
    await apis.handle(caller, 'action.setBadgeBackgroundColor', [{ color: [1, 2, 3] }]);
    await apis.handle(caller, 'action.setBadgeText', [{ text: 'T', tabId: tab.id }]);
    await apis.handle(caller, 'action.setTitle', [{ title: 'Tab title', tabId: tab.id }]);
    await apis.handle(caller, 'action.setBadgeBackgroundColor', [{ color: 'green', tabId: tab.id }]);
    expect(apis.actionState(id, ext)).toEqual({ title: 'Global title', badgeText: '9', badgeColor: '#010203' });
    expect(apis.actionState(id, ext, tab.id)).toEqual({ title: 'Tab title', badgeText: 'T', badgeColor: 'green' });
    expect(refresh).toHaveBeenCalledTimes(6);

    for (const [method, args] of [
      ['action.setBadgeText', [{}]],
      ['action.setBadgeText', [{ text: 4 }]],
      ['action.setBadgeText', [{ text: 'x', tabId: 'bad' }]],
      ['action.setBadgeBackgroundColor', [{}]],
      ['action.setTitle', [{ title: null }]],
    ] as const) await expect(apis.handle(caller, method, args)).rejects.toThrow();

    apis.forgetExtension(id);
    expect(apis.actionState(id, ext)).toEqual({ title: 'Helper action', badgeText: '', badgeColor: '#8b96ff' });
  });
});

describe('chrome.cookies permission gate', () => {
  function cookies() {
    const get = vi.fn(async () => [{
      name: 'sid', value: '1', domain: '.example.com', path: '/', secure: true, httpOnly: true,
      sameSite: 'lax', expirationDate: 1234,
    }]);
    const set = vi.fn(async () => undefined);
    const remove = vi.fn(async () => undefined);
    return { get, set, remove };
  }

  it('rejects every cookie method unless the extension manifest declares cookies', async () => {
    const store = cookies();
    const { apis, session, browser } = setup({ extension: extension(['tabs']), cookies: store });
    const caller = { session, extensionId: id, browser };
    for (const [method, args] of [
      ['cookies.get', [{ url: 'https://example.com/', name: 'sid' }]],
      ['cookies.getAll', [{ url: 'https://example.com/' }]],
      ['cookies.set', [{ url: 'https://example.com/', name: 'sid', value: '2' }]],
      ['cookies.remove', [{ url: 'https://example.com/', name: 'sid' }]],
    ] as const) await expect(apis.handle(caller, method, args)).rejects.toThrow('"cookies" permission is required');
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('delegates validated get/getAll/set/remove calls to the persistent session store', async () => {
    const store = cookies();
    const { apis, session, browser } = setup({ extension: extension(['cookies']), cookies: store });
    const caller = { session, extensionId: id, browser };

    expect(await apis.handle(caller, 'cookies.get', [{ url: 'https://example.com/', name: 'sid' }])).toEqual({
      name: 'sid', value: '1', domain: '.example.com', hostOnly: false, path: '/', secure: true,
      httpOnly: true, session: false, sameSite: 'lax', storeId: '0', expirationDate: 1234,
    });
    expect(store.get).toHaveBeenCalledWith({ url: 'https://example.com/', name: 'sid' });
    store.get.mockResolvedValueOnce([]);
    expect(await apis.handle(caller, 'cookies.get', [{ url: 'https://example.com/', name: 'missing' }])).toBeNull();

    expect(await apis.handle(caller, 'cookies.getAll', [{
      url: 'https://example.com/', domain: '.example.com', name: 'sid', path: '/', secure: true, session: false, httpOnly: true,
    }])).toEqual([expect.objectContaining({ name: 'sid', storeId: '0' })]);
    expect(store.get).toHaveBeenLastCalledWith({
      url: 'https://example.com/', domain: '.example.com', name: 'sid', path: '/', secure: true, session: false, httpOnly: true,
    });

    const saved = await apis.handle(caller, 'cookies.set', [{
      url: 'https://example.com/', name: 'sid', value: '2', path: '/', domain: '.example.com',
      secure: true, httpOnly: true, sameSite: 'strict', expirationDate: 9999,
    }]);
    expect(store.set).toHaveBeenCalledWith({
      url: 'https://example.com/', name: 'sid', value: '2', path: '/', domain: '.example.com',
      secure: true, httpOnly: true, sameSite: 'strict', expirationDate: 9999,
    });
    expect(saved).toEqual(expect.objectContaining({ name: 'sid' }));

    expect(await apis.handle(caller, 'cookies.remove', [{ url: 'https://example.com/', name: 'sid' }]))
      .toEqual({ url: 'https://example.com/', name: 'sid', storeId: '0' });
    expect(store.remove).toHaveBeenCalledWith('https://example.com/', 'sid');
  });

  it('rejects invalid cookie arguments before touching the store', async () => {
    const store = cookies();
    const { apis, session, browser } = setup({ extension: extension(['cookies']), cookies: store });
    const caller = { session, extensionId: id, browser };
    for (const [method, args] of [
      ['cookies.get', [{ url: 'http://user:pass@example.com/', name: 'sid' }]],
      ['cookies.get', [{ url: 'file:///etc/passwd', name: 'sid' }]],
      ['cookies.get', [{ url: 'https://example.com/', name: 7 }]],
      ['cookies.getAll', [{ url: 'not a url' }]],
      ['cookies.getAll', [{ secure: 'yes' }]],
      ['cookies.set', [{ url: 'https://example.com/', name: 'sid', value: '1', sameSite: 'invalid_mode' }]],
      ['cookies.set', [{ url: 'https://example.com/', name: 'sid', value: '1', expirationDate: NaN }]],
      ['cookies.set', [{ url: 'https://example.com/', name: 'sid', value: 'bad\nvalue' }]],
      ['cookies.remove', [{ url: 'https://example.com/' }]],
    ] as const) await expect(apis.handle(caller, method, args)).rejects.toThrow();
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });
});

describe('extension API security boundaries', () => {
  it('rejects calls from other sessions, private sessions, unknown or disabled extensions and malformed methods', async () => {
    const { apis, session, browser } = setup();
    const caller = { session, extensionId: id, browser };
    const otherSession = { isPersistent: () => true } as unknown as Session;
    await expect(apis.handle({ ...caller, session: otherSession }, 'tabs.query', [{}]))
      .rejects.toThrow('unavailable in this session');
    await expect(apis.handle(caller, 'not-a-method', [])).rejects.toThrow('Unsupported extension API');
    await expect(apis.handle(caller, 'tabs.close', [])).rejects.toThrow('Unsupported extension API');
    await expect(apis.handle({ ...caller, extensionId: 'invalid' }, 'tabs.query', [{}]))
      .rejects.toThrow('Invalid extension context');
    await expect(apis.handle({ ...caller, extensionId: otherId }, 'tabs.query', [{}]))
      .rejects.toThrow('not installed or enabled');

    const privateSetup = setup({ persistent: false });
    await expect(privateSetup.apis.handle({
      session: privateSetup.session, extensionId: id, browser: privateSetup.browser,
    }, 'tabs.query', [{}])).rejects.toThrow('unavailable in this session');
  });

  it('validates IPC sender session, main frame, extension origin and ignores private browser hints', async () => {
    const { apis, session, browser } = setup();
    const frame = { url: `chrome-extension://${id}/popup.html` };
    const sender = { session, mainFrame: frame, getURL: () => frame.url };
    apis.options.browserForSender = () => browser;
    await expect(apis.handleFrameEvent({ sender, senderFrame: frame }, 'windows.getCurrent', []))
      .resolves.toMatchObject({ left: 10, top: 20 });

    const otherSession = { isPersistent: () => true } as unknown as Session;
    const otherSender = { session: otherSession, mainFrame: frame, getURL: () => frame.url };
    await expect(apis.handleFrameEvent({ sender: otherSender, senderFrame: frame }, 'tabs.query', [{}]))
      .rejects.toThrow('unavailable in this session');
    const childFrame = { url: frame.url };
    await expect(apis.handleFrameEvent({ sender, senderFrame: childFrame }, 'tabs.query', [{}]))
      .rejects.toThrow('main frame');
    const htmlFrame = { url: 'https://example.com/' };
    await expect(apis.handleFrameEvent({
      sender: { session, mainFrame: htmlFrame, getURL: () => htmlFrame.url }, senderFrame: htmlFrame,
    }, 'tabs.query', [{}])).rejects.toThrow('Invalid extension context');
    const otherFrame = { url: `chrome-extension://${otherId}/popup.html` };
    await expect(apis.handleFrameEvent({
      sender: { session, mainFrame: otherFrame, getURL: () => otherFrame.url }, senderFrame: otherFrame,
    }, 'tabs.query', [{}])).rejects.toThrow('not installed or enabled');

    const privateBrowser = fakeBrowser(session, { incognito: true });
    apis.options.browserForSender = () => privateBrowser;
    const tabs = await apis.handleFrameEvent({ sender, senderFrame: frame }, 'tabs.query', [{ active: true }]) as ChromeTab[];
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ windowId: expect.any(Number), incognito: false });

    const persisted = setup({ persistent: false });
    const privateFrame = { url: `chrome-extension://${id}/popup.html` };
    await expect(persisted.apis.handleFrameEvent({
      sender: { session: persisted.session, mainFrame: privateFrame, getURL: () => privateFrame.url }, senderFrame: privateFrame,
    }, 'tabs.query', [{}])).rejects.toThrow('unavailable in this session');
  });

  it('attaches extension service worker IPC only for persistent regular-session extension scopes', async () => {
    const serviceWorkers = Object.assign(new EventEmitter(), {
      getAllRunning: () => ({ 7: { versionId: 7, scope: `chrome-extension://${id}/` } }),
      getWorkerFromVersionID: vi.fn((versionId: number) => versionId === 7 ? worker : undefined),
    });
    const worker = {
      scope: `chrome-extension://${id}/`, scriptURL: `chrome-extension://${id}/sw.js`,
      ipc: { handle: vi.fn() }, send: vi.fn(),
    };
    const ext = extension();
    const session = { isPersistent: () => true, serviceWorkers } as unknown as Session;
    const browser = fakeBrowser(session);
    const apis = new ExtensionApis({
      session,
      getExtension: extensionId => extensionId === id ? ext : undefined,
      extensionIds: () => [id],
      windows: () => [browser],
      refresh: vi.fn(),
      broadcast: vi.fn(),
    });
    expect(worker.ipc.handle).toHaveBeenCalledWith(EXTENSION_API_CHANNEL, expect.any(Function));
    const handler = worker.ipc.handle.mock.calls[0][1] as (event: unknown, method: unknown, args: unknown) => Promise<unknown>;
    await expect(handler({ session }, 'tabs.query', [{}])).resolves.toEqual([expect.objectContaining({ url: 'https://example.com/' })]);
    const otherSession = { isPersistent: () => true };
    await expect(handler({ session: otherSession }, 'tabs.query', [{}])).rejects.toThrow('unavailable in this session');
    const privateSession = { isPersistent: () => false };
    await expect(handler({ session: privateSession }, 'tabs.query', [{}])).rejects.toThrow('unavailable in this session');
    apis.dispose();
  });

  it('supports Cookie-Editor style null fields, case-variant sameSite, hostOnly, cookie stores, permissions, and setPopup', async () => {
    const set = vi.fn().mockResolvedValue(undefined);
    const get = vi.fn().mockResolvedValue([{ name: 'sid', value: 'abc', domain: 'example.com', path: '/', secure: true, httpOnly: true }]);
    const session = { isPersistent: () => true, cookies: { get, set, remove: vi.fn() } } as unknown as Session;
    const browser = fakeBrowser(session);
    const ext = {
      id,
      name: 'Cookie-Editor',
      version: '1.13.0',
      url: `chrome-extension://${id}/`,
      path: '/tmp/cookie-editor',
      manifest: {
        manifest_version: 3,
        name: 'Cookie-Editor',
        permissions: ['cookies', 'tabs', 'storage'],
        optional_host_permissions: ['<all_urls>'],
      },
    } as unknown as Extension;
    const apis = new ExtensionApis({
      session,
      getExtension: extensionId => extensionId === id ? ext : undefined,
      extensionIds: () => [id],
      windows: () => [browser],
      refresh: vi.fn(),
      broadcast: vi.fn(),
    });
    const caller = { session, extensionId: id, browser };
    await expect(apis.handle(caller, 'cookies.set', [{
      url: 'https://example.com/',
      name: 'sid',
      value: 'abc',
      domain: 'example.com',
      hostOnly: true,
      path: null,
      secure: true,
      httpOnly: null,
      expirationDate: null,
      sameSite: 'None',
    }])).resolves.toMatchObject({ name: 'sid', value: 'abc' });
    expect(set).toHaveBeenCalledWith({
      url: 'https://example.com/',
      name: 'sid',
      value: 'abc',
      secure: true,
      sameSite: 'no_restriction',
    });
    await expect(apis.handle(caller, 'cookies.getAllCookieStores', [])).resolves.toEqual([
      expect.objectContaining({ id: '0' }),
    ]);
    await expect(apis.handle(caller, 'permissions.contains', [{ permissions: ['cookies'], origins: ['https://example.com/*'] }])).resolves.toBe(true);
    await expect(apis.handle(caller, 'permissions.contains', [{ permissions: ['nativeMessaging'] }])).resolves.toBe(false);
    await expect(apis.handle(caller, 'permissions.getAll', [])).resolves.toEqual({
      permissions: ['cookies', 'tabs', 'storage'],
      origins: ['<all_urls>'],
    });
    await expect(apis.handle(caller, 'action.setPopup', [{ popup: 'popup.html' }])).resolves.toBeUndefined();
    apis.dispose();
  });
});

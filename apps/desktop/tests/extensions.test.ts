import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { BrowserWindow, dialog, type Extension, type Session } from 'electron';
import { ExtensionManager, extensionPage, inspectFolder } from '../src/main/extensions';
import type { Browser } from '../src/main/browser-window';
import { Storage } from '../src/main/storage';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const dialog = { showOpenDialog: vi.fn(), showMessageBox: vi.fn() };
  class MockBrowserWindow extends EventEmitter {
    static instances: MockBrowserWindow[] = [];
    options: Record<string, unknown>;
    destroyed = false;
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn() };
    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
      MockBrowserWindow.instances.push(this);
    }
    isDestroyed = () => this.destroyed;
    loadURL = vi.fn(async () => undefined);
    close = vi.fn(() => { this.destroyed = true; this.emit('closed'); });
    destroy = vi.fn(() => { this.destroyed = true; this.emit('closed'); });
  }
  return { BrowserWindow: MockBrowserWindow, dialog };
});
const manifest = {
  manifest_version: 3, name: 'Example', version: '1.0', permissions: ['storage'],
  content_scripts: [{ matches: ['https://example.org/*'], js: ['example.js'] }],
  action: { default_popup: 'popup.html' }, options_page: 'https://other.example/',
};
const id = 'a'.repeat(32);
const ext = { id, name: manifest.name, version: manifest.version, manifest, url: 'chrome-extension://' + id + '/' } as Extension;
let folder: string;
let store: Storage;
let loaded: Extension | null;
const api = {
  getExtension: () => loaded,
  loadExtension: vi.fn(async () => loaded = ext),
  removeExtension: vi.fn(() => { loaded = null; }),
};
function session(persistent = true) {
  return { isPersistent: () => persistent, extensions: api } as unknown as Session;
}
function manager(profile = store, persistent = true, windows: Browser[] = [], owner?: BrowserWindow) {
  return new ExtensionManager(session(persistent), profile,
    owner ?? { isDestroyed: () => false } as BrowserWindow, vi.fn(), () => windows);
}
function popupInstances() {
  return (BrowserWindow as unknown as { instances: Array<Record<string, any>> }).instances;
}
function testBrowser(ses: Session, owner: BrowserWindow, options: { tabs?: boolean } = {}) {
  const rows = options.tabs === false ? [] : [{ id: 1, url: 'https://example.com/', title: 'Example', icon: '', loading: false, audible: false, muted: false, sleeping: false }];
  return {
    incognito: false, session: ses, win: owner,
    tabs: {
      active: 1,
      tabs: new Map(rows.map(row => [row.id, { pinned: false }])),
      list: () => rows.map(row => ({
        ...row, error: '', back: false, forward: false, blocked: 0,
      })),
    },
  } as unknown as Browser;
}

beforeEach(() => {
  vi.clearAllMocks();
  loaded = null;
  popupInstances().length = 0;
  folder = mkdtempSync(join(tmpdir(), 'nyx-ext-'));
  store = new Storage(folder);
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest));
  vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [folder] });
  vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it('reviews API permissions and site access and honors cancellation', async () => {
  expect((await inspectFolder(folder)).permissions).toEqual(['storage', 'https://example.org/*']);
  vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false });
  await manager().run('install', '');
  expect(api.loadExtension).not.toHaveBeenCalled();
});

it('loads once, denies file access, persists and disables without deleting source files', async () => {
  const m = manager();
  await m.run('install', '');
  await m.run('install', '');
  expect(api.loadExtension).toHaveBeenCalledOnce();
  expect(api.loadExtension).toHaveBeenCalledWith(expect.any(String), { allowFileAccess: false });
  loaded = null;
  const restored = manager(new Storage(folder));
  await restored.restore();
  expect(restored.state().entries[0].enabled).toBe(true);
  await restored.run('disable', id);
  expect(new Storage(folder).extensions[0].enabled).toBe(false);
  await restored.run('remove', id);
  expect(new Storage(folder).extensions).toEqual([]);
  expect((await inspectFolder(folder)).name).toBe('Example');
});

it('keeps changed manifests disabled until approved again', async () => {
  await manager().run('install', '');
  loaded = null;
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ ...manifest, permissions: ['tabs'] }));
  const restored = manager(new Storage(folder));
  await restored.restore();
  expect(restored.state().entries[0].error).toContain('changed');
  expect(api.loadExtension).toHaveBeenCalledOnce();
});

it('does not open a folder picker or load extensions in a private session', async () => {
  const m = manager(store, false);
  await m.run('install', '');
  expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  expect(api.loadExtension).not.toHaveBeenCalled();
});

it('restricts options and popups to the extension origin', () => {
  expect(extensionPage(ext, 'popup')).toBe(ext.url + 'popup.html');
  expect(extensionPage(ext, 'options')).toBeUndefined();
});

it('treats cookies as a supported permission while warning on remaining unsupported APIs', async () => {
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
    ...manifest, permissions: ['cookies', 'tabs', 'sidePanel', 'nativeMessaging', 'identity'],
  }));
  const info = await inspectFolder(folder);
  expect(info.permissions).toEqual([
    'cookies', 'tabs', 'sidePanel', 'nativeMessaging', 'identity', 'https://example.org/*',
  ]);
  expect(info.unsupported).toEqual(['sidePanel', 'nativeMessaging', 'identity']);
});

it('reports live action state, loads safe icons, and exposes toolbar actions only for regular sessions', async () => {
  const actionManifest = {
    ...manifest,
    action: { default_popup: 'popup.html', default_title: 'Demo action', default_icon: { 16: 'icon.png', 32: 'icon32.png' } },
  };
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(actionManifest));
  writeFileSync(join(folder, 'icon32.png'), Buffer.from([1, 2, 3, 4]));
  const localExt = { ...ext, manifest: actionManifest, path: folder } as Extension;
  loaded = localExt;
  store.extensions.push({
    id, directory: folder, digest: '0'.repeat(64), key: '', name: 'Example', version: '1.0', enabled: true,
  });
  const ses = session();
  const owner = { isDestroyed: () => false, isFocused: () => true } as unknown as BrowserWindow;
  const browser = testBrowser(ses, owner);
  const refresh = vi.fn();
  const m = new ExtensionManager(ses, store, owner, refresh, () => [browser]);
  const expectedIcon = 'data:image/png;base64,' + Buffer.from([1, 2, 3, 4]).toString('base64');

  expect(m.state().entries[0].action).toEqual({
    title: 'Demo action', badgeText: '', badgeColor: '#8b96ff', icon: expectedIcon,
  });
  expect(m.actionsForBrowser(browser)).toEqual([{
    id, name: 'Example', title: 'Demo action', badgeText: '', badgeColor: '#8b96ff', popup: true, icon: expectedIcon,
  }]);
  expect(manager(store, false).actionsForBrowser(browser)).toEqual([]);

  await m.apis.handle({ session: ses, extensionId: id, browser }, 'action.setBadgeText', [{ text: '7' }]);
  await m.apis.handle({ session: ses, extensionId: id, browser }, 'action.setBadgeBackgroundColor', [{ color: [10, 20, 30] }]);
  await m.apis.handle({ session: ses, extensionId: id, browser }, 'action.setTitle', [{ title: 'Updated title' }]);
  expect(refresh).toHaveBeenCalled();
  expect(m.state().entries[0].action).toEqual({
    title: 'Updated title', badgeText: '7', badgeColor: '#0a141e', icon: expectedIcon,
  });
  expect(m.actionsForBrowser(browser)[0]).toMatchObject({ title: 'Updated title', badgeText: '7', badgeColor: '#0a141e' });

  loaded = null;
  expect(m.actionsForBrowser(browser)).toEqual([]);
});

it('does not read action icons outside the extension folder and falls back to the extension initial', async () => {
  const secret = join(dirname(folder), basename(folder) + '-outside.png');
  writeFileSync(secret, Buffer.from([9, 9, 9]));
  try {
    const actionManifest = { ...manifest, action: { default_title: 'Escape', default_icon: '../' + basename(secret) } };
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(actionManifest));
    loaded = { ...ext, manifest: actionManifest, path: folder } as Extension;
    store.extensions.push({
      id, directory: folder, digest: '0'.repeat(64), key: '', name: 'Example', version: '1.0', enabled: true,
    });
    const entry = manager().state().entries[0];
    expect(entry.action).toEqual({ title: 'Escape', badgeText: '', badgeColor: '#8b96ff' });
  } finally { rmSync(secret, { force: true }); }
});

it('anchors extension popups below the toolbar button and closes them on blur or repeat click', async () => {
  loaded = { ...ext, path: folder } as Extension;
  store.extensions.push({
    id, directory: folder, digest: '0'.repeat(64), key: '', name: 'Example', version: '1.0', enabled: true,
  });
  const ses = session();
  const owner = {
    isDestroyed: () => false, isFocused: () => true,
    getContentBounds: () => ({ x: 100, y: 50, width: 1000, height: 800 }),
  } as unknown as BrowserWindow;
  const browser = testBrowser(ses, owner);
  const m = new ExtensionManager(ses, store, owner, vi.fn(), () => [browser]);
  popupInstances().length = 0;
  const anchor = { x: 800, y: 44, width: 34, height: 34 };

  await m.clickAction(id, owner, anchor);
  expect(popupInstances()).toHaveLength(1);
  const popup = popupInstances()[0];
  // 800 + 17 - 220 = 597 relative to window x=100, clamped to right edge 100+1000-440=660.
  expect(popup.options).toMatchObject({
    parent: owner, width: 440, height: 600, x: 660, y: 132, autoHideMenuBar: true,
  });
  expect(popup.options.webPreferences).toMatchObject({
    session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
  });
  expect(popup.loadURL).toHaveBeenCalledWith(ext.url + 'popup.html');

  await m.clickAction(id, owner, anchor);
  expect(popup.close).toHaveBeenCalledTimes(1);
  expect(popupInstances()).toHaveLength(1);

  vi.useFakeTimers();
  try {
    await m.clickAction(id, owner, anchor);
    expect(popupInstances()).toHaveLength(2);
    const second = popupInstances()[1];
    vi.advanceTimersByTime(400);
    second.emit('blur');
    vi.advanceTimersByTime(300);
    expect(second.close).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('dispatches action.onClicked with the active tab when the extension has no popup', async () => {
  const actionManifest = { ...manifest, action: { default_title: 'Click me' } };
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(actionManifest));
  loaded = { ...ext, manifest: actionManifest, path: folder } as Extension;
  store.extensions.push({
    id, directory: folder, digest: '0'.repeat(64), key: '', name: 'Example', version: '1.0', enabled: true,
  });
  const ses = session();
  const owner = { isDestroyed: () => false, isFocused: () => true, getContentBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }) } as unknown as BrowserWindow;
  const browser = testBrowser(ses, owner);
  const m = new ExtensionManager(ses, store, owner, vi.fn(), () => [browser]);
  const emit = vi.spyOn(m.apis, 'emit').mockImplementation(() => {});
  await m.clickAction(id, owner);
  expect(popupInstances()).toHaveLength(0);
  expect(emit).toHaveBeenCalledWith(id, 'action.onClicked', [expect.objectContaining({
    id: 1, windowId: 1, active: true, url: 'https://example.com/', title: 'Example',
  })]);
});

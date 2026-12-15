import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dialog, type Extension, type BrowserWindow, type Session } from 'electron';
import { ExtensionManager, extensionPage, inspectFolder } from '../src/main/extensions';
import { Storage } from '../src/main/storage';

vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() } }));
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
function manager(profile = store, persistent = true) {
  return new ExtensionManager({ isPersistent: () => persistent, extensions: api } as unknown as Session,
    profile,
    { isDestroyed: () => false } as BrowserWindow, vi.fn());
}

beforeEach(() => {
  vi.clearAllMocks();
  loaded = null;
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

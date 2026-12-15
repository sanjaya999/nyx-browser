import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, dialog, shell } from 'electron';
import { download, pickUpdate, Updater } from '../src/main/updates';
import { Storage } from '../src/main/storage';

const paths = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({
  app: { getVersion: () => '0.3.0', getPath: () => paths.dir, quit: vi.fn() },
  dialog: { showMessageBox: vi.fn().mockResolvedValue({ response: 1 }) },
  shell: { openPath: vi.fn().mockResolvedValue(''), showItemInFolder: vi.fn() },
}));
const body = 'test installer';
const release = {
  tag_name: 'v0.10.0', draft: false, prerelease: false,
  assets: ['nyx-browser-0.10.0-amd64.deb', 'Nyx-Browser-Setup-0.10.0-x64.exe',
    'Nyx-Browser-Portable-0.10.0-x64.exe', 'nyx-browser-0.10.0-x86_64.AppImage'].map(name => ({
      name, size: body.length, state: 'uploaded', digest: 'sha256:' + createHash('sha256').update(body).digest('hex'),
      browser_download_url: 'https://github.com/sanjaya999/nyx-browser/releases/download/v0.10.0/' + name,
    })),
};
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  if (paths.dir) await rm(paths.dir, { recursive: true, force: true });
  paths.dir = '';
});

it('matches the installed format and compares numeric stable versions', () => {
  for (const [i, format] of (['deb', 'setup', 'portable', 'AppImage'] as const).entries())
    expect(pickUpdate(release, '0.9.9', format)?.name).toBe(release.assets[i].name);
  for (const current of ['0.10.0', '0.10.1', '1.0.0']) expect(pickUpdate(release, current, 'deb')).toBeUndefined();
  for (const change of [{ draft: true }, { prerelease: true }, { tag_name: 'v1.0.0-rc' }, { assets: [] }])
    expect(() => pickUpdate({ ...release, ...change }, '0.3.0', 'deb')).toThrow();
  for (const change of [{ browser_download_url: 'https://example.org/file' }, { digest: null }, { size: 2 ** 32 }])
    expect(() => pickUpdate({ ...release, assets: [{ ...release.assets[0], ...change }] }, '0.3.0', 'deb')).toThrow();
});

it('rejects corrupt, oversized, truncated or redirected files and removes partial downloads', async () => {
  paths.dir = await mkdtemp(join(tmpdir(), 'nyx-test-'));
  const asset = pickUpdate(release, '0.3.0', 'deb')!;
  for (const res of [new Response(body.toUpperCase()), new Response(body + '!'), new Response(''),
    Response.redirect('https://example.org/')]) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res));
    await expect(download(asset, paths.dir, vi.fn())).rejects.toThrow();
    expect(await readdir(paths.dir)).toEqual([]);
  }
});

it.each([true, false])('requires consent and rechecks the file on disk, tampering = %s', async tamper => {
  paths.dir = await mkdtemp(join(tmpdir(), 'nyx-test-'));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(release))
    .mockResolvedValueOnce(Response.redirect('https://release-assets.githubusercontent.com/file'))
    .mockResolvedValueOnce(new Response(body)));
  const u = new Updater(new Storage(), vi.fn());
  await u.run('check');
  expect(u.state.status).toBe('available');
  await u.run('download');
  expect(u.state.status).toBe('ready');
  const dir = join(paths.dir, (await readdir(paths.dir))[0]);
  const file = join(dir, (await readdir(dir))[0]);
  expect(await readFile(file, 'utf8')).toEqual(body);
  const owner = { isDestroyed: () => false } as Electron.BrowserWindow;
  vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false });
  await u.run('install', owner);
  expect(shell.openPath).not.toHaveBeenCalled();
  if (tamper) await writeFile(file, body.toUpperCase());
  await u.run('install', owner);
  expect(shell.openPath).toHaveBeenCalledTimes(tamper ? 0 : 1);
  expect(app.quit).toHaveBeenCalledTimes(tamper ? 0 : 1);
});

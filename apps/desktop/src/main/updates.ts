import { app, dialog, shell, type BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Storage } from './storage';

const repo = 'sanjaya999/nyx-browser';
type Format = 'setup' | 'deb' | 'portable' | 'AppImage';
interface Asset { version: string; name: string; url: string; digest: string; size: number }

function parts(version: string) {
  if (!/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/.test(version)) throw Error();
  return version.split('.').map(Number);
}

export function pickUpdate(data: any, current: string, format: Format): Asset | undefined {
  if (data?.draft !== false || data.prerelease !== false || !data.tag_name?.startsWith('v')) throw Error();
  const version = data.tag_name.slice(1);
  const old = parts(current);
  const delta = parts(version).map((n, i) => n - old[i]).find(n => n !== 0);
  if (!delta || delta < 0) return;
  const name = {
    setup: `Nyx-Browser-Setup-${version}-x64.exe`,
    portable: `Nyx-Browser-Portable-${version}-x64.exe`,
    deb: `nyx-browser-${version}-amd64.deb`,
    AppImage: `nyx-browser-${version}-x86_64.AppImage`,
  }[format];
  const url = `https://github.com/${repo}/releases/download/v${version}/${name}`;
  const asset = data.assets.find((a: any) => a.name === name);
  if (asset?.state !== 'uploaded' || asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 512 * 1024 * 1024 ||
      typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw Error();
  return { version, name, url, size: asset.size, digest: asset.digest };
}

async function verify(file: string, asset: Asset) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    size += chunk.length;
    if (size > asset.size) throw Error();
    hash.update(chunk);
  }
  if (size !== asset.size || 'sha256:' + hash.digest('hex') !== asset.digest) throw Error();
}

export async function download(asset: Asset, directory: string, progress: (n: number) => void) {
  const signal = AbortSignal.timeout(600_000);
  let response = await fetch(asset.url, { redirect: 'manual', signal });
  if (response.status === 302) {
    const target = new URL(response.headers.get('location') || '');
    if (target.origin !== 'https://release-assets.githubusercontent.com') throw Error();
    response = await fetch(target, { redirect: 'error', signal });
  }
  if (response.status !== 200 || !response.body) throw Error();
  const dir = await mkdtemp(join(directory, 'Nyx-'));
  const file = join(dir, asset.name);
  try {
    let received = 0;
    await pipeline(response.body, async function* (source) {
      for await (const chunk of source) {
        received += chunk.length;
        if (received > asset.size) throw Error();
        progress(Math.floor(received * 100 / asset.size));
        yield chunk;
      }
    }, createWriteStream(file + '.part', { flags: 'wx', mode: 0o600 }));
    await verify(file + '.part', asset);
    if (file.endsWith('.AppImage')) await chmod(file + '.part', 0o700);
    await rename(file + '.part', file);
    return file;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export class Updater {
  private asset?: Asset;
  private file?: string;
  private busy = false;
  private format: Format = process.platform === 'win32'
    ? process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'setup'
    : process.env.APPIMAGE ? 'AppImage' : 'deb';
  readonly state: UpdatePanel;

  constructor(private profile: Storage, private refresh: () => void) {
    this.state = { current: app.getVersion(), automatic: profile.settings.autoUpdate,
      portable: ['portable', 'AppImage'].includes(this.format), status: 'idle', message: '' };
  }

  start() {
    if (!app.isPackaged) return;
    const check = () => {
      if (this.state.automatic && !this.file) void this.run('check');
    };
    const first = setTimeout(check, 15_000).unref();
    const daily = setInterval(check, 86_400_000).unref();
    app.once('will-quit', () => { clearTimeout(first); clearInterval(daily); });
  }

  automatic(enabled: boolean) {
    this.state.automatic = this.profile.settings.autoUpdate = enabled;
    this.profile.save();
    this.refresh();
  }

  private show(status: UpdatePanel['status'], message: string) {
    Object.assign(this.state, { status, message });
    this.refresh();
  }

  async run(action: UpdateAction, owner?: BrowserWindow) {
    if (this.busy) return;
    this.busy = true;
    try {
      if (action === 'check') {
        this.show('busy', 'Checking GitHub for stable releases…');
        const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
          redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'Nyx-Browser' },
        });
        if (!res.ok) throw Error();
        this.asset = pickUpdate(await res.json(), this.state.current, this.format);
        this.file = undefined;
        if (this.asset) this.show('available', 'Nyx ' + this.asset.version + ' is available.');
        else this.show('idle', 'Nyx is up to date.');
      } else if (action === 'download' && this.asset && this.state.status === 'available') {
        this.show('busy', 'Starting download…');
        let percent = -1;
        this.file = await download(this.asset, app.getPath('downloads'), n => {
          if (n === percent) return;
          percent = n;
          this.show('busy', 'Downloading… ' + percent + '%');
        });
        this.show('ready', this.asset.name + ' verified. ' + (this.state.portable
          ? 'Close Nyx and replace your old copy with this file.' : 'Save your work before installing.'));
      } else if (action === 'install' && owner && this.file && this.asset && this.state.status === 'ready') {
        if (this.state.portable) { shell.showItemInFolder(this.file); return; }
        const { response } = await dialog.showMessageBox(owner, {
          type: 'question', message: 'Open the Nyx ' + this.asset.version + ' installer?',
          detail: 'Nyx will quit. Follow the system prompts to finish installation.\n' + this.file,
          buttons: ['Cancel', 'Install and quit'], defaultId: 0, cancelId: 0,
        });
        if (response !== 1 || owner.isDestroyed()) return;
        this.show('busy', 'Verifying installer…');
        await verify(this.file, this.asset);
        if (await shell.openPath(this.file)) {
          shell.showItemInFolder(this.file);
          this.show('ready', 'Open the verified file with your system package installer.');
        } else app.quit();
      }
    } catch {
      this.file = undefined;
      this.asset = undefined;
      this.show('idle', action === 'check' ? 'Could not check for updates. Try again later.'
        : 'Could not download, verify or open the update. Check again to retry.');
    } finally { this.busy = false; }
  }
}

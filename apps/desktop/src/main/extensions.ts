import { fetchCrx, isNewer, removeManaged, stageCrx } from './web-store';
import { app, BrowserWindow, dialog, type Extension, type Session } from 'electron';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Storage, SavedExtension } from './storage';

export async function inspectFolder(folder: string) {
  const directory = await realpath(folder);
  const file = join(directory, 'manifest.json');
  const info = await stat(file);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('Invalid manifest');
  const raw = await readFile(file);
  const manifest = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
  if (![2, 3].includes(manifest?.manifest_version) || typeof manifest.name !== 'string' ||
      typeof manifest.version !== 'string' || !manifest.name.trim()) throw new Error('Invalid manifest');
  const permissions = new Set<string>();
  const add = (items: unknown) => {
    if (items === undefined) return;
    if (!Array.isArray(items)) throw new Error('Invalid permissions');
    for (const item of items) {
      if (typeof item !== 'string' || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(item)) throw new Error('Invalid permission');
      permissions.add(item);
    }
  };
  add(manifest.permissions);
  add(manifest.host_permissions);
  add(manifest.optional_permissions);
  add(manifest.optional_host_permissions);
  for (const script of manifest.content_scripts ?? []) add(script.matches);
  const digest = createHash('sha256').update(raw).digest('hex');
  const key = typeof manifest.key === 'string' ? createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex') : '';
  const name = manifest.name.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 120);
  if (!/^\d{1,5}(\.\d{1,5}){0,3}$/.test(manifest.version)) throw Error('Invalid version');
  const unsupported = [...permissions].filter(p => ['cookies', 'sidePanel', 'nativeMessaging', 'identity'].includes(p));
  return { directory, digest, key, name, permissions: [...permissions], version: manifest.version as string, unsupported };
}

function compatibility(unsupported?: string[]) {
  return unsupported?.length ? 'Unsupported APIs in Nyx: ' + unsupported.join(', ') + '. This extension may not work.\n\n' : '';
}

export function extensionPage(extension: Extension, kind: 'popup' | 'options') {
  const m = extension.manifest;
  const path = kind === 'popup' ? (m.action ?? m.browser_action)?.default_popup :
    (m.options_ui?.page ?? m.options_page);
  if (typeof path !== 'string' || !path) return;
  try {
    const url = new URL(path, extension.url);
    if (url.protocol === 'chrome-extension:' && url.host === extension.id && !url.username && !url.password) return url.href;
  } catch { /* Ignore invalid or external entries. */ }
}

export class ExtensionManager {
  private busy = false;
  private notice = '';
  private failures = new Map<string, string>();
  private pages = new Map<string, BrowserWindow>();
  constructor(private session: Session, private profile: Storage, private owner: BrowserWindow,
    private refresh: () => void) {}

  private timers: NodeJS.Timeout[] = [];
  private disposed = false;

  startUpdates() {
    const check = async () => {
      for (const entry of [...this.profile.extensions]) {
        if (this.disposed || !this.profile.settings.extensionUpdates || this.busy) return;
        if (entry.source !== 'store' || !entry.enabled || !this.session.extensions.getExtension(entry.id)) continue;
        await this.upgrade(entry, true);
      }
    };
    this.timers.push(setTimeout(check, 60_000).unref(), setInterval(check, 86_400_000).unref());
  }

  dispose() {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
  }

  private get root() { return join(app.getPath('userData'), 'NyxExtensions'); }

  private async upgrade(previous: SavedExtension, automatic: boolean) {
    if (automatic) this.busy = true;
    try {
      const data = await fetchCrx(previous.id, previous.version);
      if (!data) {
        if (!automatic) this.notice = 'Already up to date.';
        return;
      }
      await this.installPackage(data, previous.id, previous, automatic);
    } catch {
      if (!automatic) this.notice = 'Could not verify the update. Try again later.';
    } finally {
      if (automatic) this.busy = false;
      this.refresh();
    }
  }

  private async installPackage(data: Buffer, storeId?: string, previous?: SavedExtension, automatic = false) {
    const stage = await stageCrx(data, this.root, storeId);
    let keep = false;
    try {
      if (this.disposed || this.owner.isDestroyed()) return;
      if (this.profile.extensions.some(e => e !== previous && e.id === stage.id)) {
        this.notice = 'Already installed. Manage the extension below.';
        return;
      }
      const info = await inspectFolder(stage.directory);
      if (previous && !isNewer(info.version, previous.version)) {
        if (!automatic) this.notice = 'Already up to date.';
        return;
      }
      if (previous && previous.key !== info.key) throw Error('Signing key changed');
      if (automatic && previous) {
        const old = await inspectFolder(previous.directory);
        if (old.digest !== previous.digest || info.permissions.some(p => !old.permissions.includes(p))) {
          this.failures.set(previous.id, 'Update needs review. Choose Check for update to review permissions.');
          return;
        }
        if (!this.profile.settings.extensionUpdates) return;
      } else {
        const review = await dialog.showMessageBox(this.owner, {
          type: 'warning', title: 'Review extension',
          message: (previous ? 'Update ' : 'Add ') + info.name + ' ' + info.version + '?',
          detail: (storeId ? 'Verified Chrome Web Store package' : 'Local CRX signed by its developer. Store origin unverified.') +
            '\nID ' + stage.id + '\n\n' + compatibility(info.unsupported) +
            'Extensions can read and change data on sites they access. Only install extensions you trust.\n\n' +
            'Requested permissions and site access (including optional)\n' + (info.permissions.join(', ') || 'None declared'),
          buttons: ['Cancel', previous ? 'Update extension' : 'Add extension'], defaultId: 0, cancelId: 0,
        });
        if (review.response !== 1) return;
      }
      if (this.disposed || this.owner.isDestroyed() || (await inspectFolder(stage.directory)).digest !== info.digest) return;
      const api = this.session.extensions;
      const oldDirectory = previous?.directory;
      const wasEnabled = !!previous && !!api.getExtension(stage.id);
      if (wasEnabled) {
        this.pages.get(stage.id)?.destroy();
        api.removeExtension(stage.id);
      }
      const snapshot = this.profile.extensions;
      try {
        const ext = await this.load(stage.directory, stage.id);
        const saved: SavedExtension = { id: stage.id, directory: stage.directory, key: info.key, digest: info.digest,
          name: ext.name, version: ext.version, enabled: true, source: storeId ? 'store' : 'crx', unsupported: info.unsupported };
        this.profile.extensions = previous ? snapshot.map(e => e === previous ? saved : e) : [...snapshot, saved];
        this.profile.save();
        keep = true;
      } catch (error) {
        this.profile.extensions = snapshot;
        if (api.getExtension(stage.id)) api.removeExtension(stage.id);
        if (wasEnabled && previous && (await inspectFolder(previous.directory)).digest === previous.digest)
          await this.load(previous.directory, stage.id);
        throw error;
      }
      this.failures.delete(stage.id);
      this.notice = (previous ? 'Updated. ' : 'Added. ') + 'Reload open tabs to apply changes.';
      if (oldDirectory) await removeManaged(this.root, oldDirectory, stage.id).catch(() => {});
    } finally {
      if (!keep) await removeManaged(this.root, stage.directory, stage.id);
    }
  }

  replaceOwner(closed: BrowserWindow, next: BrowserWindow) {
    if (this.owner === closed) this.owner = next;
  }

  state(): ExtensionPanel {
    const entries = this.profile.extensions.map(({ id, name, version, source, unsupported }) => {
      const ext = this.session.extensions.getExtension(id);
      return { id, name, version, source, enabled: !!ext, error: this.failures.get(id) || compatibility(unsupported),
        popup: !!ext && !!extensionPage(ext, 'popup'), options: !!ext && !!extensionPage(ext, 'options') };
    });
    return { entries, automatic: this.profile.settings.extensionUpdates, busy: this.busy, notice: this.notice };
  }

  async restore() {
    if (!this.session.isPersistent() || !this.profile.extensions.length) return;
    this.busy = true;
    try {
      for (const entry of this.profile.extensions) {
        if (!entry.enabled || this.owner.isDestroyed() || this.session.extensions.getExtension(entry.id)) continue;
        try {
          const current = await inspectFolder(entry.directory);
          if (current.digest !== entry.digest || current.directory !== entry.directory) throw new Error();
          await this.load(entry.directory, entry.id);
        } catch {
          this.failures.set(entry.id, 'Folder missing, changed or incompatible. Review before enabling.');
        }
      }
    } finally { this.busy = false; this.refresh(); }
  }

  private async load(directory: string, expected?: string) {
    const api = this.session.extensions;
    const ext = await api.loadExtension(directory, { allowFileAccess: false });
    if ((expected && expected !== ext.id) || this.owner.isDestroyed()) {
      api.removeExtension(ext.id);
      throw new Error('Extension changed');
    }
    return ext;
  }

  private async approve(folder: string, previous?: SavedExtension) {
    const info = await inspectFolder(folder);
    if (this.profile.extensions.some(e => e !== previous &&
      (e.directory === info.directory || (info.key && info.key === e.key)))) {
      this.notice = 'This extension is already installed.';
      return;
    }
    if (previous && previous.key !== info.key) {
      this.notice = 'Extension identity changed. Remove it and review the new folder separately.';
      return;
    }
    const review = await dialog.showMessageBox(this.owner, {
      type: 'warning', message: 'Load ' + info.name + '?', title: 'Review extension',
      detail: compatibility(info.unsupported) + 'Only load folders you trust. Extensions can read or change sites you visit. Code runs from this folder and can change outside Nyx.\n\n' +
        info.directory + '\n\nRequested permissions and site access (including optional)\n' +
        (info.permissions.join(', ') || 'None declared'),
      buttons: ['Cancel', 'Load extension'], defaultId: 0, cancelId: 0,
    });
    if (review.response !== 1 || this.owner.isDestroyed()) return;
    if ((await inspectFolder(info.directory)).digest !== info.digest) throw new Error('Manifest changed');
    const ext = await this.load(info.directory, previous?.id);
    const entry: SavedExtension = { id: ext.id, name: ext.name, version: ext.version, directory: info.directory,
      digest: info.digest, key: info.key, enabled: true, unsupported: info.unsupported };
    if (previous) Object.assign(previous, entry);
    else this.profile.extensions.push(entry);
    this.failures.delete(ext.id);
    this.profile.save();
    this.notice = 'Enabled. Reload open tabs to apply changes.';
  }

  private async openPage(id: string, kind: 'popup' | 'options') {
    const ext = this.session.extensions.getExtension(id);
    const target = ext && extensionPage(ext, kind);
    if (!target || !ext) return;
    this.pages.get(id)?.destroy();
    const popup = new BrowserWindow({ parent: this.owner, width: kind === 'popup' ? 440 : 820,
      height: 600, title: ext.name, autoHideMenuBar: true,
      webPreferences: { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    this.pages.set(id, popup);
    popup.once('closed', () => { if (this.pages.get(id) === popup) this.pages.delete(id); });
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', event => {
      if (!event.url.startsWith('chrome-extension://' + id + '/')) event.preventDefault();
    });
    popup.webContents.on('will-redirect', event => { if (event.isMainFrame) event.preventDefault(); });
    try { await popup.loadURL(target); } catch (error) { popup.destroy(); throw error; }
  }

  async run(action: ExtensionAction, id: string, owner = this.owner) {
    if (this.busy || !this.session.isPersistent() || owner.isDestroyed()) return;
    this.owner = owner;
    this.busy = true;
    this.notice = '';
    this.refresh();
    try {
      if (action === 'store') {
        const data = await fetchCrx(id);
        if (!data) throw Error('Missing package');
        await this.installPackage(data, id);
        return;
      }
      if (action === 'crx') {
        const choice = await dialog.showOpenDialog(this.owner, { title: 'Select signed CRX3 package',
          properties: ['openFile'], filters: [{ name: 'Chrome extension', extensions: ['crx'] }] });
        if (choice.canceled || !choice.filePaths[0]) return;
        const file = choice.filePaths[0];
        const details = await stat(file);
        if (!details.isFile() || details.size > 64 * 1024 * 1024) throw Error('Invalid package');
        await this.installPackage(await readFile(file));
        return;
      }
      if (action === 'install') {
        const choice = await dialog.showOpenDialog(this.owner, {
          title: 'Select the folder containing manifest.json', properties: ['openDirectory'],
        });
        if (!choice.canceled && choice.filePaths[0]) await this.approve(choice.filePaths[0]);
        return;
      }
      const entry = this.profile.extensions.find(e => e.id === id);
      if (!entry) return;
      const api = this.session.extensions;
      if (action === 'upgrade' && entry.source === 'store' && api.getExtension(id)) {
        await this.upgrade(entry, false);
        return;
      }
      if (action === 'popup' || action === 'options') return await this.openPage(id, action);
      if (action === 'enable') {
        if (api.getExtension(id)) return;
        if (entry.source) {
          const current = await inspectFolder(entry.directory);
          if (current.digest !== entry.digest || current.directory !== entry.directory) throw Error('Changed package');
          await this.load(entry.directory, id);
          entry.enabled = true;
          this.failures.delete(id);
          this.profile.save();
        } else await this.approve(entry.directory, entry);
        return;
      }
      if (action !== 'disable' && action !== 'remove') return;
      this.pages.get(id)?.destroy();
      if (api.getExtension(id)) api.removeExtension(id);
      entry.enabled = false;
      if (action === 'remove') this.profile.extensions = this.profile.extensions.filter(e => e !== entry);
      this.failures.delete(id);
      this.profile.save();
      if (action === 'remove' && entry.source) await removeManaged(this.root, entry.directory, id);
      this.notice = 'Reload open tabs to clear changes made by this extension.';
    } catch {
      this.notice = action === 'store' || action === 'crx'
        ? 'Could not download, verify or load the signed CRX3 package. Check your connection and extension compatibility.'
        : 'Could not load the extension. Check the unpacked folder, manifest and Electron compatibility.';
    } finally { this.busy = false; this.refresh(); }
  }
}

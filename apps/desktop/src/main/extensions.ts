import { fetchCrx, isNewer, removeManaged, stageCrx } from './web-store';
import { app, BrowserWindow, dialog, type Extension, type Session } from 'electron';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { Storage, SavedExtension } from './storage';
import type { Browser } from './browser-window';
import { CHROME_HEIGHT } from './tab-manager';
import { ExtensionApis, extensionActionDefinition, extensionHasAction, type ExtensionPopupAnchor } from './extension-apis';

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
  const unsupported = [...permissions].filter(p => ['sidePanel', 'nativeMessaging', 'identity'].includes(p));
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
  private pageOwners = new WeakMap<Electron.WebContents, Browser>();
  private icons = new Map<string, string | undefined>();
  readonly apis: ExtensionApis;
  constructor(private session: Session, private profile: Storage, private owner: BrowserWindow,
    private refresh: () => void, private browserWindows: () => Iterable<Browser> = () => [],
    private focusedBrowser?: () => Browser | undefined) {
    this.apis = new ExtensionApis({
      session,
      getExtension: id => this.loadedExtension(id),
      extensionIds: () => this.profile.extensions
        .filter(entry => entry.enabled && !!this.loadedExtension(entry.id))
        .map(entry => entry.id),
      windows: () => [...this.browserWindows()],
      focusedBrowser: () => this.focusedBrowser?.(),
      browserForSender: sender => this.pageOwners.get(sender as Electron.WebContents),
      refresh: () => this.refresh(),
    });
  }

  private loadedExtension(id: string): Extension | undefined {
    try { return this.session.extensions?.getExtension?.(id) ?? undefined; } catch { return undefined; }
  }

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
    this.timers = [];
    for (const page of [...this.pages.values()]) {
      try { if (!page.isDestroyed()) page.destroy(); } catch { /* Window was already closing. */ }
    }
    this.pages.clear();
    this.apis.dispose();
  }

  forgetBrowser(browser: Browser) {
    this.apis.forgetBrowser(browser);
  }

  private forgetExtension(id: string) {
    this.icons.delete(id);
    this.apis.forgetExtension(id);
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
        this.forgetExtension(stage.id);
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

  private actionIcon(extension: Extension): string | undefined {
    if (this.icons.has(extension.id)) return this.icons.get(extension.id);
    let icon: string | undefined;
    try {
      const root = realpathSync(extension.path);
      const action = extensionActionDefinition(extension);
      const candidates: string[] = [];
      const add = (value: unknown) => {
        if (typeof value === 'string') candidates.push(value);
        else if (value && typeof value === 'object' && !Array.isArray(value)) {
          const entries = Object.entries(value)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
            .map(([size, path]) => [Number(size), path] as const)
            .filter(([size]) => Number.isFinite(size))
            .sort((a, b) => Math.abs(a[0] - 32) - Math.abs(b[0] - 32));
          for (const [, path] of entries) candidates.push(path);
        }
      };
      add(action?.default_icon);
      add(extension.manifest?.icons);
      for (const candidate of candidates.slice(0, 8)) {
        if (!candidate || candidate.length > 1024 || isAbsolute(candidate) || candidate.includes('\0')) continue;
        const file = resolve(root, candidate);
        if (file !== root && !file.startsWith(root + sep)) continue;
        const real = realpathSync(file);
        if (!real.startsWith(root + sep)) continue;
        const match = /\.(png|jpe?g|webp|gif|ico|bmp)$/i.exec(real);
        if (!match) continue;
        const mime = match[1].toLowerCase() === 'jpg' || match[1].toLowerCase() === 'jpeg'
          ? 'image/jpeg' : 'image/' + match[1].toLowerCase();
        const data = readFileSync(real);
        if (!data.length || data.length > 256 * 1024) continue;
        icon = 'data:' + mime + ';base64,' + data.toString('base64');
        break;
      }
    } catch { /* Missing or unreadable icons fall back to an initial in the toolbar. */ }
    this.icons.set(extension.id, icon);
    return icon;
  }

  private actionInfo(id: string, extension: Extension, browser?: Browser): ExtensionActionInfo {
    const state = this.apis.actionState(id, extension, browser ? this.apis.activeTabId(browser) : undefined);
    const icon = this.actionIcon(extension);
    return {
      id, name: extension.name, title: state.title, badgeText: state.badgeText,
      badgeColor: state.badgeColor, popup: !!extensionPage(extension, 'popup'),
      ...(icon ? { icon } : {}),
    };
  }

  actionsForBrowser(browser: Browser): ExtensionActionInfo[] {
    if (!this.session.isPersistent?.()) return [];
    const actions: ExtensionActionInfo[] = [];
    for (const entry of this.profile.extensions) {
      if (!entry.enabled) continue;
      const ext = this.loadedExtension(entry.id);
      if (!ext || !extensionHasAction(ext)) continue;
      actions.push(this.actionInfo(entry.id, ext, browser));
    }
    return actions;
  }

  state(): ExtensionPanel {
    const entries = this.profile.extensions.map(({ id, name, version, source, unsupported, enabled }) => {
      const ext = enabled ? this.loadedExtension(id) : undefined;
      const action = ext && extensionHasAction(ext) ? this.actionInfo(id, ext) : undefined;
      return { id, name, version, source, enabled: !!ext, error: this.failures.get(id) || compatibility(unsupported),
        popup: !!ext && !!extensionPage(ext, 'popup'), options: !!ext && !!extensionPage(ext, 'options'),
        ...(action ? { action: { title: action.title, badgeText: action.badgeText, badgeColor: action.badgeColor,
          ...(action.icon ? { icon: action.icon } : {}) } } : {}) };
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
    this.icons.delete(ext.id);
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

  private browserForWindow(owner: BrowserWindow | undefined): Browser | undefined {
    if (!owner) return;
    const windows = [...this.browserWindows()];
    return windows.find(browser => browser.win === owner) ?? windows.find(browser => !browser.incognito) ?? windows[0];
  }

  private popupPosition(owner: BrowserWindow, anchor: ExtensionPopupAnchor | undefined, width: number, height: number) {
    let bounds: Electron.Rectangle | undefined;
    try { bounds = typeof owner.getContentBounds === 'function' ? owner.getContentBounds() : undefined; } catch { /* Use defaults. */ }
    const bx = Number.isFinite(bounds?.x) ? bounds!.x : 0;
    const by = Number.isFinite(bounds?.y) ? bounds!.y : 0;
    const bw = Number.isFinite(bounds?.width) ? bounds!.width : 0;
    const bh = Number.isFinite(bounds?.height) ? bounds!.height : 0;
    const anchorX = Number.isFinite(anchor?.x) ? anchor!.x : undefined;
    const anchorY = Number.isFinite(anchor?.y) ? anchor!.y : undefined;
    const anchorW = Number.isFinite(anchor?.width) ? anchor!.width! : 0;
    const anchorH = Number.isFinite(anchor?.height) ? anchor!.height! : 34;
    let x = anchorX !== undefined ? bx + anchorX + anchorW / 2 - width / 2 : bx + Math.max(0, bw - width - 12);
    let y = by + (anchorY !== undefined ? anchorY + anchorH + 4 : CHROME_HEIGHT + 4);
    if (bw > 0) x = Math.max(bx, Math.min(bx + bw - width, x));
    if (bh > 0) y = Math.max(by, Math.min(by + bh - Math.min(height, bh), y));
    return { x: Math.round(x), y: Math.round(y) };
  }

  private async openPage(id: string, kind: 'popup' | 'options', anchor?: ExtensionPopupAnchor, owner = this.owner) {
    const ext = this.loadedExtension(id);
    const target = ext && extensionPage(ext, kind);
    if (!target || !ext) return;
    this.pages.get(id)?.destroy();
    const width = kind === 'popup' ? 440 : 820;
    const height = 600;
    const options: Electron.BrowserWindowConstructorOptions = { parent: owner, width, height,
      title: ext.name, autoHideMenuBar: true,
      webPreferences: { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false } };
    if (kind === 'popup') Object.assign(options, this.popupPosition(owner, anchor, width, height));
    const popup = new BrowserWindow(options);
    this.pages.set(id, popup);
    const browser = this.browserForWindow(owner);
    if (browser && popup.webContents) this.pageOwners.set(popup.webContents, browser);
    let blurTimer: NodeJS.Timeout | undefined;
    popup.once('closed', () => {
      clearTimeout(blurTimer);
      if (this.pages.get(id) === popup) this.pages.delete(id);
    });
    if (kind === 'popup') {
      // Wait briefly before closing on blur so Wayland focus transitions and in-popup
      // clipboard/dialog interactions do not immediately destroy the popup mid-action.
      const openedAt = Date.now();
      popup.on('blur', () => {
        clearTimeout(blurTimer);
        blurTimer = setTimeout(() => {
          if (popup.isDestroyed() || Date.now() - openedAt < 350) return;
          if (typeof popup.isFocused === 'function' && popup.isFocused()) return;
          if (typeof popup.close === 'function') popup.close();
          else popup.destroy();
        }, 250);
      });
      popup.on('focus', () => clearTimeout(blurTimer));
    }
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', event => {
      if (!event.url.startsWith('chrome-extension://' + id + '/')) event.preventDefault();
    });
    popup.webContents.on('will-redirect', event => { if (event.isMainFrame) event.preventDefault(); });
    try { await popup.loadURL(target); } catch (error) {
      if (!popup.isDestroyed()) popup.destroy();
      throw error;
    }
  }

  async clickAction(id: string, owner = this.owner, anchor?: ExtensionPopupAnchor) {
    if (!this.session.isPersistent?.() || this.busy || owner.isDestroyed()) return;
    const ext = this.loadedExtension(id);
    if (!ext) return;
    const existing = this.pages.get(id);
    if (existing && !existing.isDestroyed()) {
      if (typeof existing.close === 'function') existing.close();
      else existing.destroy();
      return;
    }
    if (extensionPage(ext, 'popup')) {
      try { await this.openPage(id, 'popup', anchor, owner); } catch { /* Popup could not be opened. */ }
      return;
    }
    const browser = this.browserForWindow(owner);
    const tab = browser ? this.apis.tabForBrowserActive(browser) : undefined;
    this.apis.emit(id, 'action.onClicked', tab ? [tab] : []);
  }

  async run(action: ExtensionAction, id: string, owner = this.owner, anchor?: ExtensionPopupAnchor) {
    if (this.busy || !this.session.isPersistent?.() || owner.isDestroyed()) return;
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
      if (action === 'popup' || action === 'options') return await this.openPage(id, action, anchor, owner);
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
      this.forgetExtension(id);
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

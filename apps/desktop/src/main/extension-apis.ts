import * as electron from 'electron';
import type { Extension, Session } from 'electron';
import type { Browser } from './browser-window';
import type { TabExtensionUpdates } from './tab-manager';
import { HOME } from './url';

export const DEFAULT_BADGE_COLOR = '#8b96ff';
const idPattern = /^[a-p]{32}$/;

export interface ExtensionActionState {
  title: string;
  badgeText: string;
  badgeColor: string;
}

export interface ExtensionPopupAnchor {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export const EXTENSION_API_CHANNEL = 'nyx:extension-api';
export const EXTENSION_EVENT_CHANNEL = 'nyx:extension-event';
let activeFrameOwner: ExtensionApis | undefined;
let frameIpcRegistered = false;

export interface ChromeTab {
  id: number;
  windowId: number;
  index: number;
  active: boolean;
  highlighted: boolean;
  selected: boolean;
  pinned: boolean;
  url: string;
  title: string;
  status: 'loading' | 'complete';
  audible: boolean;
  mutedInfo: { muted: boolean };
  discarded: boolean;
  autoDiscardable: boolean;
  incognito: false;
  favIconUrl?: string;
}

export interface ChromeWindow {
  id: number;
  focused: boolean;
  top: number;
  left: number;
  width: number;
  height: number;
  incognito: false;
  type: 'normal';
  state: 'normal' | 'minimized' | 'maximized' | 'fullscreen';
  tabs?: ChromeTab[];
}

export interface ExtensionCaller {
  session: Session;
  extensionId: string;
  browser?: Browser;
}

export interface ExtensionApisOptions {
  session: Session;
  getExtension(id: string): Extension | undefined;
  extensionIds(): string[];
  windows(): Browser[];
  focusedBrowser?: () => Browser | undefined;
  browserForSender?: (sender: unknown) => Browser | undefined;
  refresh(): void;
  broadcast?: (extensionId: string, payload: { event: string; args: unknown[] }) => void;
}

interface ActionRecord {
  base: Partial<ExtensionActionState>;
  tabs: Map<number, Partial<ExtensionActionState>>;
}

interface TabLocation {
  browser: Browser;
  localId: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function extensionIdFromURL(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'chrome-extension:' || url.username || url.password) return;
    return idPattern.test(url.hostname) ? url.hostname : undefined;
  } catch { return; }
}

export function extensionPermissions(extension: Extension | undefined): string[] {
  const permissions = extension?.manifest?.permissions;
  return Array.isArray(permissions) ? permissions.filter((permission): permission is string => typeof permission === 'string') : [];
}

export function hasExtensionPermission(extension: Extension | undefined, permission: string): boolean {
  return extensionPermissions(extension).includes(permission);
}

export function normalizeBadgeColor(value: unknown): string {
  if (typeof value === 'string') {
    const color = value.trim();
    if (color.length <= 64 && /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%+\-\s]+\)|[a-z]{3,20})$/i.test(color)) {
      return color;
    }
    throw new Error('Invalid badge color');
  }
  if (Array.isArray(value) && (value.length === 3 || value.length === 4)) {
    const channels = value.map(channel => {
      if (typeof channel !== 'number' || !Number.isFinite(channel)) throw new Error('Invalid badge color');
      return Math.round(Math.max(0, Math.min(255, channel)));
    });
    const [r, g, b, a = 255] = channels;
    const hex = (n: number) => n.toString(16).padStart(2, '0');
    return '#' + hex(r) + hex(g) + hex(b) + (a < 255 ? hex(a) : '');
  }
  throw new Error('Invalid badge color');
}

function matchesWildcard(pattern: string, value: string): boolean {
  if (pattern === '*') return true;
  if (!pattern.includes('*')) return pattern === value;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + escaped + '$').test(value);
}

export function matchesTabURL(pattern: string, url: string): boolean {
  if (typeof pattern !== 'string' || typeof url !== 'string') return false;
  if (pattern === '<all_urls>') return /^(?:https?|file|ftp):/i.test(url);
  if (!pattern.includes('*')) return pattern === url;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + escaped + '$').test(url);
}

export function safeExtensionTabURL(raw: unknown, extensionId?: string): string | undefined {
  if (typeof raw !== 'string' || !raw || raw.length > 8192) return;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return;
    if (/^https?:$/.test(url.protocol)) return raw;
    if (extensionId && url.protocol === 'chrome-extension:' && url.hostname === extensionId) return raw;
  } catch { /* Ignore invalid URLs. */ }
}

function cookieURL(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 8192) throw new Error('Invalid cookie URL');
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('Invalid cookie URL');
    return raw;
  } catch {
    throw new Error('Invalid cookie URL');
  }
}

function cookieName(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('Invalid cookie name');
  return raw;
}

function cookieString(raw: unknown, fallback: string, label: string): string {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || raw.length > 4096 || /[\x00-\x1f]/.test(raw)) throw new Error('Invalid cookie ' + label);
  return raw;
}

function mapCookie(cookie: Record<string, unknown>) {
  const domain = typeof cookie.domain === 'string' ? cookie.domain : '';
  const mapped: Record<string, unknown> = {
    name: typeof cookie.name === 'string' ? cookie.name : '',
    value: typeof cookie.value === 'string' ? cookie.value : '',
    domain,
    hostOnly: typeof cookie.hostOnly === 'boolean' ? cookie.hostOnly : !domain.startsWith('.'),
    path: typeof cookie.path === 'string' ? cookie.path : '/',
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    session: typeof cookie.session === 'boolean' ? cookie.session : cookie.expirationDate === undefined,
    sameSite: ['no_restriction', 'lax', 'strict', 'unspecified'].includes(cookie.sameSite as string)
      ? cookie.sameSite : 'unspecified',
    storeId: '0',
  };
  if (typeof cookie.expirationDate === 'number') mapped.expirationDate = cookie.expirationDate;
  return mapped;
}

export function extensionActionDefinition(extension: Extension | undefined) {
  return extension?.manifest?.action ?? extension?.manifest?.browser_action;
}

export function extensionHasAction(extension: Extension | undefined): boolean {
  return !!extensionActionDefinition(extension);
}

function defaultActionTitle(extension: Extension): string {
  const action = extensionActionDefinition(extension);
  return typeof action?.default_title === 'string' && action.default_title.trim()
    ? action.default_title.slice(0, 512) : extension.name;
}

export class ExtensionApis {
  private actions = new Map<string, ActionRecord>();
  private localTabIds = new WeakMap<Browser, Map<number, number>>();
  private tabLocations = new Map<number, TabLocation>();
  private windowIds = new WeakMap<Browser, number>();
  private nextTabId = 1;
  private nextWindowId = 1;
  private broadcast: (extensionId: string, payload: { event: string; args: unknown[] }) => void;
  private workers = new WeakSet<object>();
  private workerInstances = new Set<any>();
  private serviceWorkerListeners?: {
    serviceWorkers: any;
    status: (...args: any[]) => void;
    registration: (...args: any[]) => void;
  };
  private disposed = false;

  constructor(readonly options: ExtensionApisOptions) {
    this.broadcast = options.broadcast ?? ((extensionId, payload) => this.defaultBroadcast(extensionId, payload));
    this.attachServiceWorkers();
    this.attachFrameIpc();
  }

  dispose() {
    this.disposed = true;
    if (activeFrameOwner === this) {
      activeFrameOwner = undefined;
      try {
        const ipc = electron.ipcMain;
        if (typeof ipc?.removeHandler === 'function') {
          ipc.removeHandler(EXTENSION_API_CHANNEL);
          frameIpcRegistered = false;
        }
      } catch { /* Ignore teardown differences. */ }
    }
    const listeners = this.serviceWorkerListeners;
    if (listeners) {
      try {
        listeners.serviceWorkers.removeListener?.('running-status-changed', listeners.status);
        listeners.serviceWorkers.removeListener?.('registration-completed', listeners.registration);
      } catch { /* Ignore teardown errors. */ }
      this.serviceWorkerListeners = undefined;
    }
    this.workerInstances.clear();
    this.workers = new WeakSet();
  }

  private attachFrameIpc() {
    activeFrameOwner = this;
    if (frameIpcRegistered) return;
    let ipc: any;
    try { ipc = electron.ipcMain; } catch { return; }
    if (!ipc || typeof ipc.handle !== 'function') return;
    try {
      ipc.handle(EXTENSION_API_CHANNEL, (event: any, method: unknown, args: unknown) => {
        if (!activeFrameOwner || activeFrameOwner.disposed) {
          return Promise.reject(new Error('Extension APIs are unavailable'));
        }
        return activeFrameOwner.handleFrameEvent(event, method, args);
      });
      frameIpcRegistered = true;
    } catch { /* Another runtime or test host may already own this channel. */ }
  }

  handleFrameEvent(event: any, method: unknown, args: unknown): Promise<unknown> {
    try {
      const sender = event?.sender;
      const session = sender?.session;
      if (!sender || session !== this.options.session || !this.options.session.isPersistent?.()) {
        throw new Error('Extension APIs are unavailable in this session');
      }
      const frame = event?.senderFrame;
      if (!frame || frame !== sender.mainFrame) throw new Error('Extension APIs require the extension main frame');
      const url = typeof frame.url === 'string' ? frame.url : (typeof sender.getURL === 'function' ? sender.getURL() : '');
      const extensionId = extensionIdFromURL(url);
      if (!extensionId) throw new Error('Invalid extension context');
      const browser = this.options.browserForSender?.(sender);
      return this.handle({ session, extensionId, browser }, method, args);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private defaultBroadcast(extensionId: string, payload: { event: string; args: unknown[] }) {
    try {
      const webContents = electron.webContents;
      for (const contents of webContents?.getAllWebContents?.() ?? []) {
        try {
          if (contents.session !== this.options.session || contents.isDestroyed?.()) continue;
          if (extensionIdFromURL(contents.getURL?.() ?? '') !== extensionId) continue;
          contents.send(EXTENSION_EVENT_CHANNEL, payload);
        } catch { /* Skip destroyed or unrelated targets. */ }
      }
    } catch { /* Ignore Electron runtime differences. */ }
    const serviceWorkers = (this.options.session as any)?.serviceWorkers;
    if (!serviceWorkers?.getAllRunning) return;
    try {
      for (const info of Object.values(serviceWorkers.getAllRunning() ?? {}) as any[]) {
        if (extensionIdFromURL(info?.scope ?? '') !== extensionId) continue;
        const worker = serviceWorkers.getWorkerFromVersionID?.(info?.versionId);
        if (!worker || extensionIdFromURL(worker.scope || info?.scope || '') !== extensionId) continue;
        worker.send?.(EXTENSION_EVENT_CHANNEL, payload);
      }
    } catch { /* Ignore worker lifecycle races. */ }
  }

  private attachServiceWorkers() {
    const serviceWorkers = (this.options.session as any)?.serviceWorkers;
    if (!serviceWorkers || typeof serviceWorkers.on !== 'function' || typeof serviceWorkers.getAllRunning !== 'function') return;
    const attach = (worker: any) => {
      if (!worker || this.workers.has(worker) || typeof worker.ipc?.handle !== 'function') return;
      const id = extensionIdFromURL(worker.scope || worker.scriptURL || '');
      if (!id) return;
      this.workers.add(worker);
      this.workerInstances.add(worker);
      try {
        worker.ipc.handle(EXTENSION_API_CHANNEL, (event: any, method: unknown, args: unknown) => {
          const session = event?.session ?? this.options.session;
          if (this.disposed || session !== this.options.session || !this.options.session.isPersistent()) {
            return Promise.reject(new Error('Extension APIs are unavailable in this session'));
          }
          const currentId = extensionIdFromURL(worker.scope || worker.scriptURL || '');
          if (currentId !== id) return Promise.reject(new Error('Invalid extension context'));
          return this.handle({ session, extensionId: id }, method, args);
        });
      } catch { /* Worker may have stopped while attaching. */ }
    };
    const attachVersion = (versionId: unknown) => {
      if (typeof versionId !== 'number') return;
      try { attach(serviceWorkers.getWorkerFromVersionID?.(versionId)); } catch { /* Worker not running. */ }
    };
    const attachAll = () => {
      try {
        for (const info of Object.values(serviceWorkers.getAllRunning() ?? {}) as any[]) attachVersion(info?.versionId);
      } catch { /* Ignore lifecycle races. */ }
    };
    const status = (...args: any[]) => {
      const params = args[1] ?? args[0]?.params ?? args[0];
      if (params?.runningStatus !== 'stopped') attachVersion(params?.versionId);
    };
    const registration = (..._args: any[]) => attachAll();
    try {
      serviceWorkers.on('running-status-changed', status);
      serviceWorkers.on('registration-completed', registration);
      this.serviceWorkerListeners = { serviceWorkers, status, registration };
      attachAll();
    } catch { /* Optional service worker API unavailable. */ }
  }

  private regularWindows(): Browser[] {
    return this.options.windows().filter(browser => browser && !browser.incognito &&
      browser.session === this.options.session && !browser.win?.isDestroyed?.());
  }

  private isRegular(browser: Browser | undefined): browser is Browser {
    return !!browser && this.regularWindows().includes(browser);
  }

  private focusedBrowser(): Browser | undefined {
    const regular = this.regularWindows();
    const hinted = this.options.focusedBrowser?.();
    if (hinted && regular.includes(hinted)) return hinted;
    return regular.find(browser => browser.win?.isFocused?.() === true) ?? regular[0];
  }

  private callerBrowser(browser?: Browser): Browser | undefined {
    return this.isRegular(browser) ? browser : this.focusedBrowser();
  }

  private windowIdFor(browser: Browser): number {
    let id = this.windowIds.get(browser);
    if (id === undefined) {
      id = this.nextWindowId++;
      this.windowIds.set(browser, id);
    }
    return id;
  }

  private resolveWindow(id: unknown): Browser {
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new Error('Invalid window ID');
    const browser = this.regularWindows().find(item => this.windowIdFor(item) === id);
    if (!browser) throw new Error('No window with id: ' + id);
    return browser;
  }

  private apiTabId(browser: Browser, localId: number): number {
    let ids = this.localTabIds.get(browser);
    if (!ids) {
      ids = new Map();
      this.localTabIds.set(browser, ids);
    }
    let id = ids.get(localId);
    if (id === undefined) {
      id = this.nextTabId++;
      ids.set(localId, id);
      this.tabLocations.set(id, { browser, localId });
    }
    return id;
  }

  private forgetTab(browser: Browser, localId: number) {
    const ids = this.localTabIds.get(browser);
    const id = ids?.get(localId);
    if (id === undefined) return;
    ids!.delete(localId);
    this.tabLocations.delete(id);
    for (const record of this.actions.values()) record.tabs.delete(id);
  }

  forgetBrowser(browser: Browser) {
    const ids = this.localTabIds.get(browser);
    if (!ids) return;
    for (const id of [...ids.values()]) this.tabLocations.delete(id);
    this.localTabIds.delete(browser);
    this.windowIds.delete(browser);
  }

  forgetExtension(id: string) {
    this.actions.delete(id);
  }

  private resolveTab(apiId: unknown): TabLocation & { apiId: number } {
    if (typeof apiId !== 'number' || !Number.isSafeInteger(apiId)) throw new Error('Invalid tab ID');
    const location = this.tabLocations.get(apiId);
    if (!location || !this.isRegular(location.browser) || !location.browser.tabs.tabs.has(location.localId)) {
      if (location) {
        this.tabLocations.delete(apiId);
        this.localTabIds.get(location.browser)?.delete(location.localId);
      }
      throw new Error('No tab with id: ' + apiId);
    }
    return { ...location, apiId };
  }

  private chromeTabFromInfo(browser: Browser, info: TabInfo, index: number): ChromeTab | undefined {
    if (!this.isRegular(browser)) return;
    const raw = browser.tabs.tabs.get(info.id);
    const id = this.apiTabId(browser, info.id);
    const active = browser.tabs.active === info.id;
    return {
      id,
      windowId: this.windowIdFor(browser),
      index,
      active,
      highlighted: active,
      selected: active,
      pinned: raw?.pinned === true,
      url: info.url,
      title: info.title || info.url,
      status: info.loading ? 'loading' : 'complete',
      audible: info.audible === true,
      mutedInfo: { muted: info.muted === true },
      discarded: info.sleeping === true,
      autoDiscardable: true,
      incognito: false,
      ...(info.icon?.startsWith('https://') ? { favIconUrl: info.icon } : {}),
    };
  }

  private chromeTab(browser: Browser, localId: number): ChromeTab | undefined {
    if (!this.isRegular(browser) || !browser.tabs.tabs.has(localId)) return;
    const list = browser.tabs.list();
    const index = list.findIndex(tab => tab.id === localId);
    if (index < 0) return;
    return this.chromeTabFromInfo(browser, list[index], index);
  }

  private chromeTabsForBrowser(browser: Browser): ChromeTab[] {
    if (!this.isRegular(browser)) return [];
    const list = browser.tabs.list();
    return list.flatMap((info, index) => {
      const tab = this.chromeTabFromInfo(browser, info, index);
      return tab ? [tab] : [];
    });
  }

  private allTabEntries(): { browser: Browser; localId: number; tab: ChromeTab }[] {
    const entries: { browser: Browser; localId: number; tab: ChromeTab }[] = [];
    for (const browser of this.regularWindows()) {
      const list = browser.tabs.list();
      list.forEach((info, index) => {
        const tab = this.chromeTabFromInfo(browser, info, index);
        if (tab) entries.push({ browser, localId: info.id, tab });
      });
    }
    return entries;
  }

  activeTabId(browser: Browser | undefined): number | undefined {
    if (!this.isRegular(browser)) return undefined;
    const localId = browser.tabs.active;
    if (!browser.tabs.tabs.has(localId) && !browser.tabs.list().some(tab => tab.id === localId)) return undefined;
    return this.apiTabId(browser, localId);
  }

  tabForBrowserActive(browser: Browser | undefined): ChromeTab | undefined {
    if (!this.isRegular(browser)) return undefined;
    return this.chromeTab(browser, browser.tabs.active);
  }

  private activeTabLocation(browser: Browser | undefined): (TabLocation & { apiId: number }) | undefined {
    const target = this.callerBrowser(browser);
    if (!target) return;
    const localId = target.tabs.active;
    if (!target.tabs.tabs.has(localId)) return;
    return { browser: target, localId, apiId: this.apiTabId(target, localId) };
  }

  actionState(extensionId: string, extension: Extension, tabId?: number): ExtensionActionState {
    const defaults: ExtensionActionState = {
      title: defaultActionTitle(extension),
      badgeText: '',
      badgeColor: DEFAULT_BADGE_COLOR,
    };
    const record = this.actions.get(extensionId);
    if (!record) return defaults;
    const state = { ...defaults, ...record.base };
    if (tabId !== undefined) {
      const override = record.tabs.get(tabId);
      if (override) Object.assign(state, override);
    }
    return state;
  }

  private actionRecord(extensionId: string): ActionRecord {
    let record = this.actions.get(extensionId);
    if (!record) {
      record = { base: {}, tabs: new Map() };
      this.actions.set(extensionId, record);
    }
    return record;
  }

  private actionTarget(details: unknown): { details: Record<string, unknown>; tabId?: number } {
    if (!isRecord(details)) throw new Error('Invalid action details');
    const tabId = details.tabId;
    if (tabId !== undefined && (typeof tabId !== 'number' || !Number.isSafeInteger(tabId))) throw new Error('Invalid tab ID');
    return { details, tabId: tabId as number | undefined };
  }

  private setActionField(extensionId: string, details: unknown, field: keyof ExtensionActionState, value: string) {
    const target = this.actionTarget(details);
    const record = this.actionRecord(extensionId);
    if (target.tabId !== undefined) {
      const override = record.tabs.get(target.tabId) ?? {};
      override[field] = value;
      record.tabs.set(target.tabId, override);
    } else {
      record.base[field] = value;
    }
  }

  private queryTabs(browser: Browser | undefined, raw: unknown): ChromeTab[] {
    const query = isRecord(raw) ? raw : {};
    const current = this.callerBrowser(browser);
    const focused = this.focusedBrowser();
    const currentId = current ? this.windowIdFor(current) : undefined;
    const focusedId = focused ? this.windowIdFor(focused) : undefined;
    return this.allTabEntries().filter(({ tab }) => {
      if (typeof query.active === 'boolean' && tab.active !== query.active) return false;
      if (query.currentWindow === true && currentId !== tab.windowId) return false;
      if (query.lastFocusedWindow === true && focusedId !== tab.windowId) return false;
      if (query.windowId !== undefined) {
        if (typeof query.windowId !== 'number' || query.windowId !== tab.windowId) return false;
      }
      if (typeof query.status === 'string' && tab.status !== query.status) return false;
      if (typeof query.title === 'string' && !matchesWildcard(query.title, tab.title)) return false;
      if (query.url !== undefined) {
        const patterns = Array.isArray(query.url) ? query.url : [query.url];
        if (!patterns.some(pattern => typeof pattern === 'string' && matchesTabURL(pattern, tab.url))) return false;
      }
      if (typeof query.pinned === 'boolean' && tab.pinned !== query.pinned) return false;
      if (typeof query.audible === 'boolean' && tab.audible !== query.audible) return false;
      if (typeof query.muted === 'boolean' && tab.mutedInfo.muted !== query.muted) return false;
      if (typeof query.discarded === 'boolean' && tab.discarded !== query.discarded) return false;
      if (typeof query.highlighted === 'boolean' && tab.highlighted !== query.highlighted) return false;
      if (typeof query.index === 'number' && tab.index !== query.index) return false;
      return true;
    }).map(entry => entry.tab);
  }

  private createTab(extensionId: string, browser: Browser | undefined, raw: unknown): ChromeTab {
    const props = isRecord(raw) ? raw : {};
    let target = this.callerBrowser(browser);
    if (props.windowId !== undefined) target = this.resolveWindow(props.windowId);
    if (!target) throw new Error('No browser window available');
    let url = HOME;
    if (props.url !== undefined) {
      const safe = safeExtensionTabURL(props.url, extensionId);
      if (!safe) throw new Error('Invalid tab URL');
      url = safe;
    }
    if (props.active !== undefined && typeof props.active !== 'boolean') throw new Error('Invalid active value');
    if (props.pinned !== undefined && typeof props.pinned !== 'boolean') throw new Error('Invalid pinned value');
    if (props.index !== undefined && (typeof props.index !== 'number' || !Number.isInteger(props.index))) throw new Error('Invalid tab index');
    const localId = target.tabs.create(url, {
      active: props.active !== false,
      pinned: props.pinned === true,
      index: props.index as number | undefined,
    });
    const tab = this.chromeTab(target, localId);
    if (!tab) throw new Error('Could not create tab');
    return tab;
  }

  private updateTab(extensionId: string, browser: Browser | undefined, first: unknown, second: unknown): ChromeTab {
    let location: (TabLocation & { apiId: number }) | undefined;
    let props: Record<string, unknown>;
    if (isRecord(first)) {
      props = first;
      location = this.activeTabLocation(browser);
      if (!location) throw new Error('No active tab');
    } else {
      location = this.resolveTab(first);
      props = isRecord(second) ? second : {};
    }
    let safeURL: string | undefined;
    if (props.url !== undefined) {
      safeURL = safeExtensionTabURL(props.url, extensionId);
      if (!safeURL) throw new Error('Invalid tab URL');
    }
    if (props.active !== undefined && typeof props.active !== 'boolean') throw new Error('Invalid active value');
    if (props.highlighted !== undefined && typeof props.highlighted !== 'boolean') throw new Error('Invalid highlighted value');
    if (props.pinned !== undefined && typeof props.pinned !== 'boolean') throw new Error('Invalid pinned value');
    if (props.muted !== undefined && typeof props.muted !== 'boolean') throw new Error('Invalid muted value');
    if (safeURL !== undefined) location.browser.tabs.navigateTab(location.localId, safeURL);
    if (props.active === true || props.highlighted === true) location.browser.tabs.select(location.localId);
    if (typeof props.pinned === 'boolean') {
      const rawTab = location.browser.tabs.tabs.get(location.localId);
      if (rawTab) rawTab.pinned = props.pinned;
      this.options.refresh();
    }
    if (typeof props.muted === 'boolean') location.browser.tabs.setMuted(location.localId, props.muted);
    const tab = this.chromeTab(location.browser, location.localId);
    if (!tab) throw new Error('No tab with id: ' + location.apiId);
    return tab;
  }

  private reloadTab(browser: Browser | undefined, args: unknown[]) {
    let tabId: number | undefined;
    let props: Record<string, unknown> = {};
    if (typeof args[0] === 'number') {
      tabId = args[0];
      props = isRecord(args[1]) ? args[1] : {};
    } else if (isRecord(args[0])) {
      props = args[0];
      if (typeof props.tabId === 'number') tabId = props.tabId;
    }
    const location = tabId === undefined ? this.activeTabLocation(browser) : this.resolveTab(tabId);
    if (!location) throw new Error('No active tab');
    if (props.bypassCache !== undefined && typeof props.bypassCache !== 'boolean') throw new Error('Invalid bypassCache value');
    location.browser.tabs.reloadTab(location.localId, props.bypassCache === true);
  }

  private windowInfo(browser: Browser, populate: boolean): ChromeWindow {
    const win = browser.win as any;
    let bounds: Partial<Electron.Rectangle> = {};
    try { bounds = typeof win.getContentBounds === 'function' ? win.getContentBounds() ?? {} : {}; } catch { /* Use zero bounds. */ }
    const focused = typeof win.isFocused === 'function' ? win.isFocused() === true : this.focusedBrowser() === browser;
    const state: ChromeWindow['state'] = typeof win.isFullScreen === 'function' && win.isFullScreen() ? 'fullscreen'
      : typeof win.isMaximized === 'function' && win.isMaximized() ? 'maximized'
      : typeof win.isMinimized === 'function' && win.isMinimized() ? 'minimized' : 'normal';
    const numberOrZero = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
    const info: ChromeWindow = {
      id: this.windowIdFor(browser),
      focused,
      top: numberOrZero(bounds?.y),
      left: numberOrZero(bounds?.x),
      width: numberOrZero(bounds?.width),
      height: numberOrZero(bounds?.height),
      incognito: false,
      type: 'normal',
      state,
    };
    if (populate) info.tabs = this.chromeTabsForBrowser(browser);
    return info;
  }

  private getCookieStore() {
    const cookies = this.options.session?.cookies;
    if (!cookies) throw new Error('Cookies API unavailable in this session');
    return cookies;
  }

  private async cookieGet(details: unknown) {
    if (!isRecord(details)) throw new Error('Invalid cookie details');
    const url = cookieURL(details.url);
    const name = cookieName(details.name);
    const cookies = this.getCookieStore();
    const found = await cookies.get({ url, name });
    return found.length ? mapCookie(found[0] as unknown as Record<string, unknown>) : null;
  }

  private async cookieGetAll(details: unknown) {
    const input = isRecord(details) ? details : {};
    const filter: Record<string, unknown> = {};
    if (input.url != null && input.url !== '') filter.url = cookieURL(input.url);
    if (input.domain != null && input.domain !== '') filter.domain = cookieString(input.domain, '', 'domain');
    if (input.name != null && input.name !== '') filter.name = cookieName(input.name);
    if (input.path != null && input.path !== '') filter.path = cookieString(input.path, '', 'path');
    for (const key of ['secure', 'session', 'httpOnly'] as const) {
      if (input[key] != null) {
        if (typeof input[key] !== 'boolean') throw new Error('Invalid cookie ' + key);
        filter[key] = input[key];
      }
    }
    const cookies = this.getCookieStore();
    const found = await cookies.get(filter);
    return found.map(cookie => mapCookie(cookie as unknown as Record<string, unknown>));
  }

  private async cookieSet(details: unknown) {
    if (!isRecord(details)) throw new Error('Invalid cookie details');
    const url = cookieURL(details.url);
    const name = cookieName(details.name);
    const rawValue = details.value == null ? '' : details.value;
    if (typeof rawValue !== 'string' || rawValue.length > 32768 || /[\x00-\x1f]/.test(rawValue))
      throw new Error('Invalid cookie value');
    const electronDetails: Record<string, unknown> = { url, name, value: rawValue };
    const hostOnly = details.hostOnly === true || name.startsWith('__Host-');
    if (!hostOnly && details.domain != null && details.domain !== '') {
      electronDetails.domain = cookieString(details.domain, '', 'domain');
    }
    if (details.path != null && details.path !== '') {
      electronDetails.path = cookieString(details.path, '/', 'path');
    }
    for (const key of ['secure', 'httpOnly'] as const) {
      if (details[key] != null) {
        if (typeof details[key] !== 'boolean') throw new Error('Invalid cookie ' + key);
        electronDetails[key] = details[key];
      }
    }
    if (details.expirationDate != null) {
      if (typeof details.expirationDate !== 'number' || !Number.isFinite(details.expirationDate)) {
        throw new Error('Invalid cookie expirationDate');
      }
      electronDetails.expirationDate = details.expirationDate;
    }
    if (details.sameSite != null && details.sameSite !== '') {
      const normalized = typeof details.sameSite === 'string' ? details.sameSite.trim().toLowerCase() : '';
      const mapped = normalized === 'none' ? 'no_restriction' : normalized;
      if (!['no_restriction', 'lax', 'strict', 'unspecified'].includes(mapped)) {
        throw new Error('Invalid cookie sameSite');
      }
      electronDetails.sameSite = mapped;
    }
    const cookies = this.getCookieStore();
    await cookies.set(electronDetails as unknown as Electron.CookiesSetDetails);
    const found = await cookies.get({ url, name });
    return found.length ? mapCookie(found[0] as unknown as Record<string, unknown>) : null;
  }

  private cookieStores() {
    const tabIds: number[] = [];
    for (const browser of this.regularWindows()) {
      for (const localId of browser.tabs.tabs.keys()) tabIds.push(this.apiTabId(browser, localId));
    }
    return [{ id: '0', tabIds }];
  }

  private extensionAllPermissions(extension: Extension) {
    const manifest = extension.manifest ?? {};
    const perms = Array.isArray(manifest.permissions)
      ? manifest.permissions.filter((p: unknown): p is string => typeof p === 'string') : [];
    const origins = [
      ...(Array.isArray(manifest.host_permissions) ? manifest.host_permissions : []),
      ...(Array.isArray(manifest.optional_host_permissions) ? manifest.optional_host_permissions : []),
    ].filter((o: unknown): o is string => typeof o === 'string');
    return { permissions: [...new Set(perms)], origins: [...new Set(origins)] };
  }

  private permissionsContains(extension: Extension, query: unknown): boolean {
    if (!isRecord(query)) return true;
    const granted = this.extensionAllPermissions(extension);
    if (Array.isArray(query.permissions)) {
      for (const perm of query.permissions) {
        if (typeof perm !== 'string' || !granted.permissions.includes(perm)) return false;
      }
    }
    if (Array.isArray(query.origins)) {
      const hasAll = granted.origins.some(o => o === '<all_urls>' || o === '*://*/*' || o === 'https://*/*');
      for (const origin of query.origins) {
        if (typeof origin !== 'string') return false;
        if (!hasAll && !granted.origins.includes(origin)) return false;
      }
    }
    return true;
  }

  private async cookieRemove(details: unknown) {
    if (!isRecord(details)) throw new Error('Invalid cookie details');
    const url = cookieURL(details.url);
    const name = cookieName(details.name);
    const cookies = this.getCookieStore();
    await cookies.remove(url, name);
    return { url, name, storeId: '0' };
  }

  emit(extensionId: string, event: string, args: unknown[]) {
    try { this.broadcast(extensionId, { event, args }); } catch { /* Delivery is best effort. */ }
  }

  emitToEnabled(event: string, args: unknown[]) {
    for (const id of new Set(this.options.extensionIds())) {
      if (!this.options.getExtension(id)) continue;
      this.emit(id, event, args);
    }
  }

  tabActivated(browser: Browser, localId: number) {
    if (!this.isRegular(browser) || !browser.tabs.tabs.has(localId)) return;
    const tabId = this.apiTabId(browser, localId);
    this.emitToEnabled('tabs.onActivated', [{ tabId, windowId: this.windowIdFor(browser) }]);
  }

  tabUpdated(browser: Browser, localId: number, changeInfo: TabExtensionUpdates) {
    const tab = this.chromeTab(browser, localId);
    if (!tab) return;
    const info: Record<string, unknown> = {};
    if (typeof changeInfo.url === 'string') info.url = changeInfo.url;
    if (typeof changeInfo.title === 'string') info.title = changeInfo.title;
    if (changeInfo.status === 'loading' || changeInfo.status === 'complete') info.status = changeInfo.status;
    if (typeof changeInfo.favIconUrl === 'string') info.favIconUrl = changeInfo.favIconUrl;
    this.emitToEnabled('tabs.onUpdated', [tab.id, info, tab]);
  }

  tabRemoved(browser: Browser, localId: number, isWindowClosing: boolean) {
    if (browser.incognito || browser.session !== this.options.session) return;
    const ids = this.localTabIds.get(browser);
    const tabId = ids?.get(localId) ?? this.nextTabId++;
    const windowId = this.windowIdFor(browser);
    this.forgetTab(browser, localId);
    this.emitToEnabled('tabs.onRemoved', [tabId, { windowId, isWindowClosing: !!isWindowClosing }]);
  }

  async handle(caller: ExtensionCaller, methodRaw: unknown, argsRaw: unknown): Promise<unknown> {
    if (!caller || caller.session !== this.options.session || !this.options.session.isPersistent?.()) {
      throw new Error('Extension APIs are unavailable in this session');
    }
    if (typeof methodRaw !== 'string' || !/^[a-z]+(?:\.[a-zA-Z]+)$/.test(methodRaw)) {
      throw new Error('Unsupported extension API');
    }
    const extensionId = typeof caller.extensionId === 'string' && idPattern.test(caller.extensionId) ? caller.extensionId : '';
    if (!extensionId) throw new Error('Invalid extension context');
    const extension = this.options.getExtension(extensionId);
    if (!extension) throw new Error('Extension is not installed or enabled');
    const args = Array.isArray(argsRaw) ? argsRaw : [];
    if (methodRaw.startsWith('cookies.') && !hasExtensionPermission(extension, 'cookies')) {
      throw new Error('The "cookies" permission is required to use chrome.cookies');
    }
    const browser = this.callerBrowser(caller.browser);
    const [first, second] = args;

    switch (methodRaw) {
      case 'tabs.query':
        return this.queryTabs(browser, first);
      case 'tabs.get': {
        const location = this.resolveTab(first);
        const tab = this.chromeTab(location.browser, location.localId);
        if (!tab) throw new Error('No tab with id: ' + location.apiId);
        return tab;
      }
      case 'tabs.create':
        return this.createTab(extensionId, browser, first);
      case 'tabs.update':
        return this.updateTab(extensionId, browser, first, second);
      case 'tabs.remove': {
        const values = Array.isArray(first) ? first : [first];
        const locations = values.map(value => this.resolveTab(value));
        for (const location of locations) {
          if (location.browser.tabs.tabs.has(location.localId)) {
            location.browser.tabs.close(location.localId);
            this.forgetTab(location.browser, location.localId);
          }
        }
        return undefined;
      }
      case 'tabs.reload':
        this.reloadTab(browser, args);
        return undefined;
      case 'windows.getCurrent': {
        const info = isRecord(first) ? first : {};
        const target = this.callerBrowser(browser);
        if (!target) throw new Error('No current window');
        return this.windowInfo(target, info.populate === true);
      }
      case 'windows.getAll': {
        const info = isRecord(first) ? first : {};
        return this.regularWindows().map(item => this.windowInfo(item, info.populate === true));
      }
      case 'windows.getLastFocused': {
        const info = isRecord(first) ? first : {};
        const target = this.focusedBrowser();
        if (!target) throw new Error('No last focused window');
        return this.windowInfo(target, info.populate === true);
      }
      case 'action.setBadgeText': {
        if (!isRecord(first) || typeof first.text !== 'string') throw new Error('Invalid badge text');
        this.setActionField(extensionId, first, 'badgeText', first.text.slice(0, 64));
        this.options.refresh();
        return undefined;
      }
      case 'action.setBadgeBackgroundColor': {
        if (!isRecord(first)) throw new Error('Invalid badge color');
        this.setActionField(extensionId, first, 'badgeColor', normalizeBadgeColor(first.color));
        this.options.refresh();
        return undefined;
      }
      case 'action.setTitle': {
        if (!isRecord(first) || typeof first.title !== 'string') throw new Error('Invalid action title');
        this.setActionField(extensionId, first, 'title', first.title.slice(0, 512));
        this.options.refresh();
        return undefined;
      }
      case 'action.setPopup':
        return undefined;
      case 'cookies.get':
        return this.cookieGet(first);
      case 'cookies.getAll':
        return this.cookieGetAll(first);
      case 'cookies.set':
        return this.cookieSet(first);
      case 'cookies.remove':
        return this.cookieRemove(first);
      case 'cookies.getAllCookieStores':
        return this.cookieStores();
      case 'permissions.contains':
      case 'permissions.request':
        return this.permissionsContains(extension, first);
      case 'permissions.getAll':
        return this.extensionAllPermissions(extension);
      default:
        throw new Error('Unsupported extension API: ' + methodRaw);
    }
  }
}

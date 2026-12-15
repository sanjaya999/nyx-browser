import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Thumbnails } from './thumbnails';

const HISTORY_LIMIT = 1000;

export function isMode(value: unknown): value is Mode {
  return value === 'strict' || value === 'standard' || value === 'off';
}

/** Only remote https favicons are kept; the shell loads them without a referrer. */
export function safeIcon(icon: unknown): icon is string {
  return typeof icon === 'string' && icon.length <= 2048 && /^https:\/\/[^\s"'<>]+$/.test(icon);
}

export interface SavedExtension {
  source?: 'store' | 'crx';
  unsupported?: string[];
  id: string; directory: string; digest: string; key: string; name: string; version: string; enabled: boolean;
}

export class Storage {
  extensions: SavedExtension[] = [];
  logins: { origin: string; username: string; secret: string }[] = [];
  bookmarks: Entry[] = [];
  history: Entry[] = [];
  modes: Record<string, Mode> = {};
  settings = {
    extensionUpdates: true, autoUpdate: true, suggestions: true, rememberHistory: true, autofill: true,
    keepAlive: true,
    closeToTrayWhilePlaying: process.platform === 'win32',
    memorySaver: true,
    bookmarksBar: true, confirmClose: true, restoreSession: true,
    engine: 'DuckDuckGo' as Engine,
  };
  readonly thumbnails: Thumbnails;
  private file?: string;

  // No directory means an in-memory private profile.
  constructor(readonly directory?: string) {
    this.thumbnails = new Thumbnails(directory);
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, 'browser.json');
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'));
      const entries = (items: unknown): Entry[] => Array.isArray(items)
        ? items.filter(e => typeof e?.title === 'string' && typeof e.url === 'string' && /^https?:\/\//.test(e.url))
          .map(e => safeIcon(e.icon) ? { url: e.url, title: e.title, icon: e.icon } : { url: e.url, title: e.title })
        : [];
      if (Array.isArray(data.logins)) this.logins = data.logins.filter((l: any) =>
        typeof l?.origin === 'string' && typeof l.username === 'string' && typeof l.secret === 'string');
      if (Array.isArray(data.extensions)) this.extensions = data.extensions.filter((e: SavedExtension) =>
        e && typeof e.enabled === 'boolean' && [e.id, e.directory, e.digest, e.key, e.name, e.version]
          .every(field => typeof field === 'string') && /^[a-p]{32}$/.test(e.id) && /^[a-f0-9]{64}$/.test(e.digest));
      this.bookmarks = entries(data.bookmarks);
      this.history = entries(data.history).slice(0, HISTORY_LIMIT);
      if (data.modes && typeof data.modes === 'object') {
        for (const [host, mode] of Object.entries(data.modes)) {
          if (isMode(mode)) this.modes[host] = mode;
        }
      }
      for (const key of ['extensionUpdates', 'autoUpdate', 'suggestions', 'rememberHistory', 'autofill', 'keepAlive', 'closeToTrayWhilePlaying', 'memorySaver', 'bookmarksBar', 'confirmClose', 'restoreSession'] as const) {
        if (typeof data.settings?.[key] === 'boolean') this.settings[key] = data.settings[key];
      }
      if (data.settings?.engine === 'Google') this.settings.engine = 'Google';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Cannot read profile', error);
    }
  }

  mode(host: string): Mode {
    return isMode(this.modes[host]) ? this.modes[host] : 'strict';
  }

  recordVisit(entry: Entry) {
    if (!this.settings.rememberHistory || !this.file) return;
    try {
      const url = new URL(entry.url);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    } catch { return; }
    this.history = this.history.filter(e => e.url !== entry.url);
    this.history.unshift(entry);
    this.save();
  }

  suggest(input: string) {
    if (!this.settings.suggestions || !this.file) return [];
    const term = input.trim().toLowerCase();
    const matches = new Map<string, Entry>();
    for (const item of [...this.history, ...this.bookmarks]) {
      if (matches.has(item.url)) continue;
      let decoded = item.url;
      try { decoded = decodeURIComponent(item.url.replace(/\+/g, ' ')); } catch { /* Keep raw URL. */ }
      if ([item.title, item.url, decoded].some(v => v.toLowerCase().includes(term))) matches.set(item.url, item);
      if (matches.size === 5) break;
    }
    return [...matches.values()];
  }

  save() {
    if (this.history.length > HISTORY_LIMIT) this.history.length = HISTORY_LIMIT;
    if (!this.file) return;
    const { bookmarks, history, modes, settings } = this;
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ bookmarks, history, modes, settings, logins: this.logins, extensions: this.extensions }), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

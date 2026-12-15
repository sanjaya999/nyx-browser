import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HISTORY_LIMIT = 1000;

export function isMode(value: unknown): value is Mode {
  return value === 'strict' || value === 'standard' || value === 'off';
}

export class Storage {
  bookmarks: Entry[] = [];
  history: Entry[] = [];
  modes: Record<string, Mode> = {};
  settings = {
    keepAlive: true,
    closeToTrayWhilePlaying: process.platform === 'win32',
    memorySaver: true,
    engine: 'DuckDuckGo' as Engine,
  };
  private file?: string;

  // No directory means an in-memory private profile.
  constructor(directory?: string) {
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, 'browser.json');
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'));
      const entries = (items: unknown): Entry[] => Array.isArray(items)
        ? items.filter(e => typeof e?.title === 'string' && typeof e.url === 'string' && /^https?:\/\//.test(e.url))
        : [];
      this.bookmarks = entries(data.bookmarks);
      this.history = entries(data.history).slice(0, HISTORY_LIMIT);
      if (data.modes && typeof data.modes === 'object') {
        for (const [host, mode] of Object.entries(data.modes)) {
          if (isMode(mode)) this.modes[host] = mode;
        }
      }
      for (const key of ['keepAlive', 'closeToTrayWhilePlaying', 'memorySaver'] as const) {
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
    this.history.unshift(entry);
    this.save();
  }

  save() {
    if (this.history.length > HISTORY_LIMIT) this.history.length = HISTORY_LIMIT;
    if (!this.file) return;
    const { bookmarks, history, modes, settings } = this;
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify({ bookmarks, history, modes, settings }), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

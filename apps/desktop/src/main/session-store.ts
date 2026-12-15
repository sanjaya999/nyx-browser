import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { webURL } from './security';

export interface SavedTab { url: string; title: string; pinned?: boolean }
export interface SavedWindow { tabs: SavedTab[]; active: number }

const MAX_WINDOWS = 20;
const MAX_TABS = 500;

function clean(data: unknown): SavedWindow[] {
  if (!Array.isArray(data)) return [];
  const windows: SavedWindow[] = [];
  for (const raw of data.slice(0, MAX_WINDOWS)) {
    if (!raw || !Array.isArray(raw.tabs)) continue;
    const tabs: SavedTab[] = [];
    for (const tab of raw.tabs.slice(0, MAX_TABS)) {
      if (typeof tab?.url !== 'string' || tab.url.length > 32768 || !webURL(tab.url)) continue;
      tabs.push({
        url: tab.url, title: typeof tab.title === 'string' ? tab.title.slice(0, 512) : tab.url,
        ...(tab.pinned === true ? { pinned: true } : {}),
      });
    }
    if (!tabs.length) continue;
    const active = Number.isInteger(raw.active) ? Math.max(0, Math.min(tabs.length - 1, raw.active)) : 0;
    windows.push({ tabs, active });
  }
  return windows;
}

/**
 * Remembers the regular windows' open tabs so the next launch can continue where the user left off.
 * Writes are debounced and stop once the browser starts shutting down, so the
 * windows tearing down do not overwrite the session they belong to.
 */
export class SessionStore {
  private file?: string;
  private last = '';
  private pending?: ReturnType<typeof setTimeout>;
  private queued?: SavedWindow[];
  private frozen = false;

  constructor(directory?: string) {
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, 'session.json');
  }

  load(): SavedWindow[] {
    if (!this.file) return [];
    try {
      const windows = clean(JSON.parse(readFileSync(this.file, 'utf8'))?.windows);
      this.last = JSON.stringify(windows);
      return windows;
    } catch {
      return [];
    }
  }

  save(windows: SavedWindow[], immediate = false) {
    if (!this.file || this.frozen) return;
    this.queued = clean(windows);
    if (immediate) { this.flush(); return; }
    if (!this.pending) this.pending = setTimeout(() => this.flush(), 1000);
  }

  /** Persist the given snapshot now and ignore every later change until the app restarts. */
  freeze(windows?: SavedWindow[]) {
    if (this.frozen) return;
    if (windows) this.queued = clean(windows);
    this.flush();
    this.frozen = true;
  }

  get isFrozen() { return this.frozen; }

  /** A regular window opened again after the last one closed (a private window kept Nyx running). */
  thaw() {
    this.frozen = false;
  }

  private flush() {
    clearTimeout(this.pending);
    this.pending = undefined;
    const windows = this.queued;
    this.queued = undefined;
    if (!windows || !this.file) return;
    const json = JSON.stringify(windows);
    if (json === this.last) return;
    this.last = json;
    try {
      const tmp = this.file + '.tmp';
      writeFileSync(tmp, JSON.stringify({ version: 1, windows }), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (error) {
      console.warn('Cannot save Nyx session', error);
    }
  }
}

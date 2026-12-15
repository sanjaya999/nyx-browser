import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LIMIT = 24;
const MAX_BYTES = 200_000;

export function thumbnailKey(raw: string): string {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) ? url.hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

function validImage(data: unknown): data is string {
  return typeof data === 'string' && data.length <= MAX_BYTES && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(data);
}

/** Small local page previews for the new-tab page, keyed by site. Never leaves the device. */
export class Thumbnails {
  private items = new Map<string, string>();
  private file?: string;
  private pending?: ReturnType<typeof setTimeout>;

  constructor(directory?: string) {
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, 'thumbnails.json');
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'));
      if (data && typeof data === 'object') {
        for (const [key, value] of Object.entries(data).slice(0, LIMIT)) {
          if (/^[a-z0-9.-]{1,253}$/i.test(key) && validImage(value)) this.items.set(key, value);
        }
      }
    } catch { /* No previews yet. */ }
  }

  get(url: string): string | undefined {
    return this.items.get(thumbnailKey(url));
  }

  set(url: string, data: string) {
    const key = thumbnailKey(url);
    if (!this.file || !key || !validImage(data)) return;
    this.items.delete(key);
    this.items.set(key, data);
    while (this.items.size > LIMIT) this.items.delete(this.items.keys().next().value!);
    this.schedule();
  }

  /** Forget previews for the given sites (hostnames without "www."). */
  forget(sites: Iterable<string>) {
    let changed = false;
    for (const site of sites) changed = this.items.delete(site) || changed;
    if (changed) this.schedule();
  }

  clear() {
    this.items.clear();
    this.schedule();
  }

  private schedule() {
    if (!this.file || this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = undefined;
      try {
        const tmp = this.file + '.tmp';
        writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.items)), { mode: 0o600 });
        renameSync(tmp, this.file!);
      } catch (error) {
        console.warn('Cannot save Nyx thumbnails', error);
      }
    }, 2000);
  }
}

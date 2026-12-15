import { existsSync } from 'node:fs';
import { secureDownload, webURL } from './security';
import { shell, type DownloadItem, type Session } from 'electron';

const LIST_LIMIT = 100;

export type DownloadEvent = 'started' | 'completed' | 'failed';

interface DownloadRecord { info: DownloadInfo; item?: DownloadItem; path?: string; url?: string }

export class Downloads {
  private next = 0;
  private items = new Map<number, DownloadRecord>();

  readonly dispose: () => void;

  /**
   * @param changed called on every progress update.
   * @param notify called once when a download starts and once when it finishes, for a toast.
   */
  constructor(private session: Session, changed: () => void,
    notify?: (event: DownloadEvent, info: DownloadInfo) => void) {
    const detach = new Set<() => void>();
    const start = (event: Electron.Event, item: DownloadItem) => {
      if (!secureDownload(item.getURLChain(), item.getFilename())) {
        event.preventDefault();
        return;
      }
      const id = ++this.next;
      const info: DownloadInfo = { id, name: item.getFilename(), received: 0, total: item.getTotalBytes(), status: 'progressing' };
      const source = webURL(item.getURL() ?? '');
      const record: DownloadRecord = { info, item, url: source?.protocol === 'https:' ? source.href : undefined };
      this.items.set(id, record);
      const updated = (_: Electron.Event, status: string) => {
        Object.assign(info, { status, received: item.getReceivedBytes(), total: item.getTotalBytes(), paused: item.isPaused() });
        changed();
      };
      const done = (_: Electron.Event, status: string) => {
        cleanup();
        Object.assign(info, { status, received: item.getReceivedBytes(), paused: false });
        record.item = undefined;
        if (status === 'completed') record.path = item.getSavePath();
        this.prune();
        changed();
        notify?.(status === 'completed' ? 'completed' : 'failed', this.view(record));
      };
      const cleanup = () => {
        item.removeListener('updated', updated);
        item.removeListener('done', done);
        detach.delete(cleanup);
      };
      detach.add(cleanup);
      item.on('updated', updated);
      item.once('done', done);
      changed();
      notify?.('started', this.view(record));
    };
    session.on('will-download', start);
    this.dispose = () => {
      session.removeListener('will-download', start);
      for (const cleanup of detach) cleanup();
      this.items.clear();
    };
  }

  private view(record: DownloadRecord, checkFiles = false): DownloadInfo {
    const { info } = record;
    const finished = info.status !== 'progressing';
    return {
      ...info,
      ...(info.status === 'completed' && checkFiles ? { exists: !!record.path && existsSync(record.path) } : {}),
      ...(finished && info.status !== 'completed' && record.url ? { retry: true } : {}),
    };
  }

  /** Newest first. `checkFiles` also reports whether finished files are still on disk (for the panel only). */
  list(checkFiles = false) { return Array.from(this.items.values(), record => this.view(record, checkFiles)).reverse(); }

  /** Keep the list bounded: drop the oldest finished entries first. */
  private prune() {
    for (const [id, record] of this.items) {
      if (this.items.size <= LIST_LIMIT) break;
      if (!record.item) this.items.delete(id);
    }
  }

  run(command: DownloadCommand, id: number): boolean {
    const record = this.items.get(id);
    if (!record) return false;
    const { item, path } = record;
    switch (command) {
      case 'cancel': item?.cancel(); return !!item;
      case 'pause':
        if (!item || item.isPaused()) return false;
        item.pause();
        record.info.paused = true;
        return true;
      case 'resume':
        if (!item || !item.canResume()) return false;
        item.resume();
        record.info.paused = false;
        return true;
      case 'reveal':
        if (!path || !existsSync(path)) return false;
        shell.showItemInFolder(path);
        return true;
      case 'open':
        if (!path || !existsSync(path)) return false;
        void shell.openPath(path).catch(() => {});
        return true;
      case 'retry':
        if (item || record.info.status === 'completed' || !record.url) return false;
        this.items.delete(id);
        this.session.downloadURL(record.url);
        return true;
      case 'remove':
        // Removing an entry never deletes the file; in-progress downloads must be cancelled first.
        if (item) return false;
        return this.items.delete(id);
      default: return false;
    }
  }

  /** Remove every finished entry from the list, like Chrome's "Clear all". Files stay on disk. */
  clearFinished() {
    let removed = 0;
    for (const [id, record] of this.items) if (!record.item && this.items.delete(id)) removed++;
    return removed;
  }

  cancel(id: number) { this.run('cancel', id); }
  reveal(id: number) { this.run('reveal', id); }
}

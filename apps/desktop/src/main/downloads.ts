import { secureDownload } from './security';
import { shell, type DownloadItem, type Session } from 'electron';

export class Downloads {
  private next = 0;
  private items = new Map<number, { info: DownloadInfo; item?: DownloadItem; path?: string }>();

  readonly dispose: () => void;

  constructor(session: Session, changed: () => void) {
    const detach = new Set<() => void>();
    const start = (event: Electron.Event, item: DownloadItem) => {
      if (!secureDownload(item.getURLChain(), item.getFilename())) {
        event.preventDefault();
        return;
      }
      const id = ++this.next;
      const info = { id, name: item.getFilename(), received: 0, total: item.getTotalBytes(), status: 'progressing' };
      this.items.set(id, { info, item });
      const updated = (_: Electron.Event, status: string) => {
        Object.assign(info, { status, received: item.getReceivedBytes(), total: item.getTotalBytes() });
        changed();
      };
      const done = (_: Electron.Event, status: string) => {
        cleanup();
        Object.assign(info, { status, received: item.getReceivedBytes() });
        this.items.set(id, { info, path: status === 'completed' ? item.getSavePath() : undefined });
        changed();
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
    };
    session.on('will-download', start);
    this.dispose = () => {
      session.removeListener('will-download', start);
      for (const cleanup of detach) cleanup();
      this.items.clear();
    };
  }

  list() { return Array.from(this.items.values(), x => x.info).reverse(); }
  cancel(id: number) { this.items.get(id)?.item?.cancel(); }
  reveal(id: number) {
    const path = this.items.get(id)?.path;
    if (path) shell.showItemInFolder(path);
  }
}

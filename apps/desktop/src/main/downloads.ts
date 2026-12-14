import { shell, type DownloadItem, type Session } from 'electron';

export class Downloads {
  private next = 0;
  private items = new Map<number, { info: DownloadInfo; item?: DownloadItem; path?: string }>();

  readonly dispose: () => void;

  constructor(session: Session, changed: () => void) {
    const start = (_: Electron.Event, item: DownloadItem) => {
      const id = ++this.next;
      const info = { id, name: item.getFilename(), received: 0, total: item.getTotalBytes(), status: 'progressing' };
      this.items.set(id, { info, item });
      item.on('updated', (_, status) => {
        Object.assign(info, { status, received: item.getReceivedBytes(), total: item.getTotalBytes() });
        changed();
      });
      item.once('done', (_, status) => {
        Object.assign(info, { status, received: item.getReceivedBytes() });
        this.items.set(id, { info, path: status === 'completed' ? item.getSavePath() : undefined });
        changed();
      });
      changed();
    };
    session.on('will-download', start);
    this.dispose = () => session.removeListener('will-download', start);
  }

  list() { return Array.from(this.items.values(), x => x.info).reverse(); }
  cancel(id: number) { this.items.get(id)?.item?.cancel(); }
  reveal(id: number) {
    const path = this.items.get(id)?.path;
    if (path) shell.showItemInFolder(path);
  }
}

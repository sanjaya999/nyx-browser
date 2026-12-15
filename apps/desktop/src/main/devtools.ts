import { WebContentsView, type BrowserWindow, type Rectangle, type WebContents } from 'electron';

export const DEVTOOLS_WIDTH_RATIO = 0.42;
export const DEVTOOLS_MIN_WIDTH = 320;
export const DEVTOOLS_MAX_WIDTH = 720;
const DEVTOOLS_MIN_PAGE_WIDTH = 280;

/** Right-docked DevTools width: ~42% of available space, clamped to sensible bounds. */
export function dockedDevToolsWidth(availableWidth: number): number {
  const available = Math.max(0, Math.floor(availableWidth));
  const preferred = Math.max(DEVTOOLS_MIN_WIDTH, Math.round(available * DEVTOOLS_WIDTH_RATIO));
  const upper = Math.min(DEVTOOLS_MAX_WIDTH, Math.max(0, available - DEVTOOLS_MIN_PAGE_WIDTH));
  return Math.max(0, Math.min(preferred, upper));
}

/**
 * Owns a single DevTools WebContentsView docked on the right side of a
 * BrowserWindow. Electron renders the DevTools frontend directly inside the
 * supplied WebContents (via setDevToolsWebContents + openDevTools({mode:'detach'}))
 * so DevTools never leaves the Nyx window, even when detached from native docking.
 */
export class DockedDevTools {
  private view: WebContentsView | null = null;
  private host: WebContents | null = null;
  private hostTabId: number | null = null;
  private closedListener: (() => void) | null = null;

  constructor(
    private readonly win: BrowserWindow,
    private readonly onLayoutChange: () => void,
  ) {}

  get isOpen(): boolean {
    return !!this.view && !!this.host && !this.view.webContents.isDestroyed();
  }

  get tabId(): number | null {
    return this.hostTabId;
  }

  open(tabId: number, wc: WebContents): void {
    if (this.host === wc && this.view && !this.view.webContents.isDestroyed()) {
      this.focus();
      return;
    }
    if (this.host || this.view) this.close();
    const view = new WebContentsView();
    view.setBackgroundColor('#101114');
    this.win.contentView.addChildView(view);
    this.view = view;
    this.host = wc;
    this.hostTabId = tabId;
    const onClosed = () => {
      if (this.host === wc) this.close(false);
    };
    this.closedListener = onClosed;
    wc.on('devtools-closed', onClosed);
    wc.setDevToolsWebContents(view.webContents);
    wc.openDevTools({ mode: 'detach' });
    this.onLayoutChange();
    view.webContents.focus();
  }

  close(closeHostDevTools = true): void {
    const host = this.host;
    const view = this.view;
    const listener = this.closedListener;
    this.host = null;
    this.view = null;
    this.hostTabId = null;
    this.closedListener = null;
    if (!host && !view) return;
    if (host && listener) host.removeListener('devtools-closed', listener);
    if (host && !host.isDestroyed() && closeHostDevTools) {
      try { host.closeDevTools(); } catch { /* host may be tearing down */ }
    }
    if (view) {
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
      const dwc = view.webContents;
      if (dwc && !dwc.isDestroyed()) {
        dwc.removeAllListeners();
        dwc.close();
      }
    }
    this.onLayoutChange();
  }

  dispose(): void {
    this.close();
  }

  focus(): void {
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.focus();
  }

  setBounds(bounds: Rectangle): void {
    if (this.view) this.view.setBounds(bounds);
  }
}

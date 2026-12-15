import { WebContentsView, type BrowserWindow } from 'electron';

/**
 * Transient notifications ("Bookmark added", "Download finished"). Page views are layered above the
 * toolbar document, so a toast drawn by the toolbar would be hidden behind the page. Instead a tiny
 * script-less view is stacked on top for a few seconds and destroyed afterwards. Its only inputs are
 * two links that main intercepts; nothing is ever loaded from the network.
 */
export const TOAST_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
export const TOAST_ACTION = 'nyx://toast/action';
export const TOAST_DISMISS = 'nyx://toast/dismiss';
export const TOAST_HEIGHT = 68;
const MIN_WIDTH = 240;
const MAX_WIDTH = 480;

export interface ToastAction { label: string; run: () => void }

const escapeHTML = (text: string) => text.replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export function toastText(text: string) {
  return text.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** Rough width so the transparent view covers as little of the page as possible. */
export function toastWidth(text: string, action?: string) {
  return Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, 84 + text.length * 7.2 + (action ? 24 + action.length * 7.5 : 0))));
}

export function toastPage(text: string, action?: string) {
  const button = action ? `<a href="${TOAST_ACTION}">${escapeHTML(toastText(action).slice(0, 24))}</a>` : '';
  return `<!doctype html><html lang="en"><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${TOAST_CSP}"><title>Nyx</title><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}
body{display:flex;align-items:flex-end;justify-content:center;font:13px/1.3 system-ui,"Segoe UI",sans-serif;
  -webkit-font-smoothing:antialiased;user-select:none;color-scheme:dark}
.toast{display:flex;align-items:center;gap:2px;max-width:calc(100% - 20px);margin:0 10px 14px;padding:5px 5px 5px 16px;
  min-height:42px;box-sizing:border-box;border-radius:21px;background:#23253a;color:#eceef5;border:1px solid #393d5c;
  box-shadow:0 8px 24px #00000080;animation:in .16s ease-out}
@keyframes in{from{transform:translateY(10px);opacity:0}}
span{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;padding-right:8px}
a{flex:none;color:#c3c9ff;text-decoration:none;font-weight:600;padding:7px 12px;border-radius:16px}
a:hover{background:#8b96ff2e}a:focus-visible{outline:2px solid #8b96ff}
a.x{color:#9aa0b2;font-weight:400;padding:7px 10px}
</style><div class="toast" role="status" aria-live="polite"><span>${escapeHTML(toastText(text))}</span>${button}` +
    `<a class="x" href="${TOAST_DISMISS}" title="Dismiss" aria-label="Dismiss">✕</a></div></html>`;
}

export class Toasts {
  private view?: WebContentsView;
  private timer?: ReturnType<typeof setTimeout>;
  private action?: () => void;
  private width = MIN_WIDTH;

  /** `area` is the page region (below the toolbar, left of any side panel). */
  constructor(private win: BrowserWindow, private area: () => { x: number; y: number; width: number; height: number }) {}

  get visible() { return !!this.view; }

  show(message: string, action?: ToastAction, duration = action ? 8000 : 4000) {
    const text = toastText(message);
    if (!text || this.win.isDestroyed()) return;
    const view = this.view ?? this.create();
    this.action = action?.run;
    this.width = toastWidth(text, action?.label);
    // Re-adding moves the view above any page view attached since.
    this.win.contentView.addChildView(view);
    this.layout();
    view.setVisible(true);
    void view.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(toastPage(text, action?.label)))
      .catch(() => {});
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(), duration);
  }

  private create() {
    const view = new WebContentsView({ webPreferences: {
      session: this.win.webContents.session, sandbox: true, contextIsolation: true, nodeIntegration: false,
      javascript: false, webSecurity: true, spellcheck: false, webviewTag: false,
    } });
    view.setBackgroundColor('#00000000');
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => {
      event.preventDefault();
      const run = event.url === TOAST_ACTION ? this.action : undefined;
      // Never tear a WebContents down from inside its own event.
      setImmediate(() => {
        if (this.view === view) this.hide();
        try { run?.(); } catch (error) { console.warn('Nyx toast action failed', error); }
      });
    });
    this.view = view;
    return view;
  }

  layout() {
    const view = this.view;
    if (!view || this.win.isDestroyed()) return;
    const area = this.area();
    const width = Math.max(1, Math.min(this.width, area.width));
    const height = Math.max(1, Math.min(TOAST_HEIGHT, area.height));
    view.setBounds({
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height), width, height,
    });
  }

  hide() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.action = undefined;
    const view = this.view;
    this.view = undefined;
    if (!view) return;
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
    const wc = view.webContents;
    if (!wc.isDestroyed()) {
      wc.removeAllListeners();
      wc.close();
    }
  }

  dispose() { this.hide(); }
}

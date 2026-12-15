import type { MenuItemConstructorOptions, WebContents } from 'electron';
import type { TabManager } from './tab-manager';

/** The parts of a window's tabs the tab-strip menu drives, so the menu can be tested without Electron views. */
export type TabMenuTarget = Pick<TabManager, 'tabs' | 'order' | 'canReopen' | 'newTabRight' | 'reloadTab' |
  'duplicate' | 'setPinned' | 'isMuted' | 'toggleSiteMuted' | 'close' | 'closeOthers' | 'closeToRight' | 'reopen'>;

/** Chrome's tab right-click menu. `done` runs after every action so the toolbar redraws at once. */
export function tabMenuTemplate(t: TabMenuTarget, id: number, done: () => void = () => {}): MenuItemConstructorOptions[] {
  const tab = t.tabs.get(id);
  if (!tab) return [];
  const run = (action: () => unknown) => () => { action(); done(); };
  const ids = t.order;
  const index = ids.indexOf(id);
  const unpinned = (other: number) => !t.tabs.get(other)?.pinned;
  const others = ids.some(other => other !== id && unpinned(other));
  const right = ids.slice(index + 1).some(unpinned);
  const site = /^https?:/.test(tab.url);
  const muted = t.isMuted(id);
  return [
    { label: 'New tab to the right', click: run(() => t.newTabRight(id)) },
    { type: 'separator' },
    { label: 'Reload', click: run(() => t.reloadTab(id)) },
    { label: 'Duplicate', click: run(() => t.duplicate(id)) },
    { label: tab.pinned ? 'Unpin' : 'Pin', click: run(() => t.setPinned(id, !tab.pinned)) },
    { label: muted ? (site ? 'Unmute site' : 'Unmute tab') : (site ? 'Mute site' : 'Mute tab'),
      click: run(() => t.toggleSiteMuted(id)) },
    { type: 'separator' },
    { label: 'Close', accelerator: 'CmdOrCtrl+W', registerAccelerator: false, click: run(() => t.close(id)) },
    { label: 'Close other tabs', enabled: others, click: run(() => t.closeOthers(id)) },
    { label: 'Close tabs to the right', enabled: right, click: run(() => t.closeToRight(id)) },
    { type: 'separator' },
    { label: 'Reopen closed tab', accelerator: 'CmdOrCtrl+Shift+T', registerAccelerator: false,
      enabled: t.canReopen, click: run(() => t.reopen()) },
  ];
}

type EditContents = Pick<WebContents, 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'delete' | 'selectAll'>;

/** Text-field menu for the toolbar's own inputs. `pasteAndGo` adds Chrome's address-bar shortcut. */
export function editMenuTemplate(wc: EditContents, flags: Partial<Electron.EditFlags> = {},
  pasteAndGo?: { label: string; go: () => void }): MenuItemConstructorOptions[] {
  const allowed = (flag: boolean | undefined) => flag !== false;
  return [
    { label: 'Undo', enabled: allowed(flags.canUndo), click: () => wc.undo() },
    { label: 'Redo', enabled: allowed(flags.canRedo), click: () => wc.redo() },
    { type: 'separator' },
    { label: 'Cut', enabled: allowed(flags.canCut), click: () => wc.cut() },
    { label: 'Copy', enabled: allowed(flags.canCopy), click: () => wc.copy() },
    { label: 'Paste', enabled: allowed(flags.canPaste), click: () => wc.paste() },
    ...(pasteAndGo ? [{ label: pasteAndGo.label, click: pasteAndGo.go }] : []),
    { label: 'Delete', enabled: allowed(flags.canDelete), click: () => wc.delete() },
    { type: 'separator' },
    { label: 'Select all', enabled: allowed(flags.canSelectAll), click: () => wc.selectAll() },
  ];
}

/** "Paste and go" for a URL, "Paste and search" for anything else, or nothing for an empty clipboard. */
export function pasteAndGoLabel(text: string): string | undefined {
  const value = text.trim();
  if (!value || value.length > 32768) return;
  const looksLikeAddress = /^https?:\/\//i.test(value) ||
    (!/\s/.test(value) && /^(?:localhost|\[[\da-f:]+\]|[^\s/:?#]+\.[^\s/:?#]+)(?::\d+)?(?:[/?#]|$)/i.test(value));
  return looksLikeAddress ? 'Paste and go' : 'Paste and search';
}

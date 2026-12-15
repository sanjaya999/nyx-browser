import { clipboard, dialog, Menu, type BrowserWindow, type WebContents } from 'electron';
import { transport, viewSourceURL, webURL } from './security';

export interface ContextMenuOptions {
  engine: Engine;
  openInNewTab: (url: string) => void;
  openInPrivateWindow?: (url: string) => void;
  openDevTools?: () => void;
  window?: BrowserWindow | null;
}

export function searchURL(query: string, engine: Engine): string {
  const encoded = encodeURIComponent(query);
  return engine === 'Google'
    ? `https://www.google.com/search?q=${encoded}`
    : `https://duckduckgo.com/?q=${encoded}`;
}

function safeDownload(wc: WebContents, raw: string): void {
  const url = webURL(raw);
  if (!url) return;
  // Nyx upgrades public HTTP pages; keep downloads on HTTPS where possible.
  const target = transport(url.href, true, 'GET').redirectURL ?? url.href;
  wc.downloadURL(target);
}

function suggestedPageFilename(pageURL: string): string {
  try {
    const host = new URL(pageURL).hostname.replace(/[^a-zA-Z0-9.-]/g, '_').slice(0, 80);
    return (host || 'page') + '.html';
  } catch {
    return 'page.html';
  }
}

export async function savePageAs(
  win: BrowserWindow | null | undefined,
  wc: WebContents,
  pageURL: string,
): Promise<void> {
  const options: Electron.SaveDialogOptions = {
    title: 'Save page as',
    defaultPath: suggestedPageFilename(pageURL),
    filters: [{ name: 'Webpage', extensions: ['html', 'htm'] }],
  };
  const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath || wc.isDestroyed()) return;
  await wc.savePage(result.filePath, 'HTMLComplete');
}

export function buildContextMenuTemplate(
  params: Electron.ContextMenuParams,
  wc: WebContents,
  options: ContextMenuOptions,
): Electron.MenuItemConstructorOptions[] {
  const template: Electron.MenuItemConstructorOptions[] = [];
  const push = (items: Electron.MenuItemConstructorOptions[]) => {
    if (!items.length) return;
    if (template.length) template.push({ type: 'separator' });
    template.push(...items);
  };

  const link = params.linkURL ? webURL(params.linkURL) : undefined;
  if (link) {
    const items: Electron.MenuItemConstructorOptions[] = [
      { label: 'Open link in new tab', click: () => options.openInNewTab(link.href) },
    ];
    if (options.openInPrivateWindow) {
      items.push({ label: 'Open link in new private window', click: () => options.openInPrivateWindow!(link.href) });
    }
    items.push(
      { label: 'Copy link address', click: () => clipboard.writeText(link.href) },
      { label: 'Save link as...', click: () => safeDownload(wc, link.href) },
    );
    push(items);
  }

  const mediaType = params.mediaType;
  if (mediaType === 'image') {
    const src = params.srcURL ? webURL(params.srcURL) : undefined;
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (src) {
      items.push(
        { label: 'Open image in new tab', click: () => options.openInNewTab(src.href) },
        { label: 'Save image as...', click: () => safeDownload(wc, src.href) },
      );
    }
    items.push({ label: 'Copy image', click: () => wc.copyImageAt(params.x, params.y) });
    if (src) items.push({ label: 'Copy image address', click: () => clipboard.writeText(src.href) });
    push(items);
  } else if (mediaType === 'video' || mediaType === 'audio') {
    const src = params.srcURL ? webURL(params.srcURL) : undefined;
    if (src) {
      const kind = mediaType;
      push([
        { label: `Open ${kind} in new tab`, click: () => options.openInNewTab(src.href) },
        { label: `Save ${kind} as...`, click: () => safeDownload(wc, src.href) },
        { label: `Copy ${kind} address`, click: () => clipboard.writeText(src.href) },
      ]);
    }
  }

  const isEditable = !!params.isEditable;
  if (isEditable) {
    const word = params.misspelledWord ?? '';
    const suggestions = Array.isArray(params.dictionarySuggestions)
      ? params.dictionarySuggestions.filter(item => typeof item === 'string' && item.length > 0)
      : [];
    const spelling: Electron.MenuItemConstructorOptions[] = suggestions.map(suggestion => ({
      label: suggestion,
      click: () => wc.replaceMisspelling(suggestion),
    }));
    if (word) {
      spelling.push({
        label: 'Add to dictionary',
        click: () => { wc.session?.addWordToSpellCheckerDictionary?.(word); },
      });
    }
    push(spelling);

    const flags = params.editFlags ?? ({} as Electron.EditFlags);
    const allowed = (flag: boolean | undefined) => flag !== false;
    push([
      { label: 'Undo', enabled: allowed(flags.canUndo), click: () => wc.undo() },
      { label: 'Redo', enabled: allowed(flags.canRedo), click: () => wc.redo() },
      { type: 'separator' },
      { label: 'Cut', enabled: allowed(flags.canCut), click: () => wc.cut() },
      { label: 'Copy', enabled: allowed(flags.canCopy), click: () => wc.copy() },
      { label: 'Paste', enabled: allowed(flags.canPaste), click: () => wc.paste() },
      { label: 'Paste as plain text', enabled: allowed(flags.canPaste), click: () => wc.pasteAndMatchStyle() },
      { label: 'Delete', enabled: allowed(flags.canDelete), click: () => wc.delete() },
      { type: 'separator' },
      { label: 'Select all', enabled: allowed(flags.canSelectAll), click: () => wc.selectAll() },
    ]);
  }

  const selection = typeof params.selectionText === 'string' ? params.selectionText.trim() : '';
  if (selection && !isEditable) {
    push([
      { label: 'Copy', click: () => clipboard.writeText(params.selectionText) },
      {
        label: `Search ${options.engine} for "${selection}"`,
        click: () => options.openInNewTab(searchURL(selection, options.engine)),
      },
    ]);
  }

  const isMedia = mediaType === 'image' || mediaType === 'video' || mediaType === 'audio';
  if (!link && !isMedia && !isEditable) {
    const history = wc.navigationHistory;
    const pageActions: Electron.MenuItemConstructorOptions[] = [
      { label: 'Back', enabled: !!history?.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: !!history?.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() },
      { type: 'separator' },
      {
        label: 'Save as...',
        click: () => { void savePageAs(options.window, wc, params.pageURL).catch(() => {}); },
      },
      { label: 'Print...', click: () => wc.print() },
    ];
    const source = params.pageURL ? viewSourceURL(params.pageURL) : undefined;
    if (source) pageActions.push({ label: 'View page source', click: () => options.openInNewTab(source) });
    push(pageActions);
  }

  if (template.length) template.push({ type: 'separator' });
  template.push({
    label: 'Inspect',
    click: () => {
      options.openDevTools?.();
      wc.inspectElement(params.x, params.y);
    },
  });
  return template;
}

export function installContextMenu(
  wc: WebContents,
  options: ContextMenuOptions | (() => ContextMenuOptions),
  win?: BrowserWindow | null,
): () => void {
  const handler = (_event: Electron.Event, params: Electron.ContextMenuParams) => {
    const current = typeof options === 'function' ? options() : options;
    const resolved: ContextMenuOptions = win && !current.window ? { ...current, window: win } : current;
    const template = buildContextMenuTemplate(params, wc, resolved);
    if (!template.length) return;
    const menu = Menu.buildFromTemplate(template);
    if (resolved.window) menu.popup({ window: resolved.window });
    else menu.popup();
  };
  wc.on('context-menu', handler);
  return () => { wc.removeListener('context-menu', handler); };
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { WebContents, BrowserWindow, MenuItemConstructorOptions } from 'electron';
import {
  buildContextMenuTemplate, installContextMenu, savePageAs, searchURL, type ContextMenuOptions,
} from '../src/main/context-menu';
import { isSafeViewSourceURL, viewSourceURL, webURL } from '../src/main/security';

const mocks = vi.hoisted(() => {
  const popup = vi.fn();
  return {
    writeText: vi.fn(),
    showSaveDialog: vi.fn(),
    popup,
    buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => ({ template, popup })),
  };
});

vi.mock('electron', () => ({
  clipboard: { writeText: mocks.writeText },
  dialog: { showSaveDialog: mocks.showSaveDialog },
  Menu: { buildFromTemplate: mocks.buildFromTemplate },
}));

class FakeWebContents extends EventEmitter {
  id = 1;
  session = { addWordToSpellCheckerDictionary: vi.fn() };
  navigationHistory = {
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    goBack: vi.fn(),
    goForward: vi.fn(),
  };
  copyImageAt = vi.fn();
  replaceMisspelling = vi.fn();
  undo = vi.fn();
  redo = vi.fn();
  cut = vi.fn();
  copy = vi.fn();
  paste = vi.fn();
  pasteAndMatchStyle = vi.fn();
  delete = vi.fn();
  selectAll = vi.fn();
  reload = vi.fn();
  print = vi.fn();
  inspectElement = vi.fn();
  downloadURL = vi.fn();
  savePage = vi.fn().mockResolvedValue(undefined);
  isDestroyed = vi.fn(() => false);
}

const EDIT_FLAGS: Electron.EditFlags = {
  canUndo: true, canRedo: true, canCut: true, canCopy: true,
  canPaste: true, canDelete: true, canSelectAll: true, canEditRichly: true,
};

function makeParams(overrides: Partial<Electron.ContextMenuParams> = {}): Electron.ContextMenuParams {
  return {
    x: 10, y: 20, frame: null,
    linkURL: '', linkText: '', pageURL: 'https://example.com/page', frameURL: 'https://example.com/page',
    srcURL: '', mediaType: 'none', hasImageContents: false, isEditable: false,
    selectionText: '', titleText: '', altText: '', suggestedFilename: '',
    selectionRect: { x: 0, y: 0, width: 0, height: 0 }, selectionStartOffset: 0,
    referrerPolicy: 'default', misspelledWord: '', dictionarySuggestions: [],
    frameCharset: 'UTF-8', formControlType: 'none', spellcheckEnabled: true,
    menuSourceType: 'mouse', mediaFlags: {} as Electron.MediaFlags, editFlags: { ...EDIT_FLAGS },
    ...overrides,
  } as Electron.ContextMenuParams;
}

function makeOptions(overrides: Partial<ContextMenuOptions> = {}) {
  const openInNewTab = vi.fn();
  const openInPrivateWindow = vi.fn();
  const openDevTools = vi.fn();
  const options: ContextMenuOptions = {
    engine: 'DuckDuckGo', openInNewTab, openInPrivateWindow, openDevTools, ...overrides,
  };
  return { options, openInNewTab, openInPrivateWindow, openDevTools };
}

const nonSeparators = (template: MenuItemConstructorOptions[]) =>
  template.filter(item => item.type !== 'separator');

function label(template: MenuItemConstructorOptions[], text: string) {
  const item = template.find(entry => entry.label === text);
  expect(item, `menu item "${text}"`).toBeDefined();
  return item!;
}

function click(item: MenuItemConstructorOptions | undefined) {
  expect(item?.click).toBeTypeOf('function');
  (item!.click as () => void)();
}

describe('Chrome-style context menu templates', () => {
  let wc: FakeWebContents;
  let window: BrowserWindow;

  beforeEach(() => {
    wc = new FakeWebContents();
    window = { id: 1 } as unknown as BrowserWindow;
    vi.clearAllMocks();
    mocks.showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' });
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('builds link actions with safe URL validation and optional private window', () => {
    const { options, openInNewTab, openInPrivateWindow } = makeOptions();
    const template = buildContextMenuTemplate(makeParams({
      linkURL: 'https://example.com/docs?q=1#top', linkText: 'Docs',
    }), wc as unknown as WebContents, options);
    const labels = nonSeparators(template).map(item => item.label);
    expect(labels).toEqual(expect.arrayContaining([
      'Open link in new tab', 'Open link in new private window', 'Copy link address', 'Save link as...',
    ]));
    expect(labels).not.toContain('Reload');

    click(label(template, 'Open link in new tab'));
    expect(openInNewTab).toHaveBeenCalledWith('https://example.com/docs?q=1#top');
    click(label(template, 'Open link in new private window'));
    expect(openInPrivateWindow).toHaveBeenCalledWith('https://example.com/docs?q=1#top');
    click(label(template, 'Copy link address'));
    expect(mocks.writeText).toHaveBeenCalledWith('https://example.com/docs?q=1#top');
    click(label(template, 'Save link as...'));
    expect(wc.downloadURL).toHaveBeenCalledWith('https://example.com/docs?q=1#top');
    expect(template.at(-1)?.label).toBe('Inspect');

    const noPrivate = makeOptions({ openInPrivateWindow: undefined });
    const withoutPrivate = buildContextMenuTemplate(makeParams({ linkURL: 'https://example.com/' }),
      wc as unknown as WebContents, noPrivate.options);
    expect(nonSeparators(withoutPrivate).map(item => item.label)).not.toContain('Open link in new private window');
  });

  it('supports image actions, copy image pixels and image address', () => {
    const { options, openInNewTab } = makeOptions();
    const template = buildContextMenuTemplate(makeParams({
      mediaType: 'image', srcURL: 'https://cdn.example.com/pic.png', hasImageContents: true, x: 33, y: 44,
    }), wc as unknown as WebContents, options);
    const labels = nonSeparators(template).map(item => item.label);
    expect(labels).toEqual(expect.arrayContaining([
      'Open image in new tab', 'Save image as...', 'Copy image', 'Copy image address',
    ]));
    expect(labels).not.toContain('Reload');

    click(label(template, 'Open image in new tab'));
    expect(openInNewTab).toHaveBeenCalledWith('https://cdn.example.com/pic.png');
    click(label(template, 'Save image as...'));
    expect(wc.downloadURL).toHaveBeenCalledWith('https://cdn.example.com/pic.png');
    click(label(template, 'Copy image'));
    expect(wc.copyImageAt).toHaveBeenCalledWith(33, 44);
    click(label(template, 'Copy image address'));
    expect(mocks.writeText).toHaveBeenCalledWith('https://cdn.example.com/pic.png');
    expect(template.at(-1)?.label).toBe('Inspect');
  });

  it.each(['video', 'audio'] as const)('supports %s actions with matching labels', mediaType => {
    const { options, openInNewTab } = makeOptions();
    const src = mediaType === 'video' ? 'https://cdn.example.com/movie.mp4' : 'https://cdn.example.com/song.mp3';
    const template = buildContextMenuTemplate(makeParams({
      mediaType, srcURL: src, hasImageContents: false,
    }), wc as unknown as WebContents, options);
    const labels = nonSeparators(template).map(item => item.label);
    expect(labels).toEqual(expect.arrayContaining([
      `Open ${mediaType} in new tab`, `Save ${mediaType} as...`, `Copy ${mediaType} address`,
    ]));
    expect(labels).not.toContain('Reload');

    click(label(template, `Open ${mediaType} in new tab`));
    expect(openInNewTab).toHaveBeenCalledWith(src);
    click(label(template, `Save ${mediaType} as...`));
    expect(wc.downloadURL).toHaveBeenCalledWith(src);
    click(label(template, `Copy ${mediaType} address`));
    expect(mocks.writeText).toHaveBeenCalledWith(src);
  });

  it('builds editable actions with spellcheck suggestions and respects edit flags', () => {
    const { options, openInNewTab } = makeOptions();
    const template = buildContextMenuTemplate(makeParams({
      isEditable: true,
      misspelledWord: 'teh',
      dictionarySuggestions: ['the', 'tea'],
      editFlags: { ...EDIT_FLAGS, canUndo: false, canPaste: false, canDelete: false },
    }), wc as unknown as WebContents, options);
    const labels = nonSeparators(template).map(item => item.label);
    expect(labels).toEqual(expect.arrayContaining([
      'the', 'tea', 'Add to dictionary', 'Undo', 'Redo', 'Cut', 'Copy', 'Paste',
      'Paste as plain text', 'Delete', 'Select all',
    ]));
    expect(labels).not.toContain('Reload');
    expect(labels).not.toContain('View page source');

    click(label(template, 'the'));
    expect(wc.replaceMisspelling).toHaveBeenCalledWith('the');
    click(label(template, 'tea'));
    expect(wc.replaceMisspelling).toHaveBeenLastCalledWith('tea');
    click(label(template, 'Add to dictionary'));
    expect(wc.session.addWordToSpellCheckerDictionary).toHaveBeenCalledWith('teh');

    expect(label(template, 'Undo').enabled).toBe(false);
    expect(label(template, 'Paste').enabled).toBe(false);
    expect(label(template, 'Paste as plain text').enabled).toBe(false);
    expect(label(template, 'Delete').enabled).toBe(false);
    expect(label(template, 'Redo').enabled).toBe(true);
    expect(label(template, 'Copy').enabled).toBe(true);

    click(label(template, 'Redo')); expect(wc.redo).toHaveBeenCalledOnce();
    click(label(template, 'Cut')); expect(wc.cut).toHaveBeenCalledOnce();
    click(label(template, 'Copy')); expect(wc.copy).toHaveBeenCalledOnce();
    click(label(template, 'Paste as plain text')); expect(wc.pasteAndMatchStyle).toHaveBeenCalledOnce();
    click(label(template, 'Select all')); expect(wc.selectAll).toHaveBeenCalledOnce();
    expect(openInNewTab).not.toHaveBeenCalled();
  });

  it('omits spellcheck section when there is no misspelled word', () => {
    const { options } = makeOptions();
    const template = buildContextMenuTemplate(makeParams({ isEditable: true }),
      wc as unknown as WebContents, options);
    const labels = nonSeparators(template).map(item => item.label);
    expect(labels).not.toContain('Add to dictionary');
    expect(labels).toContain('Undo');
  });

  it.each(['DuckDuckGo', 'Google'] as const)('builds selection copy and %s search in a new tab', engine => {
    const { options, openInNewTab } = makeOptions({ engine });
    const template = buildContextMenuTemplate(makeParams({
      selectionText: '  cats & dogs  ', pageURL: 'https://example.com/page',
    }), wc as unknown as WebContents, options);
    const labels = nonSeparators(template).map(item => item.label);
    const searchLabel = `Search ${engine} for "cats & dogs"`;
    expect(labels).toContain('Copy');
    expect(labels).toContain(searchLabel);
    expect(labels).toContain('Reload');

    click(label(template, 'Copy'));
    expect(mocks.writeText).toHaveBeenCalledWith('  cats & dogs  ');
    click(label(template, searchLabel));
    expect(openInNewTab).toHaveBeenCalledWith(searchURL('cats & dogs', engine));
    expect(openInNewTab).toHaveBeenCalledWith(engine === 'Google'
      ? 'https://www.google.com/search?q=cats%20%26%20dogs'
      : 'https://duckduckgo.com/?q=cats%20%26%20dogs');

    const blank = buildContextMenuTemplate(makeParams({ selectionText: '   \n\t ' }),
      wc as unknown as WebContents, options);
    expect(nonSeparators(blank).map(item => item.label)).not.toContain('Copy');
  });

  it('adds page actions on plain pages and wire navigation, save, print, source and inspect', async () => {
    const { options, openInNewTab, openDevTools } = makeOptions();
    wc.navigationHistory.canGoBack.mockReturnValue(true);
    wc.navigationHistory.canGoForward.mockReturnValue(false);
    const template = buildContextMenuTemplate(makeParams({
      pageURL: 'https://example.com/page', x: 7, y: 8,
    }), wc as unknown as WebContents, { ...options, window });
    const labels = nonSeparators(template).map(item => item.label);
    expect(labels).toEqual(expect.arrayContaining([
      'Back', 'Forward', 'Reload', 'Save as...', 'Print...', 'View page source', 'Inspect',
    ]));
    expect(label(template, 'Back').enabled).toBe(true);
    expect(label(template, 'Forward').enabled).toBe(false);

    click(label(template, 'Back')); expect(wc.navigationHistory.goBack).toHaveBeenCalledOnce();
    click(label(template, 'Forward')); expect(wc.navigationHistory.goForward).toHaveBeenCalledOnce();
    click(label(template, 'Reload')); expect(wc.reload).toHaveBeenCalledOnce();
    click(label(template, 'Print...')); expect(wc.print).toHaveBeenCalledOnce();
    click(label(template, 'View page source'));
    expect(openInNewTab).toHaveBeenCalledWith('view-source:https://example.com/page');

    click(label(template, 'Inspect'));
    expect(openDevTools).toHaveBeenCalledOnce();
    expect(wc.inspectElement).toHaveBeenCalledWith(7, 8);
    expect(template.at(-1)?.label).toBe('Inspect');

    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '/tmp/page.html' });
    click(label(template, 'Save as...'));
    await vi.waitFor(() => expect(wc.savePage).toHaveBeenCalledWith('/tmp/page.html', 'HTMLComplete'));
    expect(mocks.showSaveDialog).toHaveBeenCalledWith(window, expect.objectContaining({
      defaultPath: 'example.com.html',
      filters: [{ name: 'Webpage', extensions: ['html', 'htm'] }],
    }));
  });

  it('does not save or write when the save dialog is cancelled', async () => {
    await savePageAs(null, wc as unknown as WebContents, 'https://example.com/');
    expect(wc.savePage).not.toHaveBeenCalled();
    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '' });
    await savePageAs(null, wc as unknown as WebContents, 'https://example.com/');
    expect(wc.savePage).not.toHaveBeenCalled();
  });

  it('filters unsafe links, media sources and page URLs (javascript:, file:, credentials)', () => {
    const unsafeValues = [
      'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<h1>x</h1>',
      'https://user:pass@example.com/', 'nyx://newtab/',
    ];
    for (const unsafe of unsafeValues) {
      expect(webURL(unsafe)).toBeUndefined();
      expect(viewSourceURL(unsafe)).toBeUndefined();
      expect(isSafeViewSourceURL('view-source:' + unsafe)).toBe(false);
    }
    expect(viewSourceURL('https://example.com/a')).toBe('view-source:https://example.com/a');
    expect(isSafeViewSourceURL('view-source:https://example.com/a')).toBe(true);
    expect(isSafeViewSourceURL('view-source:view-source:https://example.com/')).toBe(false);

    for (const unsafe of unsafeValues) {
      const { options, openInNewTab, openInPrivateWindow } = makeOptions();
      const template = buildContextMenuTemplate(makeParams({
        linkURL: unsafe, srcURL: unsafe, mediaType: 'image', pageURL: unsafe,
      }), wc as unknown as WebContents, options);
      const labels = nonSeparators(template).map(item => item.label);
      expect(labels).not.toContain('Open link in new tab');
      expect(labels).not.toContain('Open link in new private window');
      expect(labels).not.toContain('Copy link address');
      expect(labels).not.toContain('Save link as...');
      expect(labels).not.toContain('Open image in new tab');
      expect(labels).not.toContain('Save image as...');
      expect(labels).not.toContain('Copy image address');
      expect(labels).not.toContain('View page source');
      expect(labels).not.toContain('Reload');
      // Pixel copy and Inspect remain safe actions on an image.
      expect(labels).toContain('Copy image');
      expect(labels).toContain('Inspect');
      expect(template.at(-1)?.label).toBe('Inspect');
      click(label(template, 'Copy image'));
      expect(wc.copyImageAt).toHaveBeenCalledWith(10, 20);
      expect(openInNewTab).not.toHaveBeenCalled();
      expect(openInPrivateWindow).not.toHaveBeenCalled();
      expect(wc.downloadURL).not.toHaveBeenCalled();
      expect(mocks.writeText).not.toHaveBeenCalled();
      vi.clearAllMocks();
    }
  });

  it('omits URL-dependent video/audio actions when srcURL is unsafe', () => {
    for (const srcURL of ['javascript:alert(1)', 'file:///tmp/movie.mp4']) {
      const { options, openInNewTab } = makeOptions();
      const template = buildContextMenuTemplate(makeParams({ mediaType: 'video', srcURL }),
        wc as unknown as WebContents, options);
      const labels = nonSeparators(template).map(item => item.label);
      expect(labels).toEqual(['Inspect']);
      expect(openInNewTab).not.toHaveBeenCalled();
      expect(wc.downloadURL).not.toHaveBeenCalled();
    }
  });

  it('omits view-source for unsafe page URLs but keeps safe page actions', () => {
    const { options, openInNewTab } = makeOptions();
    const template = buildContextMenuTemplate(makeParams({ pageURL: 'javascript:alert(1)' }),
      wc as unknown as WebContents, options);
    const labels = nonSeparators(template).map(item => item.label);
    expect(labels).not.toContain('View page source');
    expect(labels).toEqual(expect.arrayContaining(['Back', 'Forward', 'Reload', 'Save as...', 'Print...', 'Inspect']));
    expect(openInNewTab).not.toHaveBeenCalled();
  });

  it('installs the context-menu listener and pops up the native menu with the window', () => {
    const { options } = makeOptions();
    const getOptions = vi.fn(() => options);
    const dispose = installContextMenu(wc as unknown as WebContents, getOptions, window);
    wc.emit('context-menu', {}, makeParams({ linkURL: 'https://example.com/file' }));
    expect(getOptions).toHaveBeenCalledOnce();
    expect(mocks.buildFromTemplate).toHaveBeenCalledOnce();
    const template = mocks.buildFromTemplate.mock.calls[0][0] as MenuItemConstructorOptions[];
    expect(nonSeparators(template).map(item => item.label)).toEqual(expect.arrayContaining([
      'Open link in new tab', 'Copy link address', 'Inspect',
    ]));
    expect(mocks.popup).toHaveBeenCalledWith({ window });

    dispose();
    wc.emit('context-menu', {}, makeParams());
    expect(mocks.buildFromTemplate).toHaveBeenCalledOnce();
  });
});

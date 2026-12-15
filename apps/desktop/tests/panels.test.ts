import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const shellMock = vi.hoisted(() => ({ showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') }));
vi.mock('electron', () => ({ shell: shellMock, WebContentsView: class {} }));

import { clearDataOptions, clearHistoryRange, groupHistory } from '../src/main/history';
import { editBookmark, moveBookmark } from '../src/main/bookmarks';
import { Storage } from '../src/main/storage';
import { applyNewTabCommand, greeting, newTabCSP, newTabPage, newTabTiles, parseNewTabCommand } from '../src/main/newtab';
import { Downloads } from '../src/main/downloads';
import { toastPage, toastText, toastWidth, TOAST_ACTION, TOAST_CSP } from '../src/main/toast';
import { pageFailure } from '../src/main/page-failure';
import { HOME } from '../src/main/url';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const NOW = at(15, 18);

describe('history panel', () => {
  it('groups visits by local day with Today and Yesterday, and puts undated visits last', () => {
    const groups = groupHistory([
      { url: 'https://a.example/', title: 'A', time: at(15, 17) },
      { url: 'https://b.example/', title: 'B', time: at(15, 0, 5) },
      { url: 'https://c.example/', title: 'C', time: at(14, 23, 59) },
      { url: 'https://d.example/', title: 'D', time: at(10, 9) },
      { url: 'https://e.example/', title: 'E' },
      { url: 'https://f.example/', title: 'F', time: Number.NaN },
    ], NOW, 'en-US');
    expect(groups.map(g => g.entries.map(e => e.title))).toEqual([['A', 'B'], ['C'], ['D'], ['E', 'F']]);
    expect(groups[0].label).toMatch(/^Today · Tuesday, December 15$/);
    expect(groups[1].label).toMatch(/^Yesterday · Monday, December 14$/);
    expect(groups[2].label).toBe('Thursday, December 10');
    expect(groups[3].label).toBe('Earlier');
    expect(groupHistory([{ url: 'https://x.example/', title: 'X', time: new Date(2025, 0, 2).getTime() }], NOW, 'en-US')[0].label)
      .toContain('2025');
  });

  it('clears only the chosen time range and reports sites with no remaining visits', () => {
    const history = [
      { url: 'https://news.example/1', title: '1', time: NOW - 10 * 60_000 },
      { url: 'https://mail.example/', title: '2', time: NOW - 3 * 3_600_000 },
      { url: 'https://news.example/2', title: '3', time: NOW - 2 * 86_400_000 },
      { url: 'https://old.example/', title: 'legacy' },
    ];
    const hour = clearHistoryRange(history, 'hour', NOW);
    expect(hour.kept.map(e => e.title)).toEqual(['2', '3', 'legacy']);
    expect(hour.removed).toBe(1);
    expect(hour.forgottenSites).toEqual([]);
    const day = clearHistoryRange(history, 'day', NOW);
    expect(day.kept.map(e => e.title)).toEqual(['3', 'legacy']);
    expect(day.forgottenSites).toEqual(['mail.example']);
    const all = clearHistoryRange(history, 'all', NOW);
    expect(all.kept).toEqual([]);
    expect(all.forgottenSites.sort()).toEqual(['mail.example', 'news.example', 'old.example']);
  });

  it('accepts only strictly shaped clear-data options', () => {
    expect(clearDataOptions({ range: 'week', history: true, cache: false, cookies: false }))
      .toEqual({ range: 'week', history: true, cache: false, cookies: false });
    for (const bad of [null, [], 'all', { range: 'year', history: true, cache: true, cookies: true },
      { range: 'all', history: 'yes', cache: true, cookies: true }, { range: '__proto__', history: true, cache: true, cookies: true },
      { range: 'hour', history: true, cache: true }])
      expect(clearDataOptions(bad)).toBeUndefined();
  });

  it('timestamps visits, persists the time, forgets single visits and loads legacy history', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nyx-history-'));
    try {
      const file = join(dir, 'browser.json');
      writeFileSync(file, JSON.stringify({ history: [
        { url: 'https://legacy.example/', title: 'Legacy' },
        { url: 'javascript:alert(1)', title: 'Bad', time: 1 },
        { url: 'https://future.example/', title: 'Future', time: Date.now() + 10 * 86_400_000 },
      ], hiddenSites: ['ok.example', 'bad host', 42] }));
      const store = new Storage(dir);
      expect(store.history).toEqual([{ url: 'https://legacy.example/', title: 'Legacy' }, { url: 'https://future.example/', title: 'Future' }]);
      expect(store.hiddenSites).toEqual(['ok.example']);
      store.recordVisit({ url: 'https://new.example/', title: 'New' }, NOW);
      expect(store.history[0]).toEqual({ url: 'https://new.example/', title: 'New', time: NOW });
      expect(new Storage(dir).history[0].time).toBe(NOW);
      expect(store.forgetVisit('https://legacy.example/')).toBe(true);
      expect(store.forgetVisit('https://legacy.example/')).toBe(false);
      expect(JSON.parse(readFileSync(file, 'utf8')).history.map((e: Entry) => e.url))
        .toEqual(['https://new.example/', 'https://future.example/']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('bookmarks panel', () => {
  const list: Entry[] = [
    { url: 'https://c.example/', title: 'C', icon: 'https://c.example/favicon.ico' },
    { url: 'https://b.example/', title: 'B' },
    { url: 'https://a.example/', title: 'A' },
  ];
  // Stored newest first; the bar shows A, B, C.
  it('moves bookmarks along the bookmarks bar order and refuses moves past the ends', () => {
    expect(moveBookmark(list, 'https://b.example/', 'earlier')?.map(e => e.title)).toEqual(['C', 'A', 'B']);
    expect(moveBookmark(list, 'https://b.example/', 'later')?.map(e => e.title)).toEqual(['B', 'C', 'A']);
    expect(moveBookmark(list, 'https://a.example/', 'earlier')).toBeUndefined();
    expect(moveBookmark(list, 'https://c.example/', 'later')).toBeUndefined();
    expect(moveBookmark(list, 'https://missing.example/', 'later')).toBeUndefined();
    expect(list.map(e => e.title)).toEqual(['C', 'B', 'A']);
  });

  it('edits titles and addresses with validation, keeping the favicon only for the same address', () => {
    expect(editBookmark(list, 'https://c.example/', { title: '  Renamed\n', url: 'https://c.example/' })?.[0])
      .toEqual({ url: 'https://c.example/', title: 'Renamed', icon: 'https://c.example/favicon.ico' });
    expect(editBookmark(list, 'https://c.example/', { title: '', url: 'https://d.example' })?.[0])
      .toEqual({ url: 'https://d.example/', title: 'https://d.example/' });
    expect(editBookmark(list, 'https://c.example/', { title: 'x'.repeat(600), url: 'https://c.example/' })?.[0].title).toHaveLength(512);
    for (const edit of [{ title: 'X', url: 'javascript:alert(1)' }, { title: 'X', url: 'file:///etc/passwd' },
      { title: 'X', url: 'https://user:pw@c.example/' }, { title: 'X', url: 'https://b.example/' }, { title: 1, url: 'https://c.example/' },
      null, 'https://c.example/', { title: 'X', url: 'https://' + 'a'.repeat(5000) + '.example/' }])
      expect(editBookmark(list, 'https://c.example/', edit)).toBeUndefined();
    expect(editBookmark(list, 'https://missing.example/', { title: 'X', url: 'https://x.example/' })).toBeUndefined();
  });
});

describe('new-tab page', () => {
  const profile = () => {
    const p = new Storage();
    p.history = [
      { url: 'https://www.one.example/a', title: 'One <b>', time: NOW },
      { url: 'https://two.example/', title: 'Two', time: NOW - 1 },
      { url: 'https://one.example/b', title: 'One again', time: NOW - 2 },
    ];
    return p;
  };

  it('parses only well-formed remove and restore links', () => {
    expect(parseNewTabCommand('nyx://newtab/?remove=Two.example')).toEqual({ type: 'remove', site: 'two.example' });
    expect(parseNewTabCommand('nyx://newtab/?restore=')).toEqual({ type: 'restore' });
    expect(parseNewTabCommand('nyx://newtab/?restore=two.example')).toEqual({ type: 'restore', site: 'two.example' });
    for (const bad of ['nyx://newtab/?remove=', 'nyx://newtab/?remove=a%20b', 'nyx://newtab/?remove=a/b', 'nyx://newtab/?remove=x&remove=y',
      'nyx://newtab/?remove=x&restore=', 'nyx://shell/?remove=x', 'nyx://newtab/other?remove=x', 'https://newtab/?remove=x',
      'nyx://newtab/?remove=x#y', 'nyx://newtab/', 'not a url'])
      expect(parseNewTabCommand(bad)).toBeUndefined();
  });

  it('removes and restores tiles only from the new-tab page itself', () => {
    const p = profile();
    expect(newTabTiles(p).map(t => t.host)).toEqual(['one.example', 'two.example']);
    expect(applyNewTabCommand(p, 'https://evil.example/', 'nyx://newtab/?remove=one.example')).toBeUndefined();
    expect(p.hiddenSites).toEqual([]);
    const forget = vi.spyOn(p.thumbnails, 'forget');
    expect(applyNewTabCommand(p, HOME, 'nyx://newtab/?remove=one.example')).toEqual({ type: 'remove', site: 'one.example' });
    expect(forget).toHaveBeenCalledWith(['one.example']);
    expect(newTabTiles(p).map(t => t.host)).toEqual(['two.example']);
    expect(newTabPage(p, false)).toContain('Restore 1 removed site');
    applyNewTabCommand(p, HOME, 'nyx://newtab/?restore=');
    expect(newTabTiles(p).map(t => t.host)).toEqual(['one.example', 'two.example']);
  });

  it('stays script-free and offline, escapes titles and searches with the chosen engine', () => {
    const p = profile();
    const html = newTabPage(p, false, new Date(2026, 11, 15, 9));
    expect(html).not.toMatch(/<script|<link|<iframe|src="https?:/i);
    expect(html).toContain('One &lt;b&gt;');
    expect(html).toContain('href="nyx://newtab/?remove=one.example"');
    expect(html).toContain('Good morning');
    expect(html).toContain('action="https://duckduckgo.com/"');
    expect(newTabCSP('DuckDuckGo')).toContain("default-src 'none'");
    expect(newTabCSP('DuckDuckGo')).toContain('img-src data:;');
    expect(newTabCSP('DuckDuckGo')).toMatch(/form-action https:\/\/duckduckgo\.com$/);
    p.settings.engine = 'Google';
    expect(newTabPage(p, false)).toContain('action="https://www.google.com/search"');
    expect(newTabCSP('Google')).toMatch(/form-action https:\/\/www\.google\.com$/);
    const privatePage = newTabPage(p, true);
    expect(privatePage).not.toContain('class="tile"');
    expect(privatePage).toContain('Private browsing');
    expect([greeting(3), greeting(8), greeting(13), greeting(20)]).toEqual(['Good night', 'Good morning', 'Good afternoon', 'Good evening']);
  });
});

describe('downloads panel', () => {
  afterEach(() => vi.clearAllMocks());

  function setup() {
    const session = Object.assign(new EventEmitter(), { downloadURL: vi.fn() });
    const changed = vi.fn();
    const notify = vi.fn();
    const downloads = new Downloads(session as unknown as Electron.Session, changed, notify);
    const start = (name: string, url = 'https://files.example/' + name) => {
      let paused = false;
      const item = Object.assign(new EventEmitter(), {
        getURLChain: () => [url], getURL: () => url, getFilename: () => name, getTotalBytes: () => 100, getReceivedBytes: () => 40,
        getSavePath: () => join(tmpdir(), 'nyx-test-missing-' + name), isPaused: () => paused, canResume: () => paused,
        pause: vi.fn(() => { paused = true; }), resume: vi.fn(() => { paused = false; }), cancel: vi.fn(),
      });
      session.emit('will-download', { preventDefault: vi.fn() }, item);
      return item;
    };
    return { session, changed, notify, downloads, start };
  }

  it('notifies on start and finish, pauses, resumes and reports missing files', () => {
    const { notify, downloads, start } = setup();
    const item = start('a.zip');
    expect(notify).toHaveBeenLastCalledWith('started', expect.objectContaining({ name: 'a.zip', status: 'progressing' }));
    const [{ id }] = downloads.list();
    expect(downloads.run('pause', id)).toBe(true);
    expect(item.pause).toHaveBeenCalled();
    expect(downloads.list()[0].paused).toBe(true);
    expect(downloads.run('resume', id)).toBe(true);
    expect(downloads.run('remove', id)).toBe(false);
    item.emit('done', {}, 'completed');
    expect(notify).toHaveBeenLastCalledWith('completed', expect.objectContaining({ status: 'completed' }));
    expect(downloads.list(true)[0]).toMatchObject({ status: 'completed', exists: false });
    expect(downloads.run('open', id)).toBe(false);
    expect(downloads.run('reveal', id)).toBe(false);
    expect(shellMock.openPath).not.toHaveBeenCalled();
    expect(downloads.run('retry', id)).toBe(false);
  });

  it('opens and reveals finished files that still exist', () => {
    const { downloads, start } = setup();
    const dir = mkdtempSync(join(tmpdir(), 'nyx-dl-'));
    try {
      const item = start('b.txt');
      const path = join(dir, 'b.txt');
      writeFileSync(path, 'ok');
      item.getSavePath = () => path;
      item.emit('done', {}, 'completed');
      const [{ id }] = downloads.list();
      expect(downloads.list(true)[0].exists).toBe(true);
      expect(downloads.run('open', id)).toBe(true);
      expect(shellMock.openPath).toHaveBeenCalledWith(path);
      expect(downloads.run('reveal', id)).toBe(true);
      expect(shellMock.showItemInFolder).toHaveBeenCalledWith(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retries failed HTTPS downloads, removes entries and clears only finished ones', () => {
    const { session, downloads, start } = setup();
    const failed = start('c.iso');
    start('d.bin');
    const finished = start('e.pdf');
    failed.emit('done', {}, 'interrupted');
    finished.emit('done', {}, 'cancelled');
    const byName = (name: string) => downloads.list().find(d => d.name === name)!;
    expect(byName('c.iso').retry).toBe(true);
    expect(downloads.run('retry', byName('c.iso').id)).toBe(true);
    expect(session.downloadURL).toHaveBeenCalledWith('https://files.example/c.iso');
    expect(downloads.list().map(d => d.name)).toEqual(['e.pdf', 'd.bin']);
    expect(downloads.clearFinished()).toBe(1);
    expect(downloads.list().map(d => d.name)).toEqual(['d.bin']);
    expect(downloads.run('remove', byName('d.bin').id)).toBe(false);
    expect(downloads.run('remove', 999)).toBe(false);
  });

  it('never retries non-HTTPS sources', () => {
    const { session, downloads, start } = setup();
    const item = start('f.zip', 'data:application/zip;base64,AA==');
    item.emit('done', {}, 'interrupted');
    expect(downloads.list()[0].retry).toBeUndefined();
    expect(downloads.run('retry', downloads.list()[0].id)).toBe(false);
    expect(session.downloadURL).not.toHaveBeenCalled();
  });
});

describe('toasts and error pages', () => {
  it('renders an escaped, script-less toast with at most one action', () => {
    const html = toastPage('<img src=x onerror=alert(1)> saved', 'Undo');
    expect(html).not.toMatch(/<img|<script/i);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; saved');
    expect(html).toContain(`href="${TOAST_ACTION}"`);
    expect(html).toContain(TOAST_CSP);
    expect(toastPage('Hi')).not.toContain(TOAST_ACTION);
    expect(toastText('a‮b\n\n  c'.padEnd(400, 'x'))).toMatch(/^a b c/);
    expect(toastText('x'.repeat(400))).toHaveLength(160);
    expect(toastWidth('')).toBe(240);
    expect(toastWidth('x'.repeat(400), 'Show in folder')).toBe(480);
  });

  it('gives crashes and common failures their own copy and tips', () => {
    expect(pageFailure('RENDERER_CRASHED').title).toBe('This page crashed');
    expect(pageFailure('OUT_OF_MEMORY').title).toContain('memory');
    expect(pageFailure('ERR_CONNECTION_REFUSED').tips.length).toBeGreaterThan(0);
    expect(pageFailure('ERR_NAME_NOT_RESOLVED').tips[0]).toContain('spelling');
  });
});

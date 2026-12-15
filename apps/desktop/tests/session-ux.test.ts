import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../src/main/session-store';
import { Thumbnails, thumbnailKey } from '../src/main/thumbnails';
import { newTabCSP, newTabPage, newTabTiles } from '../src/main/newtab';
import { Storage } from '../src/main/storage';

const JPEG = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg').toString('base64');

describe('session restore, thumbnails and new-tab page', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nyx-session-')); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

  it('saves only web tabs, debounces writes and survives a round trip', () => {
    const store = new SessionStore(dir);
    store.save([{ tabs: [
      { url: 'https://example.com/', title: 'Example' },
      { url: 'nyx://newtab/', title: 'New tab' },
      { url: 'file:///etc/passwd', title: 'x' },
      { url: 'https://user:pw@evil.test/', title: 'creds' },
      { url: 'http://wiki.test/a', title: 'Wiki' },
    ], active: 4 }]);
    expect(() => readFileSync(join(dir, 'session.json'))).toThrow();
    vi.advanceTimersByTime(1000);
    const loaded = new SessionStore(dir).load();
    expect(loaded).toEqual([{ tabs: [
      { url: 'https://example.com/', title: 'Example' }, { url: 'http://wiki.test/a', title: 'Wiki' },
    ], active: 1 }]);
  });

  it('freezes the last window so teardown cannot erase it, and thaws for a new window', () => {
    const store = new SessionStore(dir);
    store.freeze([{ tabs: [{ url: 'https://a.test/', title: 'A' }], active: 0 }]);
    store.save([], true);
    expect(new SessionStore(dir).load()).toHaveLength(1);
    store.thaw();
    store.save([], true);
    expect(new SessionStore(dir).load()).toEqual([]);
  });

  it('ignores a corrupt session file', () => {
    writeFileSync(join(dir, 'session.json'), '{not json');
    expect(new SessionStore(dir).load()).toEqual([]);
  });

  it('keeps one validated preview per site and caps the cache', () => {
    const thumbs = new Thumbnails(dir);
    thumbs.set('https://www.example.com/page', JPEG);
    expect(thumbs.get('https://example.com/other')).toBe(JPEG);
    thumbs.set('https://evil.test/', 'data:image/svg+xml;base64,PHN2Zz4=');
    thumbs.set('https://evil.test/', 'javascript:alert(1)');
    expect(thumbs.get('https://evil.test/')).toBeUndefined();
    for (let i = 0; i < 30; i++) thumbs.set(`https://site${i}.test/`, JPEG);
    vi.advanceTimersByTime(2000);
    const saved = JSON.parse(readFileSync(join(dir, 'thumbnails.json'), 'utf8'));
    expect(Object.keys(saved)).toHaveLength(24);
    expect(saved['site29.test']).toBe(JPEG);
    expect(new Thumbnails(dir).get('https://site29.test/')).toBe(JPEG);
    expect(thumbnailKey('nyx://newtab/')).toBe('');
  });

  it('builds escaped recent-site tiles with local thumbnails only', () => {
    const profile = new Storage(dir);
    profile.history = [
      { url: 'https://en.wikipedia.org/wiki/A', title: 'Wikipedia <b>"x"</b>' },
      { url: 'https://en.wikipedia.org/wiki/B', title: 'Older visit, same site' },
      { url: 'https://example.com/" onmouseover="alert(1)', title: 'Example' },
    ];
    profile.thumbnails.set('https://en.wikipedia.org/', JPEG);
    const tiles = newTabTiles(profile);
    expect(tiles.map(t => t.host)).toEqual(['en.wikipedia.org', 'example.com']);
    const html = newTabPage(profile, false);
    expect(html).toContain(`<img src="${JPEG}"`);
    expect(html).toContain('Wikipedia &lt;b&gt;&quot;x&quot;&lt;/b&gt;');
    expect(html).not.toContain('" onmouseover="');
    expect(html).toContain('<b>W</b>');
    const csp = newTabCSP('DuckDuckGo');
    expect(csp).toContain("img-src data:");
    // The only remote origin allowed is the search form target, never images, scripts or styles.
    expect(csp.replace(/form-action [^;]*/, '')).not.toMatch(/https?:/);
    expect(newTabPage(profile, true)).not.toContain('class="tile"');
  });

  it('persists the new startup/close/bar settings and bookmark favicons', () => {
    const profile = new Storage(dir);
    expect(profile.settings).toMatchObject({ bookmarksBar: true, confirmClose: true, restoreSession: true });
    profile.settings.confirmClose = false;
    profile.bookmarks = [{ url: 'https://a.test/', title: 'A', icon: 'https://a.test/favicon.ico' }];
    profile.save();
    writeFileSync(join(dir, 'browser.json'), readFileSync(join(dir, 'browser.json'), 'utf8')
      .replace('"bookmarks":[', '"bookmarks":[{"url":"https://b.test/","title":"B","icon":"javascript:alert(1)"},'));
    const again = new Storage(dir);
    expect(again.settings.confirmClose).toBe(false);
    expect(again.bookmarks).toEqual([
      { url: 'https://b.test/', title: 'B' },
      { url: 'https://a.test/', title: 'A', icon: 'https://a.test/favicon.ico' },
    ]);
  });
});

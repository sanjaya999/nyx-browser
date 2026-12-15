import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { address, HOME, parseAddress } from '../src/main/url';
import { Storage, isMode } from '../src/main/storage';
import { MediaHub } from '../src/main/audio-manager';

describe('omnibox', () => {
  it('recognizes internal pages, hosts and explicit URLs', () => {
    expect(address('')).toBe(HOME);
    expect(address('nyx://newtab')).toBe(HOME);
    expect(address(' Example.com/a b ')).toBe('https://example.com/a%20b');
    expect(parseAddress('example.com', 'Google').implicit).toBe(true);
    expect(parseAddress('https://example.com', 'Google').implicit).toBe(false);
    expect(parseAddress('two words', 'Google').implicit).toBe(false);
    expect(address('localhost:8080')).toBe('https://localhost:8080/');
    expect(address('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000/');
  });

  it('escapes search terms and never navigates to privileged or executable schemes', () => {
    expect(address('a & b')).toBe('https://duckduckgo.com/?q=a%20%26%20b');
    expect(address('hello world', 'Google')).toBe('https://www.google.com/search?q=hello%20world');
    for (const value of ['javascript:alert(1)', 'file:///etc/passwd', 'nyx://settings', 'data:text/html,hello'])
      expect(address(value)).toMatch(/^https:\/\/duckduckgo.com\/\?q=/);
  });
});

describe('profile', () => {
  it('atomically replaces a snapshot without leaving a temporary file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nyx-profile-'));
    try {
      const store = new Storage(dir);
      store.bookmarks.push({ title: 'Example', url: 'https://example.com/' });
      store.save();
      store.history.push(...store.bookmarks);
      store.modes['example.com'] = 'off';
      store.settings.keepAlive = false;
      store.save();
      expect(readdirSync(dir)).toEqual(['browser.json']);
      const restored = new Storage(dir);
      expect(restored.history).toEqual(store.bookmarks);
      expect(restored.bookmarks).toEqual(store.bookmarks);
      expect(restored.mode('example.com')).toBe('off');
      expect(restored.settings.keepAlive).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prunes legacy history and persists only the newest 1,000 visits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nyx-profile-'));
    try {
      const file = join(dir, 'browser.json');
      const history = Array.from({ length: 1500 }, (_, i) => ({ url: 'https://example.com/' + i, title: String(i) }));
      writeFileSync(file, JSON.stringify({ history }));
      const store = new Storage(dir);
      expect(store.history).toEqual(history.slice(0, 1000));
      const visit = { title: 'Latest', url: 'https://example.com/' };
      store.recordVisit(visit);
      expect(store.history).toEqual([{ ...visit, time: expect.any(Number) }, ...history.slice(0, 999)]);
      expect(JSON.parse(readFileSync(file, 'utf8')).history).toEqual(store.history);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults to strict, scopes allowlisting to the host, and isolates private profiles', () => {
    const store = new Storage();
    expect(store.mode('example.com')).toBe('strict');
    store.modes['example.com'] = 'off';
    expect(store.mode('example.com')).toBe('off');
    expect(store.mode('other.example.com')).toBe('strict');
    expect(new Storage().mode('example.com')).toBe('strict');
    store.modes['example.com'] = 'standard';
    expect(store.mode('example.com')).toBe('standard');
    expect(isMode('disabled')).toBe(false);
    expect(store.mode('constructor')).toBe('strict');
  });
});

describe('MediaHub', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('holds a single suspension blocker through overlapping playback and brief pauses', () => {
    vi.useFakeTimers();
    const power = { start: vi.fn(() => 0), stop: vi.fn() };
    const hub = new MediaHub(power, vi.fn());
    hub.setAudible(1, true);
    hub.setAudible(2, true);
    hub.setAudible(1, false);
    vi.advanceTimersByTime(30000);
    expect(hub.player?.id).toBe(2);
    expect(power.stop).not.toHaveBeenCalled();
    hub.remove(2);
    vi.advanceTimersByTime(29999);
    hub.setAudible(1, true);
    vi.advanceTimersByTime(30000);
    expect(power.start).toHaveBeenCalledTimes(1);
    expect(power.start).toHaveBeenCalledWith('prevent-app-suspension');
    expect(power.stop).not.toHaveBeenCalled();
    hub.remove(1);
    vi.advanceTimersByTime(30000);
    expect(power.stop).toHaveBeenCalledWith(0);
    expect(hub.player).toBeUndefined();
  });

  it('invokes shared media actions with a user gesture', () => {
    const executeJavaScript = vi.fn().mockResolvedValue(undefined);
    const hub = new MediaHub({ start: () => 1, stop: vi.fn() }, vi.fn());
    hub.control({ executeJavaScript } as unknown as Electron.WebContents, 'previous');
    expect(executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('previoustrack'), true);
  });

  it('prefers audible tabs, keeps paused controls and drops closed tabs', () => {
    const hub = new MediaHub({ start: () => 1, stop: vi.fn() }, vi.fn());
    hub.report(1, { title: 'Track', artist: 'A', playing: true });
    hub.setAudible(2, true);
    expect(hub.player?.id).toBe(2);
    hub.remove(2);
    expect(hub.player?.title).toBe('Track');
    hub.report(1, { title: 'Track', artist: 'A', playing: false });
    expect(hub.player?.playing).toBe(false);
    hub.remove(1);
    expect(hub.player).toBeUndefined();
    hub.stop();
  });
});

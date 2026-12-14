import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_IDLE_TIMEOUT_MS,
  MemoryManager,
  canHibernateTab,
  isInternalOrBlankUrl,
  selectAllIdleTabsNow,
  selectTabsToHibernate,
  type MemoryTabSnapshot,
} from '../src/main/memory-manager';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function makeTab(overrides: Partial<MemoryTabSnapshot> & { id: number }): MemoryTabSnapshot {
  return {
    url: `https://example.com/tab-${overrides.id}`,
    active: false,
    audible: false,
    playing: false,
    loading: false,
    pinned: false,
    sleeping: false,
    lastActiveAt: 0,
    ...overrides,
  };
}

describe('MemoryManager hibernation policy', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never hibernates the active tab even after 2 hours idle or on sleep-now', () => {
    const now = 3 * HOUR;
    const activeTab = makeTab({ id: 1, active: true, lastActiveAt: now - 2 * HOUR });

    expect(canHibernateTab(activeTab)).toBe(false);
    expect(selectTabsToHibernate([activeTab], now, { enabled: true })).toEqual([]);
    expect(selectAllIdleTabsNow([activeTab])).toEqual([]);
  });

  it('never hibernates audible or MediaHub-playing tabs even after 2 hours idle', () => {
    const now = 4 * HOUR;
    const tabs: MemoryTabSnapshot[] = [
      makeTab({ id: 1, active: true, lastActiveAt: now }),
      makeTab({ id: 2, audible: true, lastActiveAt: now - 2 * HOUR }),
      makeTab({ id: 3, playing: true, lastActiveAt: now - 2 * HOUR }),
      makeTab({ id: 4, lastActiveAt: now - 2 * HOUR }),
    ];

    expect(canHibernateTab(tabs[1])).toBe(false);
    expect(canHibernateTab(tabs[2])).toBe(false);
    expect(selectTabsToHibernate(tabs, now, { enabled: true, maxActiveRenderers: 1 })).toEqual([4]);
    expect(selectAllIdleTabsNow(tabs)).toEqual([4]);
  });

  it('never hibernates loading, pinned, already-sleeping, or internal/blank tabs', () => {
    const now = 2 * HOUR;
    const protectedTabs: MemoryTabSnapshot[] = [
      makeTab({ id: 1, loading: true, lastActiveAt: now - HOUR }),
      makeTab({ id: 2, pinned: true, lastActiveAt: now - HOUR }),
      makeTab({ id: 3, sleeping: true, lastActiveAt: now - HOUR }),
      makeTab({ id: 4, url: 'nyx://newtab', lastActiveAt: now - HOUR }),
      makeTab({ id: 5, url: 'about:blank', lastActiveAt: now - HOUR }),
      makeTab({ id: 6, url: '', lastActiveAt: now - HOUR }),
    ];

    expect(isInternalOrBlankUrl('nyx://newtab')).toBe(true);
    expect(isInternalOrBlankUrl('about:blank')).toBe(true);
    expect(isInternalOrBlankUrl('https://music.youtube.com/')).toBe(false);
    expect(selectTabsToHibernate(protectedTabs, now, { enabled: true })).toEqual([]);
    expect(selectAllIdleTabsNow(protectedTabs)).toEqual([]);
  });

  it('selects silent idle tabs past threshold and leaves recent silent tabs awake', () => {
    const now = 20 * MINUTE;
    const tabs: MemoryTabSnapshot[] = [
      makeTab({ id: 1, active: true, lastActiveAt: now }),
      makeTab({ id: 2, lastActiveAt: now - DEFAULT_IDLE_TIMEOUT_MS - 1 }),
      makeTab({ id: 3, lastActiveAt: now - (DEFAULT_IDLE_TIMEOUT_MS - 1000) }),
    ];

    expect(selectTabsToHibernate(tabs, now, { enabled: true })).toEqual([2]);
    expect(selectTabsToHibernate(tabs, now, { enabled: false })).toEqual([]);
  });

  it('enforces the maxActiveRenderers soft cap by sleeping oldest silent tabs first', () => {
    const now = 5 * MINUTE;
    // 1 active tab + 1 audible background tab + 4 recent silent background tabs = 5 live background tabs
    // With maxActiveRenderers = 3, the 2 oldest silent tabs (id 3 and id 4) must sleep.
    const tabs: MemoryTabSnapshot[] = [
      makeTab({ id: 1, active: true, lastActiveAt: now }),
      makeTab({ id: 2, audible: true, lastActiveAt: now - 4 * MINUTE }),
      makeTab({ id: 3, lastActiveAt: now - 4 * MINUTE }),
      makeTab({ id: 4, lastActiveAt: now - 3 * MINUTE }),
      makeTab({ id: 5, lastActiveAt: now - 2 * MINUTE }),
      makeTab({ id: 6, lastActiveAt: now - 1 * MINUTE }),
    ];

    const selected = selectTabsToHibernate(tabs, now, {
      enabled: true,
      idleTimeoutMs: 10 * MINUTE,
      maxActiveRenderers: 3,
    });
    expect(selected).toEqual([3, 4]);
  });

  it('restores woken tab state cleanly so it is not re-hibernated immediately', () => {
    const manager = new MemoryManager(10 * MINUTE, 6);
    const tabs: MemoryTabSnapshot[] = [
      makeTab({ id: 1, active: true, lastActiveAt: 15 * MINUTE }),
      makeTab({ id: 2, lastActiveAt: 0 }),
    ];

    // Tab 2 goes to sleep after 15 minutes idle
    expect(manager.evaluate(tabs, true, 15 * MINUTE)).toEqual([2]);
    tabs[1].sleeping = true;
    expect(manager.evaluate(tabs, true, 15 * MINUTE)).toEqual([]);

    // User clicks tab 2 -> wakes up, becomes active, lastActiveAt refreshed
    tabs[0].active = false;
    tabs[0].lastActiveAt = 16 * MINUTE;
    tabs[1].sleeping = false;
    tabs[1].active = true;
    tabs[1].lastActiveAt = 16 * MINUTE;

    expect(manager.evaluate(tabs, true, 16 * MINUTE)).toEqual([]);

    // User switches back to tab 1 at 17 minutes -> tab 2 is still fresh, not hibernated
    tabs[1].active = false;
    tabs[1].lastActiveAt = 17 * MINUTE;
    tabs[0].active = true;
    tabs[0].lastActiveAt = 17 * MINUTE;

    expect(manager.evaluate(tabs, true, 20 * MINUTE)).toEqual([]);
    // After 10 more minutes idle (at 27 minutes), tab 2 is eligible again
    expect(manager.evaluate(tabs, true, 27 * MINUTE)).toEqual([2]);
  });

  it('schedules and stops periodic sweeps cleanly', () => {
    vi.useFakeTimers();
    const manager = new MemoryManager();
    const sweep = vi.fn();
    manager.start(sweep, 30_000);
    vi.advanceTimersByTime(90_000);
    expect(sweep).toHaveBeenCalledTimes(3);
    manager.stop();
    vi.advanceTimersByTime(60_000);
    expect(sweep).toHaveBeenCalledTimes(3);
  });
});

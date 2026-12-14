export const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_ACTIVE_RENDERERS = 6;
export const MEMORY_SWEEP_INTERVAL_MS = 60 * 1000;

export interface MemoryTabSnapshot {
  id: number;
  url: string;
  active: boolean;
  audible: boolean;
  playing: boolean;
  loading: boolean;
  pinned: boolean;
  sleeping: boolean;
  lastActiveAt: number;
}

export interface MemoryPolicyOptions {
  enabled: boolean;
  idleTimeoutMs?: number;
  maxActiveRenderers?: number;
}

export function isInternalOrBlankUrl(url: string): boolean {
  const trimmed = url.trim();
  return !trimmed || !/^https?:\/\//i.test(trimmed);
}

/**
 * Safety invariants: NEVER hibernate active, audible, media-playing,
 * loading, pinned, already-sleeping, or internal/blank tabs.
 */
export function canHibernateTab(tab: MemoryTabSnapshot): boolean {
  if (tab.sleeping) return false;
  if (tab.active) return false;
  if (tab.audible || tab.playing) return false;
  if (tab.loading) return false;
  if (tab.pinned) return false;
  if (isInternalOrBlankUrl(tab.url)) return false;
  return true;
}

/**
 * Selects idle background tabs to hibernate based on idle timeout
 * and the soft cap on live background renderers (oldest silent tabs first).
 */
export function selectTabsToHibernate(
  tabs: readonly MemoryTabSnapshot[],
  now: number,
  options: MemoryPolicyOptions,
): number[] {
  if (!options.enabled) return [];
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxActiveRenderers = options.maxActiveRenderers ?? DEFAULT_MAX_ACTIVE_RENDERERS;

  const eligible = tabs
    .filter(canHibernateTab)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt || a.id - b.id);

  const selected = new Set<number>();

  // 1. Hibernate any eligible tab idle past the threshold.
  for (const tab of eligible) {
    if (now - tab.lastActiveAt >= idleTimeoutMs) {
      selected.add(tab.id);
    }
  }

  // 2. Enforce soft cap on live background renderers, sleeping oldest silent tabs first.
  let liveBackground = 0;
  for (const tab of tabs) {
    if (!tab.active && !tab.sleeping && !selected.has(tab.id)) {
      liveBackground++;
    }
  }

  for (const tab of eligible) {
    if (liveBackground <= maxActiveRenderers) break;
    if (selected.has(tab.id)) continue;
    selected.add(tab.id);
    liveBackground--;
  }

  return [...selected];
}

/**
 * Immediately selects all eligible silent background tabs for hibernation,
 * while strictly preserving all safety invariants (active, audible, playing,
 * loading, pinned, internal/blank tabs are never slept).
 */
export function selectAllIdleTabsNow(tabs: readonly MemoryTabSnapshot[]): number[] {
  return tabs
    .filter(canHibernateTab)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt || a.id - b.id)
    .map(tab => tab.id);
}

export class MemoryManager {
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    readonly idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
    readonly maxActiveRenderers = DEFAULT_MAX_ACTIVE_RENDERERS,
  ) {}

  evaluate(tabs: readonly MemoryTabSnapshot[], enabled: boolean, now = Date.now()): number[] {
    return selectTabsToHibernate(tabs, now, {
      enabled,
      idleTimeoutMs: this.idleTimeoutMs,
      maxActiveRenderers: this.maxActiveRenderers,
    });
  }

  evaluateSleepNow(tabs: readonly MemoryTabSnapshot[]): number[] {
    return selectAllIdleTabsNow(tabs);
  }

  start(sweep: () => void, intervalMs = MEMORY_SWEEP_INTERVAL_MS) {
    this.stop();
    this.timer = setInterval(sweep, intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}

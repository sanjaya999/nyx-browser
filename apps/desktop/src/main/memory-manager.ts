import { freemem } from 'node:os';

export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;
export const DEFAULT_MAX_ACTIVE_RENDERERS = 4;
export const MEMORY_SWEEP_INTERVAL_MS = 5_000;

export function pressurePolicy(freeMB: number) {
  if (freeMB < 1024) return { tier: 'critical', idleTimeoutMs: 45_000, maxActiveRenderers: 1 } as const;
  if (freeMB < 2048) return { tier: 'moderate', idleTimeoutMs: 120_000, maxActiveRenderers: 3 } as const;
  return { tier: 'normal', idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS, maxActiveRenderers: DEFAULT_MAX_ACTIVE_RENDERERS } as const;
}

export function systemFreeMB(
  readSystem: () => { available?: number; free: number } = () => process.getSystemMemoryInfo(),
  readBytes = freemem,
): number {
  try {
    // Linux MemAvailable includes reclaimable cache. Electron reports KiB, Node bytes.
    const info = readSystem();
    const kb = info.available ?? info.free;
    if (Number.isFinite(kb) && kb >= 0) return kb / 1024;
  } catch { /* Fall back if Electron cannot read system memory. */ }
  return readBytes() / (1024 * 1024);
}

interface ProcessSample {
  pid: number;
  memory?: { workingSetSize: number };
}

export function attributeMemory(metrics: readonly ProcessSample[], tabs: Iterable<readonly [number, number]>) {
  const byPid = new Map<number, number>();
  for (const { pid, memory } of metrics) {
    if (pid > 0 && memory && Number.isFinite(memory.workingSetSize) && memory.workingSetSize >= 0)
      byPid.set(pid, memory.workingSetSize / 1024);
  }
  // A renderer may serve multiple tabs. Report its working set on each, count it once in Nyx.
  let totalMB = 0;
  for (const mb of byPid.values()) totalMB += mb;
  const tabMB: Record<number, number> = {};
  for (const [id, pid] of tabs) {
    const mb = byPid.get(pid);
    if (mb !== undefined) tabMB[id] = mb;
  }
  return { totalMB: byPid.size ? totalMB : null, tabMB };
}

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
    readonly idleTimeoutMs?: number,
    readonly maxActiveRenderers?: number,
  ) {}

  evaluate(tabs: readonly MemoryTabSnapshot[], enabled: boolean, now = Date.now(),
    policy = pressurePolicy(systemFreeMB())): number[] {
    return selectTabsToHibernate(tabs, now, {
      enabled,
      idleTimeoutMs: this.idleTimeoutMs ?? policy.idleTimeoutMs,
      maxActiveRenderers: this.maxActiveRenderers ?? policy.maxActiveRenderers,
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

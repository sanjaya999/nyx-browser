import { thumbnailKey } from './thumbnails';

const HOUR = 3_600_000;
export const CLEAR_RANGES: Record<ClearRange, number> = { hour: HOUR, day: 24 * HOUR, week: 7 * 24 * HOUR, all: Infinity };

export function isClearRange(value: unknown): value is ClearRange {
  return typeof value === 'string' && Object.hasOwn(CLEAR_RANGES, value);
}

/** A visit time is kept only when it is a plausible past-or-present epoch millisecond value. */
export function validVisitTime(value: unknown, now = Date.now()): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now + 86_400_000;
}

function startOfDay(time: number) {
  const day = new Date(time);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** "Today", "Yesterday", or a long local date, like Chrome's history page. */
export function dayLabel(time: number, now = Date.now(), locale?: string): string {
  const today = startOfDay(now);
  const day = startOfDay(time);
  const date = new Date(time).toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric',
    ...(new Date(time).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
  if (day === today) return 'Today · ' + date;
  // Calendar-day comparison, so DST changes cannot shift visits into the wrong group.
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === yesterday.getTime()) return 'Yesterday · ' + date;
  return date;
}

/** Group newest-first history into local calendar days. Undated legacy visits go last under "Earlier". */
export function groupHistory(entries: readonly HistoryEntry[], now = Date.now(), locale?: string): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  const byDay = new Map<number, HistoryGroup>();
  const earlier: HistoryEntry[] = [];
  for (const entry of entries) {
    if (!validVisitTime(entry.time, now)) { earlier.push(entry); continue; }
    const day = startOfDay(entry.time);
    let group = byDay.get(day);
    if (!group) {
      group = { label: dayLabel(entry.time, now, locale), entries: [] };
      byDay.set(day, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }
  if (earlier.length) groups.push({ label: 'Earlier', entries: earlier });
  return groups;
}

/**
 * Remove visits newer than the range. "all" also removes undated legacy visits.
 * Returns the remaining history and the sites that no longer have any visit (so their thumbnails can go).
 */
export function clearHistoryRange(entries: readonly HistoryEntry[], range: ClearRange, now = Date.now()) {
  const since = now - CLEAR_RANGES[range];
  const kept = range === 'all' ? [] : entries.filter(entry => !validVisitTime(entry.time, now) || entry.time < since);
  const remainingSites = new Set(kept.map(entry => thumbnailKey(entry.url)));
  const forgottenSites = new Set<string>();
  for (const entry of entries) {
    const site = thumbnailKey(entry.url);
    if (site && !remainingSites.has(site)) forgottenSites.add(site);
  }
  return { kept, removed: entries.length - kept.length, forgottenSites: [...forgottenSites] };
}

/** Strictly shaped "Clear browsing data" options from the toolbar. */
export function clearDataOptions(value: unknown): ClearDataOptions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { range, history, cache, cookies } = value as Record<string, unknown>;
  if (!isClearRange(range) || typeof history !== 'boolean' || typeof cache !== 'boolean' || typeof cookies !== 'boolean') return;
  return { range, history, cache, cookies };
}
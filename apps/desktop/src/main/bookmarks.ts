import { webURL } from './security';

export const BOOKMARK_TITLE_LIMIT = 512;

/**
 * Bookmarks are stored newest first; the bookmarks bar and panel show them reversed (oldest first).
 * "earlier" moves a bookmark toward the start of the bar, "later" toward its end.
 */
export function moveBookmark(bookmarks: readonly Entry[], url: string, direction: 'earlier' | 'later'): Entry[] | undefined {
  const index = bookmarks.findIndex(entry => entry.url === url);
  if (index < 0) return;
  const target = direction === 'earlier' ? index + 1 : index - 1;
  if (target < 0 || target >= bookmarks.length) return;
  const next = [...bookmarks];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Validate and apply a title/address edit. Returns undefined when the edit is invalid or would duplicate a bookmark. */
export function editBookmark(bookmarks: readonly Entry[], url: string, edit: unknown): Entry[] | undefined {
  if (!edit || typeof edit !== 'object' || Array.isArray(edit)) return;
  const { title, url: rawURL } = edit as Record<string, unknown>;
  if (typeof title !== 'string' || typeof rawURL !== 'string' || rawURL.length > 4096) return;
  const index = bookmarks.findIndex(entry => entry.url === url);
  if (index < 0) return;
  const address = webURL(rawURL.trim())?.href;
  if (!address) return;
  if (address !== url && bookmarks.some(entry => entry.url === address)) return;
  const name = title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, BOOKMARK_TITLE_LIMIT) || address;
  const current = bookmarks[index];
  // A new address no longer matches the stored favicon.
  const updated: Entry = address === current.url && current.icon
    ? { url: address, title: name, icon: current.icon } : { url: address, title: name };
  const next = [...bookmarks];
  next[index] = updated;
  return next;
}

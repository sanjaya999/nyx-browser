/** Address-bar helpers that do not need Electron, so they can be unit tested. */

function strip(url: string) {
  return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
}

/**
 * Chrome-style inline autocomplete: the rest of the most-visited history host (or URL, once the
 * user types a path) that starts with what was typed. Returns the full completed text, or ''.
 */
export function inlineCompletion(input: string, history: readonly Entry[]): string {
  if (!input || input.length > 256 || /\s/.test(input)) return '';
  const term = input.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  if (!term) return '';
  const withPath = term.includes('/');
  const scores = new Map<string, { visits: number; first: number }>();
  history.forEach((entry, order) => {
    if (!/^https?:\/\//i.test(entry.url)) return;
    let candidate = strip(entry.url);
    if (!withPath) candidate = candidate.replace(/[/?#].*$/, '');
    else if (/^[^/?#]+\/$/.test(candidate)) candidate = candidate.slice(0, -1);
    if (candidate.length <= term.length || !candidate.toLowerCase().startsWith(term)) return;
    const score = scores.get(candidate);
    if (score) score.visits++;
    else scores.set(candidate, { visits: 1, first: order });
  });
  let best = '';
  let top = { visits: 0, first: Infinity };
  for (const [candidate, score] of scores) {
    // More distinct pages on a host wins; recency (history is newest first) breaks ties.
    if (score.visits > top.visits || (score.visits === top.visits && score.first < top.first)) {
      best = candidate;
      top = score;
    }
  }
  // Keep exactly what the user typed (case, "www.") and append only the remainder.
  return best ? input + best.slice(term.length) : '';
}

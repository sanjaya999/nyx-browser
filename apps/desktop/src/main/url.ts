export const HOME = 'nyx://newtab/';
export function hostname(url: string) {
  try { return new URL(url).hostname; } catch { return ''; }
}

export function address(input: string, engine: Engine = 'DuckDuckGo') {
  return parseAddress(input, engine).url;
}

export function parseAddress(input: string, engine: Engine) {
  const value = input.trim();
  if (!value || /^nyx:\/\/newtab\/?$/i.test(value)) return { url: HOME, implicit: false };
  const explicit = /^https?:\/\//i.test(value);
  if (explicit || /^(?:localhost|\[[\da-f:]+\]|[^\s/:?#]+\.[^\s/:?#]+)(?::\d+)?(?:[/?#]|$)/i.test(value)) {
    try {
      const url = new URL(explicit ? value : 'https://' + value);
      if (url.username || url.password) return { url: HOME, implicit: false };
      if (/^https?:$/.test(url.protocol)) return { url: url.href, implicit: !explicit };
    } catch { /* Search malformed addresses. */ }
  }
  return { implicit: false, url: (engine === 'Google' ? 'https://www.google.com/search?q=' : 'https://duckduckgo.com/?q=') +
    encodeURIComponent(value) };
}

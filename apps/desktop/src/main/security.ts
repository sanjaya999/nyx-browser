// Independent of Shields, including when a user disables ad blocking for a site.
export function webURL(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Invalid navigation. */ }
}

// View source stays restricted to ordinary web pages; privileged schemes and
// nested view-source targets are never exposed to renderer navigation.
const VIEW_SOURCE = 'view-source:';

export function viewSourceURL(raw: string): string | undefined {
  const url = webURL(raw);
  return url ? VIEW_SOURCE + url.href : undefined;
}

export function isSafeViewSourceURL(raw: string): boolean {
  return raw.startsWith(VIEW_SOURCE) && !!webURL(raw.slice(VIEW_SOURCE.length));
}

const loopback = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

export function transport(raw: string, main: boolean, method: string) {
  if (!/^(https?|wss?):/i.test(raw)) return {};
  let url: URL;
  try { url = new URL(raw); } catch { return { cancel: true }; }
  if (url.username || url.password) return { cancel: true };
  if (url.protocol === 'https:' || url.protocol === 'wss:' || loopback(url)) return {};
  if (!main || method !== 'GET' || url.protocol !== 'http:') return { cancel: true };
  url.protocol = 'https:';
  return { redirectURL: url.href };
}

export function secureDownload(chain: string[], filename: string) {
  return chain.length > 0 && chain.every(raw => {
    const url = webURL(raw);
    return url?.protocol === 'https:' || /^(blob:https:|data:)/i.test(raw);
  }) && !/[\u202a-\u202e\u2066-\u2069]/.test(filename);
}

// Block externally supplied switches that weaken security or expose remote control.
export const unsafeSwitches = [
  'no-sandbox', 'disable-sandbox', 'disable-gpu-sandbox', 'disable-seccomp-filter-sandbox',
  'disable-namespace-sandbox', 'disable-setuid-sandbox', 'disable-site-isolation-trials',
  'disable-web-security', 'ignore-certificate-errors', 'ignore-certificate-errors-spki-list',
  'allow-insecure-localhost', 'allow-running-insecure-content', 'allow-file-access-from-files',
  'unsafely-treat-insecure-origin-as-secure', 'remote-debugging-port', 'remote-debugging-pipe',
  'single-process', 'no-zygote', 'renderer-cmd-prefix', 'utility-cmd-prefix',
];

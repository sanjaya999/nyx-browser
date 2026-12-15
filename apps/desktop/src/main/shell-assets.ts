import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Only the window's isolated UI session registers this handler. Keep the
// document and its scripts same-origin without enabling Chromium file access.
export const shellURL = 'nyx://shell/index.html';
const assets = new Map([
  [shellURL, ['index.html', 'text/html']],
  ['nyx://shell/styles.css', ['styles.css', 'text/css']],
  ['nyx://shell/chrome.js', ['chrome.js', 'text/javascript']],
]);

export async function shellAsset(request: Request) {
  const entry = assets.get(request.url);
  if (!entry || request.method !== 'GET') return new Response(null, { status: 404 });
  const [file, mime] = entry;
  const data = await readFile(join(__dirname, '../renderer', file), 'utf8');
  return new Response(data, { headers: {
    'Content-Type': mime + '; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  } });
}

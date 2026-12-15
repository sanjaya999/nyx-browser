import type { Storage } from './storage';
import { thumbnailKey } from './thumbnails';
import { HOME } from './url';

const TILE_LIMIT = 8;
const SITE = /^[a-z0-9.-]{1,253}$/i;

const escapeHTML = (text: string) => text.replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export interface NewTabTile { url: string; title: string; host: string; thumbnail?: string }

/** Most recent visit per site, newest first, skipping sites the user removed. */
export function newTabTiles(profile: Storage): NewTabTile[] {
  const tiles: NewTabTile[] = [];
  const seen = new Set<string>(profile.hiddenSites);
  for (const entry of profile.history) {
    const host = thumbnailKey(entry.url);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    tiles.push({ url: entry.url, title: entry.title || host, host, thumbnail: profile.thumbnails.get(entry.url) });
    if (tiles.length === TILE_LIMIT) break;
  }
  return tiles;
}

/** Search box target for each engine. The page only ever submits a GET form here, on the user's Enter. */
export const SEARCH_FORMS: Record<Engine, string> = {
  DuckDuckGo: 'https://duckduckgo.com/',
  Google: 'https://www.google.com/search',
};

// Self-contained page: inline styles, data: thumbnails, no scripts, so opening a new tab makes no network request.
export function newTabCSP(engine: Engine = 'DuckDuckGo') {
  return "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; " +
    'form-action ' + new URL(SEARCH_FORMS[engine]).origin;
}

export type NewTabCommand = { type: 'remove'; site: string } | { type: 'restore'; site?: string };

/** Parse a link the new-tab page itself navigated to (it has no script), e.g. nyx://newtab/?remove=example.com. */
export function parseNewTabCommand(raw: string): NewTabCommand | undefined {
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== 'nyx:' || url.host !== 'newtab' || url.pathname !== '/' || url.hash || url.username) return;
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1) return;
  const remove = url.searchParams.get('remove');
  if (remove !== null) return SITE.test(remove) ? { type: 'remove', site: remove.toLowerCase() } : undefined;
  const restore = url.searchParams.get('restore');
  if (restore === '') return { type: 'restore' };
  if (restore !== null && SITE.test(restore)) return { type: 'restore', site: restore.toLowerCase() };
}

/**
 * Apply a new-tab command, only when it comes from the new-tab page itself.
 * Returns the command when it was applied so the caller can reload the page and offer undo.
 */
export function applyNewTabCommand(profile: Storage, from: string, target: string): NewTabCommand | undefined {
  if (from !== HOME) return;
  const command = parseNewTabCommand(target);
  if (!command) return;
  if (command.type === 'remove') {
    if (!profile.hideSite(command.site)) return;
    profile.thumbnails.forget([command.site]);
  } else profile.unhideSites(command.site);
  return command;
}

export function greeting(hour: number) {
  return hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

export function newTabPage(profile: Storage, incognito: boolean, now = new Date()): string {
  const showTiles = !incognito && profile.settings.rememberHistory;
  const tiles = showTiles ? newTabTiles(profile) : [];
  const engine = profile.settings.engine;
  const grid = tiles.map(tile => {
    const letter = escapeHTML(((tile.title.trim() || tile.host)[0] || '?').toUpperCase());
    const host = escapeHTML(tile.host);
    const preview = tile.thumbnail
      ? `<img src="${tile.thumbnail}" alt="">`
      : `<span class="letter">${letter}</span>`;
    return `<div class="tile"><a class="open" href="${escapeHTML(tile.url)}" title="${escapeHTML(tile.title)}">` +
      `<div class="shot">${preview}</div>` +
      `<div class="label"><b>${letter}</b><span>${escapeHTML(tile.title)}</span></div>` +
      `<small>${host}</small></a>` +
      `<a class="remove" href="nyx://newtab/?remove=${encodeURIComponent(tile.host)}" title="Remove ${host}" ` +
      `aria-label="Remove ${host} from this page">×</a></div>`;
  }).join('');
  const hidden = showTiles && profile.hiddenSites.length
    ? `<a class="restore" href="nyx://newtab/?restore=">Restore ${profile.hiddenSites.length === 1 ? '1 removed site' : profile.hiddenSites.length + ' removed sites'}</a>`
    : '';
  const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const subtitle = incognito
    ? 'Private window · Nyx forgets this window’s history, cookies and site data when you close it.'
    : date;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>New tab</title>
<style>
body{background:radial-gradient(ellipse at 50% 20%,${incognito ? '#2a2140' : '#20243a'},#101114 65%);color:#eff0fa;margin:0;min-height:100vh;
  display:flex;flex-direction:column;align-items:center;font:14px system-ui,sans-serif;-webkit-font-smoothing:antialiased}
header{text-align:center;margin-top:${tiles.length ? '8vh' : '22vh'};padding:0 20px}
h1{font-size:46px;margin:0;letter-spacing:-2px;font-weight:650}h1 span{color:#98a4ff}
p{color:#acb0c3;margin:8px 0 0}
form{margin:28px auto 0;width:min(560px,calc(100vw - 40px))}
input{width:100%;box-sizing:border-box;height:46px;border-radius:23px;border:1px solid #2c2f3d;background:#0e0f13;color:#eff0fa;
  padding:0 20px;font:15px system-ui,sans-serif;outline:0}
input:focus{border-color:#8b96ff;box-shadow:0 0 0 3px #8b96ff33}input::placeholder{color:#7d8296}
main{display:grid;grid-template-columns:repeat(4,200px);gap:18px;margin:40px 20px 24px}
@media (max-width:920px){main{grid-template-columns:repeat(2,200px)}}
.tile{position:relative;border-radius:14px;transition:background-color .12s}
.tile:hover,.tile:focus-within{background:#ffffff0d}
.open{display:flex;flex-direction:column;gap:7px;color:inherit;text-decoration:none;border-radius:14px;padding:8px}
a:focus-visible{outline:2px solid #8b96ff;outline-offset:2px}
.remove{position:absolute;top:2px;right:2px;width:24px;height:24px;border-radius:12px;display:grid;place-items:center;
  color:#eff0fa;background:#101114d9;text-decoration:none;font-size:16px;line-height:1;opacity:0;transition:opacity .12s}
.tile:hover .remove,.remove:focus-visible{opacity:1}.remove:hover{background:#c2477f}
.shot{height:116px;border-radius:10px;overflow:hidden;background:#1a1c26;border:1px solid #2a2d3a;display:grid;place-items:center}
.shot img{width:100%;height:100%;object-fit:cover;object-position:top}
.letter{font-size:38px;font-weight:650;color:#98a4ff}
.label{display:flex;align-items:center;gap:7px;min-width:0}
.label b{flex:none;width:18px;height:18px;border-radius:5px;background:#8b96ff2a;color:#c3c9ff;font-size:11px;display:grid;place-items:center}
.label span,small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.label span{font-size:13px}small{color:#8d92a6;font-size:11.5px;padding-left:25px}
.restore{color:#8d92a6;font-size:12px;margin-bottom:32px}.restore:hover{color:#c3c9ff}
footer{margin-top:auto;padding:18px;color:#6f7487;font-size:12px}
</style>
<header><h1><span>☾</span> ${incognito ? 'Private browsing' : greeting(now.getHours())}</h1><p>${escapeHTML(subtitle)}</p>
<form action="${SEARCH_FORMS[engine]}" method="get" role="search">
<input name="q" type="search" placeholder="Search ${escapeHTML(engine)} or press Ctrl + L for the address bar" aria-label="Search ${escapeHTML(engine)}" autocomplete="off" spellcheck="false" required>
</form></header>
${grid ? `<main aria-label="Recent sites">${grid}</main>` : ''}${hidden}
<footer>No telemetry · Shields on · Previews stay on this device</footer></html>`;
}

import type { Storage } from './storage';
import { thumbnailKey } from './thumbnails';

const TILE_LIMIT = 8;

const escapeHTML = (text: string) => text.replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export interface NewTabTile { url: string; title: string; host: string; thumbnail?: string }

/** Most recent visit per site, newest first. */
export function newTabTiles(profile: Storage): NewTabTile[] {
  const tiles: NewTabTile[] = [];
  const seen = new Set<string>();
  for (const entry of profile.history) {
    const host = thumbnailKey(entry.url);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    tiles.push({ url: entry.url, title: entry.title || host, host, thumbnail: profile.thumbnails.get(entry.url) });
    if (tiles.length === TILE_LIMIT) break;
  }
  return tiles;
}

// Self-contained page: inline styles and data: thumbnails only, so opening a new tab makes no network request.
export const NEW_TAB_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

export function newTabPage(profile: Storage, incognito: boolean): string {
  const tiles = incognito || !profile.settings.rememberHistory ? [] : newTabTiles(profile);
  const grid = tiles.map(tile => {
    const letter = escapeHTML(((tile.title.trim() || tile.host)[0] || '?').toUpperCase());
    const preview = tile.thumbnail
      ? `<img src="${tile.thumbnail}" alt="">`
      : `<span class="letter">${letter}</span>`;
    return `<a class="tile" href="${escapeHTML(tile.url)}" title="${escapeHTML(tile.title)}">` +
      `<div class="shot">${preview}</div>` +
      `<div class="label"><b>${letter}</b><span>${escapeHTML(tile.title)}</span></div>` +
      `<small>${escapeHTML(tile.host)}</small></a>`;
  }).join('');
  return `<!doctype html><meta charset="utf-8"><title>New tab</title>
<style>
body{background:radial-gradient(ellipse at 50% 20%,#20243a,#101114 65%);color:#eff0fa;margin:0;min-height:100vh;
  display:flex;flex-direction:column;align-items:center;font:14px system-ui,sans-serif;-webkit-font-smoothing:antialiased}
header{text-align:center;margin-top:${tiles.length ? '9vh' : '28vh'}}
h1{font-size:54px;margin:0;letter-spacing:-3px}h1 span{color:#98a4ff}p{color:#acb0c3;margin:8px 0 0}
main{display:grid;grid-template-columns:repeat(4,200px);gap:18px;margin:44px 20px 40px}
@media (max-width:920px){main{grid-template-columns:repeat(2,200px)}}
.tile{display:flex;flex-direction:column;gap:7px;color:inherit;text-decoration:none;border-radius:14px;padding:8px;
  transition:background-color .12s}
.tile:hover{background:#ffffff0d}.tile:focus-visible{outline:2px solid #8b96ff}
.shot{height:116px;border-radius:10px;overflow:hidden;background:#1a1c26;border:1px solid #2a2d3a;display:grid;place-items:center}
.shot img{width:100%;height:100%;object-fit:cover;object-position:top}
.letter{font-size:38px;font-weight:650;color:#98a4ff}
.label{display:flex;align-items:center;gap:7px;min-width:0}
.label b{flex:none;width:18px;height:18px;border-radius:5px;background:#8b96ff2a;color:#c3c9ff;font-size:11px;display:grid;place-items:center}
.label span,small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.label span{font-size:13px}small{color:#8d92a6;font-size:11.5px;padding-left:25px}
</style>
<header><h1><span>☾</span> Nyx</h1><p>${incognito ? 'Private browsing · ' : ''}Press Ctrl + L to search or enter an address</p></header>
${grid ? `<main aria-label="Recent sites">${grid}</main>` : ''}`;
}

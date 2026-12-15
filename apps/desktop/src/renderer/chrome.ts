// Classic script: no imports or CommonJS globals in the shell.
(() => {
  const { send, subscribe, focusAddress, onMemory, onPurged } = window.nyxChrome;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const btn = (id: string) => $<HTMLButtonElement>('#' + id);
  const field = (id: string) => $<HTMLInputElement>('#' + id);
  const url = field('url'), query = field('query'), filter = field('filter');
  const paths: Record<string, string> = {
    extensions: 'M9 3H4v6a3 3 0 1 0 0 6v5h5a3 3 0 1 1 6 0h5v-5a3 3 0 1 0 0-6V3h-5a3 3 0 1 0-6 0Z',
    offline: 'M3 3l18 18M5 7l-3 2m7-4q7-1 13 4M5 12l4-2m5 0 5 2M8 15q4-3 8 0M12 18v.3',
    key: 'M14 10a5 5 0 1 0-4 4l2 2h3v3h3v2h4v-4zM7 7h.1',
    plus: 'M5 12h14M12 5v14', close: 'M6 6l12 12M18 6 6 18',
    back: 'M20 12H4m7-7-7 7 7 7', forward: 'M4 12h16m-7-7 7 7-7 7',
    reload: 'M20 10a8 8 0 1 0 0 5M20 4v6h-6',
    restore: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 8v8m-4-4h8',
    lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 15v2',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',
    star: 'M12 2l3.1 6.4 7 1-5 5 1.2 7-6.3-3.3-6.3 3.3 1.2-7-5-5 7-1Z',
    shields: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6ZM8 12l3 3 5-6',
    bookmarks: 'M6 3h12v18l-6-4-6 4Z', history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v6l4 2',
    downloads: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    mask: 'M2 8q10 5 20 0-1 15-10 8Q3 23 2 8ZM6 13l2 1m8 0 2-1',
    sound: 'M3 9h4l5-5v16l-5-5H3ZM16 9q3 3 0 6M19 6q6 6 0 12',
    muted: 'M3 9h4l5-5v16l-5-5H3ZM16 9l6 6m0-6-6 6',
    music: 'M9 18V6l12-3v12M9 18a3 3 0 1 1-3-3h3M21 15a3 3 0 1 1-3-3h3',
    play: 'M7 4v16l13-8Z', pause: 'M8 5v14M16 5v14',
    previous: 'M5 5v14M19 5v14L8 12Z', next: 'M19 5v14M5 5v14l11-7Z',
    up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6',
    moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
    globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3.5 9h17M3.5 15h17M12 3q-4.5 9 0 18M12 3q4.5 9 0 18',
  };
  function icon(name: string) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('fill', 'inherit');
    svg.setAttribute('fill', 'none');
    path.setAttribute('d', paths[name]);
    svg.append(path);
    return svg;
  }
  function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
    const el = document.createElement(tag);
    el.textContent = text;
    el.className = cls;
    return el;
  }
  function button(label: string, click: () => void, glyph?: string) {
    const el = node('button', glyph ? '' : label);
    if (glyph) el.append(icon(glyph));
    el.title = label;
    el.onclick = e => { e.stopPropagation(); click(); };
    return el;
  }
  document.querySelectorAll<HTMLElement>('[data-icon]').forEach(el => el.prepend(icon(el.dataset.icon!)));
  let state: BrowserState;
  let active: TabInfo;
  let memory: MemoryReport | undefined;
  let purgeResult = '';
  const tierLabels = { normal: 'Normal', moderate: 'Saving', critical: 'Critical' };
  let lastTabs = '';
  let lastBookmarks = '';
  let lastPanel = '';
  let lastExtensionActions = '';
  const extensionActions = $('#extension-actions');
  function badgeColor(value: string) {
    return typeof value === 'string' && value.length <= 64 &&
      /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%+\-\s]+\)|[a-z]{3,20})$/i.test(value)
      ? value : '#8b96ff';
  }
  function extensionActionButton(action: ExtensionActionInfo) {
    const el = node('button', '', 'extension-action');
    el.type = 'button';
    el.dataset.extensionId = action.id;
    const title = action.title || action.name;
    el.title = title;
    el.setAttribute('aria-label', title);
    const initial = () => node('span', (action.name || action.title || '?').trim().charAt(0).toUpperCase() || '?', 'extension-initial');
    if (action.icon && /^data:image\/(?:png|jpe?g|webp|gif|ico|bmp);base64,/i.test(action.icon)) {
      const img = node('img');
      img.alt = '';
      img.src = action.icon;
      img.onerror = () => img.replaceWith(initial());
      el.append(img);
    } else el.append(initial());
    const badge = node('span', action.badgeText || '', 'extension-badge');
    badge.style.backgroundColor = badgeColor(action.badgeColor);
    el.append(badge);
    el.onclick = e => {
      e.stopPropagation();
      const rect = el.getBoundingClientRect();
      send('extensionClick', action.id, {
        x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height),
      });
    };
    return el;
  }
  // Toolbar buttons that open a side panel. Everything else lives in the ⋮ menu.
  const panels: Panel[] = ['menu', 'extensions', 'passwords', 'shields', 'downloads'];
  for (const panel of panels) btn(panel).onclick = () => send('panel', state.panel === panel ? null : panel);
  for (const id of ['new','back','forward','reload','bookmark'] as const)
    btn(id).onclick = () => send(id);
  // Double-clicking an empty part of the strip is handled by the OS title bar; keep it from opening tabs.
  $('#drag-space').ondblclick = e => e.preventDefault();
  // Middle-click in the strip never autoscrolls or pastes.
  $('#strip').onmousedown = e => { if (e.button === 1) e.preventDefault(); };
  for (const id of ['previous','toggle','next'] as const) btn(id).onclick = () => send('media', id);
  btn('add-listing').onclick = () => {
    if (state.listing) send('addListing', state.listing.id);
  };
  btn('leave-error').onclick = () => active.back ? send('back') : send('navigate', 'nyx://newtab/');
  btn('retry').onclick = () => send('reload');
  btn('jump').onclick = () => send('switch', state.player!.id);
  btn('mute').onclick = () => send('mute', state.player!.id);
  btn('done').onclick = () => send('find', false);
  btn('dismiss').onclick = () => send('panel', null);
  btn('up').onclick = () => send('search', query.value, false, true);
  btn('down').onclick = () => send('search', query.value, true, true);
  query.oninput = () => send('search', query.value, true, false);
  query.onkeydown = e => { if (e.key === 'Enter') send('search', query.value, !e.shiftKey, true); };
  const displayURL = () => active.url.startsWith('nyx:') ? '' : active.url;
  /** Unfocused, the address bar hides https:// and www. like Chrome; the lock icon carries the security state. */
  const shortURL = () => {
    const full = displayURL();
    if (!/^https:\/\//i.test(full)) return full;
    let rest = full.slice(8);
    if (/^www\.[^/?#]*\./i.test(rest)) rest = rest.slice(4);
    return rest.replace(/^([^/?#]+)\/$/, '$1');
  };
  const showURL = () => { url.value = document.activeElement === url ? displayURL() : shortURL(); };
  const suggestions = $('#suggestions');
  let cursor = -1;
  let results: Entry[] = [];
  // What the user typed, without the inline completion, and whether the last edit may be completed.
  let typed = '';
  let completing = false;
  window.nyxChrome.onSuggestions((items, inline) => {
    cursor = -1;
    results = items;
    suggestions.hidden = !items.length;
    suggestions.replaceChildren(...items.map(entry => {
      const row = button(entry.title, () => { send('navigate', entry.url); url.blur(); });
      row.onmousedown = e => e.preventDefault();
      row.replaceChildren(node('strong', entry.title), node('small', entry.url));
      return row;
    }));
    if (completing && inline && document.activeElement === url && url.value === typed &&
        url.selectionStart === typed.length && url.selectionEnd === typed.length &&
        inline.length > typed.length && inline.toLowerCase().startsWith(typed.toLowerCase())) {
      url.value = typed + inline.slice(typed.length);
      url.setSelectionRange(typed.length, url.value.length);
    }
  });
  // Select everything on the first click, but let a drag select part of the address.
  let clickFocus = false;
  url.onmousedown = () => { clickFocus = document.activeElement !== url; };
  url.onmouseup = e => {
    if (clickFocus && url.selectionStart === url.selectionEnd) { e.preventDefault(); url.select(); }
    clickFocus = false;
  };
  url.onfocus = () => { url.value = displayURL(); typed = url.value; url.select(); send('suggest', ''); };
  url.oninput = e => {
    typed = url.value;
    const input = e as InputEvent;
    completing = input.inputType === 'insertText' && !input.isComposing;
    send('suggest', url.value);
  };
  url.onblur = () => { completing = false; send('suggest', null); if (active) url.value = shortURL(); };
  url.oncontextmenu = e => { e.preventDefault(); send('addressMenu', { x: e.clientX, y: e.clientY }); };
  url.onkeydown = e => {
    if (e.isComposing) return;
    if (results.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      cursor = e.key === 'ArrowDown' ? (cursor + 1) % results.length :
        (cursor <= 0 ? results.length : cursor) - 1;
      [...suggestions.children].forEach((el, i) => el.classList.toggle('selected', i === cursor));
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      let value = results[cursor]?.url ?? url.value;
      if (e.ctrlKey && cursor < 0) {
        // Ctrl+Enter: "example" -> www.example.com, ignoring any inline completion.
        const plain = url.selectionEnd === url.value.length && url.selectionStart !== url.selectionEnd
          ? url.value.slice(0, url.selectionStart ?? 0) : url.value;
        const word = plain.trim();
        if (/^[^\s./:?#@]+$/.test(word)) value = 'www.' + word + '.com';
      }
      send(e.altKey ? 'openAddress' : 'navigate', value);
      url.blur();
    }
    if (e.key === 'Escape') { url.value = displayURL(); typed = url.value; url.select(); send('suggest', null); }
  };
  focusAddress(() => {
    url.focus();
    url.select();
    requestAnimationFrame(() => { url.focus(); url.select(); });
  });

  function tabTitle(tab: TabInfo) {
    const mb = memory?.tabMB[tab.id];
    const usage = tab.sleeping ? 'Sleeping · Click to wake'
      : mb === undefined ? 'Measuring RAM…' : Math.round(mb) + ' MB · Renderer process';
    return (tab.error || tab.title) + '\n' + usage + '\n' + tab.url;
  }

  function updateMemory() {
    const total = memory?.totalMB == null ? '— MB' : Math.round(memory.totalMB) + ' MB';
    const tier = memory ? tierLabels[memory.tier] : '';
    const sleeping = state.sleepingCount + (state.sleepingCount === 1 ? ' sleeping tab' : ' sleeping tabs');
    btn('shields').title = 'Shields and memory · Nyx RAM ' + total + ' · ' + sleeping;
    const menuRam = document.querySelector<HTMLElement>('#menu-ram');
    if (menuRam) menuRam.textContent = total;
    const menuSleeping = document.querySelector<HTMLElement>('#menu-sleeping');
    if (menuSleeping) menuSleeping.textContent = sleeping;
    for (const badge of document.querySelectorAll<HTMLElement>('.pressure')) {
      badge.textContent = tier;
      badge.dataset.tier = memory?.tier ?? '';
    }
    if (state.panel === 'shields' || state.panel === 'settings') {
      $('#nyx-ram').textContent = total;
      $('#sleep-count').textContent = sleeping;
    }
  }

  onMemory(report => {
    memory = report;
    if (!state) return;
    updateMemory();
    for (const tab of state.tabs) { const el = tabEls.get(tab.id); if (el) el.title = tabTitle(tab); }
  });
  onPurged(slept => {
    purgeResult = slept === 1 ? '1 tab put to sleep.' : slept + ' tabs put to sleep.';
    if (state?.panel === 'shields' || state?.panel === 'settings') $('#purge-result').textContent = purgeResult;
  });

  // Tab elements are kept per id, so a state push while the mouse is down never replaces the tab being dragged.
  const tabEls = new Map<number, HTMLElement>();
  const strip = $('#tabs');
  interface TabDrag {
    id: number; el: HTMLElement; pointer: number; startX: number; started: boolean;
    els: HTMLElement[]; rects: DOMRect[]; from: number; to: number; min: number; max: number;
  }
  let drag: TabDrag | null = null;
  let tabsDirty = false;

  function startDrag(e: PointerEvent, id: number, el: HTMLElement) {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    // Chrome activates a tab on press, not on release.
    if (id !== state.active) send('switch', id);
    const els = [...strip.children] as HTMLElement[];
    const from = els.indexOf(el);
    if (from < 0) return;
    const pinned = els.filter(other => other.classList.contains('pinned')).length;
    const isPinned = el.classList.contains('pinned');
    drag = {
      id, el, pointer: e.pointerId, startX: e.clientX, started: false, els,
      rects: els.map(other => other.getBoundingClientRect()), from, to: from,
      min: isPinned ? 0 : pinned, max: isPinned ? pinned - 1 : els.length - 1,
    };
    el.setPointerCapture(e.pointerId);
  }

  function moveDrag(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    const offset = e.clientX - d.startX;
    if (!d.started) {
      if (Math.abs(offset) < 5) return;
      d.started = true;
      d.el.dataset.dragging = '';
      strip.classList.add('reordering');
    }
    const r = d.rects;
    const self = r[d.from];
    // Pinned and unpinned tabs each reorder only inside their own group.
    const dx = Math.max(r[d.min].left - self.left, Math.min(r[d.max].right - self.right, offset));
    const center = self.left + self.width / 2 + dx;
    let to = d.from;
    for (let i = d.from + 1; i <= d.max; i++) if (center > r[i].left + r[i].width / 2) to = i;
    for (let i = d.from - 1; i >= d.min; i--) if (center < r[i].left + r[i].width / 2) to = i;
    d.to = to;
    d.el.style.transform = 'translateX(' + dx + 'px)';
    d.els.forEach((other, i) => {
      if (other === d.el) return;
      const shift = i > d.from && i <= to ? -self.width : i < d.from && i >= to ? self.width : 0;
      other.style.transform = shift ? 'translateX(' + shift + 'px)' : '';
    });
  }

  function endDrag(e: PointerEvent, cancel: boolean) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    drag = null;
    strip.classList.remove('reordering');
    delete d.el.dataset.dragging;
    for (const other of d.els) other.style.transform = '';
    const moved = d.started && !cancel && d.to !== d.from && d.el.isConnected;
    if (moved) {
      // Show the drop at once; the state push that follows confirms the same order.
      if (d.to > d.from) d.els[d.to].after(d.el); else d.els[d.to].before(d.el);
      send('moveTab', d.id, d.to);
    }
    if (tabsDirty && !moved) renderTabs();
    tabsDirty = false;
  }

  // Closing with the mouse keeps tab widths until the pointer leaves the strip, so the next
  // close button lands under the cursor (Chrome does the same).
  function freezeWidths() {
    const sample = [...strip.children].find(el => !el.classList.contains('pinned'));
    if (!sample) return;
    strip.style.setProperty('--frozen-w', sample.getBoundingClientRect().width + 'px');
    strip.classList.add('frozen');
  }
  strip.onmouseleave = () => strip.classList.remove('frozen');

  function tabElement(id: number) {
    const el = node('div', '', 'tab');
    el.setAttribute('role', 'tab');
    el.onpointerdown = e => startDrag(e, id, el);
    el.onpointermove = moveDrag;
    el.onpointerup = e => endDrag(e, false);
    el.onpointercancel = e => endDrag(e, true);
    // Middle-click closes; keep it from starting autoscroll.
    el.onmousedown = e => { if (e.button === 1) e.preventDefault(); };
    el.onauxclick = e => { if (e.button === 1) { e.preventDefault(); freezeWidths(); send('close', id); } };
    el.ondblclick = e => e.preventDefault();
    el.oncontextmenu = e => { e.preventDefault(); send('tabMenu', id, { x: e.clientX, y: e.clientY }); };
    return el;
  }

  function fillTab(el: HTMLElement, tab: TabInfo) {
    const isActive = tab.id === state.active;
    el.className = 'tab' + (isActive ? ' active' : '') + (tab.sleeping ? ' sleeping' : '') + (tab.pinned ? ' pinned' : '');
    el.setAttribute('aria-selected', String(isActive));
    el.title = tabTitle(tab);
    let favicon: Element;
    if (tab.sleeping) {
      favicon = icon('moon');
      favicon.classList.add('sleep-badge');
    } else if (tab.loading && !tab.error) {
      favicon = node('span', '', 'spinner');
      // Keep every spinner in phase across redraws instead of restarting the turn.
      (favicon as HTMLElement).style.animationDelay = -(performance.now() % 800) + 'ms';
    } else if (tab.icon.startsWith('https://')) {
      const img = node('img');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = tab.icon;
      img.onerror = () => { const fallback = icon('globe'); fallback.classList.add('tab-icon'); img.replaceWith(fallback); };
      favicon = img;
    } else favicon = icon('globe');
    favicon.classList.add('tab-icon');
    const parts: Node[] = [favicon, node('span', tab.error || tab.title, 'tab-title')];
    if (!tab.sleeping && (tab.audible || tab.muted || state.player?.id === tab.id)) {
      const audio = button(tab.muted ? 'Unmute tab' : 'Mute tab', () => send('mute', tab.id), tab.muted ? 'muted' : 'sound');
      audio.classList.add('tab-audio');
      parts.push(audio);
    }
    const close = button('Close tab (Ctrl+W)', () => { freezeWidths(); send('close', tab.id); }, 'close');
    close.classList.add('close');
    parts.push(close);
    el.replaceChildren(...parts);
  }

  function renderTabs() {
    const ids = new Set(state.tabs.map(tab => tab.id));
    for (const tab of state.tabs) {
      let el = tabEls.get(tab.id);
      if (!el) { el = tabElement(tab.id); tabEls.set(tab.id, el); }
      fillTab(el, tab);
    }
    // Reorder, add and remove only once the user lets go of a dragged tab.
    if (drag?.started) { tabsDirty = true; return; }
    for (const [id, el] of tabEls) if (!ids.has(id)) { el.remove(); tabEls.delete(id); }
    const order = state.tabs.map(tab => tabEls.get(tab.id)!);
    if (order.length !== strip.children.length || order.some((el, i) => strip.children[i] !== el)) strip.replaceChildren(...order);
    sizeTabs();
  }

  /** Mark how narrow the unpinned tabs are; hiding their parts never changes their width, so this cannot loop. */
  function sizeTabs() {
    const sample = [...strip.children].find(el => !el.classList.contains('pinned'));
    const width = sample ? sample.getBoundingClientRect().width : Infinity;
    strip.classList.toggle('narrow', width < 100);
    strip.classList.toggle('tiny', width < 60);
  }
  new ResizeObserver(sizeTabs).observe(strip);

  function bookmarkChip(entry: Entry) {
    const el = node('button');
    el.type = 'button';
    el.title = entry.title + '\n' + entry.url;
    const glyph = () => node('span', (entry.title || entry.url).replace(/^https?:\/\/(www\.)?/, '').charAt(0).toUpperCase() || '?', 'glyph');
    if (entry.icon && /^https:\/\//.test(entry.icon)) {
      const img = node('img');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = entry.icon;
      img.onerror = () => img.replaceWith(glyph());
      el.append(img);
    } else el.append(glyph());
    el.append(node('span', entry.title || entry.url));
    el.onclick = e => send(e.ctrlKey || e.metaKey ? 'openTab' : 'navigate', entry.url);
    el.onauxclick = e => { if (e.button === 1) { e.preventDefault(); send('openTab', entry.url); } };
    el.onmousedown = e => { if (e.button === 1) e.preventDefault(); };
    el.oncontextmenu = e => {
      e.preventDefault();
      send('bookmarkMenu', entry.url, { x: e.clientX, y: e.clientY });
    };
    return el;
  }

  function checkbox(text: string, checked: boolean, set: (value: boolean) => void) {
    const label = node('label', text);
    const input = node('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.onchange = () => set(input.checked);
    label.append(input);
    return label;
  }

  // ---------- Side panels ----------
  Object.assign(paths, {
    edit: 'M4 20h4L19 9l-4-4L4 16Zm9-13 4 4',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6m4-6v6',
    folder: 'M3 6h6l2 2h10v11H3Z',
    open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
    minus: 'M5 12h14',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19 12l2-1-1-3-2 .2-1.2-1.2L17 5l-3-1-1 2h-2l-1-2-3 1 .2 2L6 8.2 4 8l-1 3 2 1v0l-2 1 1 3 2-.2 1.2 1.2L7 19l3 1 1-2h2l1 2 3-1-.2-2 1.2-1.2 2 .2 1-3Z',
  });
  let drawnPanel: Panel | null = null;
  let editing = '';
  let editError = '';
  let showClear = false;
  let historyLimit = 150;
  const clearChoice: ClearDataOptions = { range: 'hour', history: true, cache: true, cookies: false };

  function iconButton(label: string, glyph: string, click: () => void, key = '') {
    const b = button(label, click, glyph);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    if (key) b.dataset.key = key;
    return b;
  }
  function textButton(label: string, click: () => void, key = '', cls = 'action-btn') {
    const b = button(label, click);
    b.type = 'button';
    b.className = cls;
    if (key) b.dataset.key = key;
    return b;
  }
  function hostOf(raw: string) {
    try { return new URL(raw).hostname.replace(/^www\./, ''); } catch { return raw; }
  }
  /** Letter tile, or the site's own https favicon (as on the bookmarks bar). Never a favicon service. */
  function siteGlyph(entry: Entry) {
    const letter = () => node('span', (entry.title.trim() || hostOf(entry.url) || '?').charAt(0).toUpperCase(), 'glyph');
    if (entry.icon && /^https:\/\//.test(entry.icon)) {
      const img = node('img', '', 'favicon');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = entry.icon;
      img.onerror = () => img.replaceWith(letter());
      return img;
    }
    return letter();
  }
  function empty(title: string, hint = '') {
    const box = node('div', '', 'empty');
    box.append(node('strong', title));
    if (hint) box.append(node('p', hint));
    return box;
  }
  function toggle(text: string, hint: string, checked: boolean, set: (value: boolean) => void) {
    const label = node('label', '', 'setting');
    const copy = node('span', '', 'setting-copy');
    copy.append(node('span', text));
    if (hint) copy.append(node('small', hint));
    const input = node('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.onchange = () => set(input.checked);
    label.append(copy, input);
    return label;
  }
  function settingsSection(id: string, title: string, ...children: (Node | string)[]) {
    const box = node('div', '', 'settings-section');
    box.id = 'settings-' + id;
    box.setAttribute('role', 'region');
    box.setAttribute('aria-labelledby', box.id + '-title');
    const heading = node('h3', title);
    heading.id = box.id + '-title';
    box.append(heading, ...children);
    return box;
  }
  function engineSelect() {
    const engines = node('select');
    for (const engine of ['DuckDuckGo', 'Google']) engines.append(new Option(engine, engine));
    engines.value = state.engine;
    engines.onchange = () => send('engine', engines.value as Engine);
    const label = node('label', '', 'setting');
    const copy = node('span', '', 'setting-copy');
    copy.append(node('span', 'Search engine'), node('small', 'Used in the address bar and on the new-tab page.'));
    label.append(copy, engines);
    return label;
  }
  function memoryCard() {
    const card = node('div', '', 'memory-card');
    const row = node('div', '', 'memory-row');
    const total = node('strong');
    total.id = 'nyx-ram';
    total.title = 'Total working set across all Nyx processes and windows';
    row.append(node('span', 'Nyx RAM'), total, node('span', '', 'pressure'));
    const actions = node('div', '', 'memory-row');
    const sleeping = node('small');
    sleeping.id = 'sleep-count';
    const purge = textButton('Turbo RAM Purge', () => send('sleepIdle'), 'purge');
    purge.title = 'Put eligible background tabs to sleep and clear the code cache';
    const result = node('div', purgeResult);
    result.id = 'purge-result';
    result.setAttribute('role', 'status');
    actions.append(sleeping, purge);
    card.append(row, toggle('Memory Saver', 'Sleeps tabs you haven’t used for a while. Playing tabs stay awake.',
      state.memorySaver, v => send('memorySaver', v)), actions, result);
    return card;
  }
  function siteShields() {
    if (!/^https?:/.test(active.url)) return [node('p', 'Open a website to change its Shields settings.')];
    const group = node('div', '', 'segments');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Shields level for this site');
    for (const mode of ['strict', 'standard', 'off'] as const) {
      const b = textButton(mode[0].toUpperCase() + mode.slice(1), () => send('mode', mode), 'mode-' + mode, '');
      b.classList.toggle('selected', state.mode === mode);
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(state.mode === mode));
      group.append(b);
    }
    return [node('h3', new URL(active.url).hostname), node('div', '', 'metric'), group,
      node('p', 'Strict adds CNAME checks and YouTube ad filtering. Off allowlists this site.'),
      toggle('Allowlist this site', '', state.mode === 'off', checked => send('mode', checked ? 'off' : 'strict'))];
  }
  function formatSize(bytes: number) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(0) + ' KB';
    if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
    return (bytes / 1073741824).toFixed(2) + ' GB';
  }
  function drawFailureTips(failure: NonNullable<BrowserState['failure']>) {
    const tips = document.querySelector<HTMLElement>('#error-tips');
    if (tips) tips.replaceChildren(...(failure.tips ?? []).map(tip => node('li', tip)));
  }
  function drawZoom() {
    const zoom = document.querySelector<HTMLButtonElement>('#zoom');
    if (!zoom) return;
    const percent = state.zoom || 100;
    zoom.hidden = percent === 100 || !!state.failure;
    zoom.textContent = percent + '%';
    zoom.title = 'Zoom ' + percent + '% · Click to reset (Ctrl+0)';
    zoom.setAttribute('aria-label', 'Zoom ' + percent + ' percent. Reset to 100 percent');
  }
  const zoomButton = document.querySelector<HTMLButtonElement>('#zoom');
  if (zoomButton) zoomButton.onclick = () => send('zoom', 0);

  function focusables() {
    return [...document.querySelectorAll<HTMLElement>('#items button, #items input, #items select, #items a[href]')]
      .filter(el => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0);
  }
  // Arrow keys move between controls in a panel; Escape (handled in main) closes it.
  $('aside').addEventListener('keydown', e => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    if (target instanceof HTMLSelectElement) return;
    const typing = target instanceof HTMLInputElement && target.type !== 'checkbox';
    if (typing && !(target === filter && e.key === 'ArrowDown')) return;
    const list = focusables();
    if (!list.length) return;
    const index = list.indexOf(target);
    let next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1
      : e.key === 'ArrowDown' ? Math.min(list.length - 1, index + 1) : index - 1;
    e.preventDefault();
    if (next < 0) { if (!filter.hidden) filter.focus(); return; }
    list[next].focus();
    list[next].scrollIntoView({ block: 'nearest' });
  });

  function drawPanel() {
    const aside = $('aside');
    const focused = document.activeElement as HTMLElement | null;
    const key = focused && aside.contains(focused) ? focused.dataset.key : undefined;
    const scroll = aside.scrollTop;
    renderPanel();
    if (state.panel === 'settings' || state.panel === 'shields') {
      // Redraws (e.g. after the Widevine probe) must not leave the live RAM and blocked counters empty.
      updateMemory();
      const metric = document.querySelector<HTMLElement>('.metric');
      if (metric) metric.textContent = active.blocked + ' blocked in this tab';
    }
    const opened = state.panel !== drawnPanel;
    drawnPanel = state.panel;
    if (!state.panel) return;
    if (opened) {
      aside.scrollTop = 0;
      // Put keyboard focus in the panel so arrow keys and Escape work right away.
      const first = !filter.hidden ? filter : focusables()[0];
      first?.focus({ preventScroll: true });
      return;
    }
    aside.scrollTop = scroll;
    if (key) aside.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  function renderPanel() {
    const panel = state.panel;
    $('aside').hidden = !panel;
    if (!panel) { editing = ''; showClear = false; historyLimit = 150; return; }
    const titles: Partial<Record<Panel, string>> = { shields: 'Shields & memory', passwords: 'Passwords & autofill', menu: 'Nyx' };
    $('h2').textContent = titles[panel] ?? panel[0].toUpperCase() + panel.slice(1);
    const items = $('#items');
    items.replaceChildren();
    items.dataset.panel = panel;
    filter.hidden = !['bookmarks', 'downloads', 'history'].includes(panel);
    filter.placeholder = 'Search ' + panel;
    if (panel === 'menu') {
      const open = (name: Panel) => () => send('panel', name);
      const run = (action: 'new' | 'private' | 'reopen') => () => { send('panel', null); send(action); };
      const entry = (label: string, click: () => void, keys = '') => {
        const b = button(label, click);
        b.dataset.key = 'menu-' + label;
        if (keys) b.append(node('kbd', keys));
        return b;
      };
      const meta = button('Memory', open('shields'));
      meta.className = 'menu-meta';
      meta.title = 'Shields, memory saver and sleeping tabs';
      const ram = node('strong', '— MB');
      ram.id = 'menu-ram';
      const sleeping = node('span');
      sleeping.id = 'menu-sleeping';
      meta.replaceChildren(icon('moon'), node('span', 'Nyx RAM'), ram, node('span', '·'), sleeping, node('span', '', 'pressure'));
      const zoom = node('div', '', 'menu-zoom');
      const percent = state.zoom || 100;
      const reset = textButton(percent + '%', () => send('zoom', 0), 'zoom-reset', 'zoom-value');
      reset.title = 'Reset zoom (Ctrl+0)';
      reset.setAttribute('aria-label', 'Zoom ' + percent + ' percent. Reset');
      zoom.append(node('span', 'Zoom'), iconButton('Zoom out (Ctrl+−)', 'minus', () => send('zoom', -1), 'zoom-out'),
        reset, iconButton('Zoom in (Ctrl++)', 'plus', () => send('zoom', 1), 'zoom-in'));
      items.append(meta,
        entry('New tab', run('new'), 'Ctrl+T'), entry('New window', () => { send('panel', null); send('newWindow'); }, 'Ctrl+N'),
        entry('New private window', run('private'), 'Ctrl+Shift+N'),
        entry('Reopen closed tab', run('reopen'), 'Ctrl+Shift+T'), node('hr'),
        entry('Bookmarks', open('bookmarks'), 'Ctrl+Shift+O'),
        entry(state.bookmarksBar ? 'Hide bookmarks bar' : 'Show bookmarks bar', () => send('bookmarksBar', !state.bookmarksBar), 'Ctrl+Shift+B'),
        entry('History', open('history'), 'Ctrl+H'), entry('Downloads', open('downloads'), 'Ctrl+J'),
        entry('Passwords & autofill', open('passwords')), entry('Extensions', open('extensions')), node('hr'),
        zoom,
        entry('Find in page', () => { send('panel', null); send('find', true); }, 'Ctrl+F'),
        entry('Print…', () => { send('panel', null); send('print'); }, 'Ctrl+P'),
        entry('Developer tools', () => send('devtools'), 'F12'), node('hr'),
        entry('Shields & memory', open('shields')), entry('Updates', open('updates')), entry('Settings', open('settings'), 'Ctrl+,'));
      return;
    }
    if (panel === 'updates') {
      const update = state.updates;
      if (!update) { items.append(node('p', 'Open a regular window to manage updates.')); return; }
      items.append(node('h3', 'Nyx Browser ' + update.current),
        checkbox('Check on startup and daily', update.automatic, enabled => send('autoUpdate', enabled)),
        node('p', update.message || 'Check GitHub for a newer stable release.'));
      if (update.status === 'available') items.append(button('Download update', () => send('update', 'download')));
      if (update.status === 'ready') items.append(button(update.portable ? 'Show in folder' : 'Open installer',
        () => send('update', 'install')));
      if (update.status !== 'busy') items.append(button('Check for updates', () => send('update', 'check')));
      return;
    }
    if (panel === 'extensions') {
      const manager = state.extensions;
      if (!manager) { items.append(node('p', 'Extensions are unavailable in private windows.')); return; }
      const control = (label: string, action: ExtensionAction, id = '') => {
        const b = button(label, () => {
          if (action !== 'remove' || confirm('Remove this extension from Nyx? Unpacked source folders will stay on disk.'))
            send('extension', action, id);
        });
        b.disabled = manager.busy;
        b.dataset.key = 'ext-' + action + '-' + id;
        return b;
      };
      const store = button('Browse Chrome Web Store', () => {
        send('panel', null);
        send('new');
        send('navigate', 'https://chromewebstore.google.com/category/extensions');
      });
      store.className = 'action-btn';
      items.append(store, node('p', 'On an extension listing, choose Add to Nyx beside the address bar. Some Chrome APIs are unavailable.'));
      if (state.listing && !state.listing.installed) {
        const add = button('Add to Nyx', () => btn('add-listing').click());
        add.disabled = manager.busy;
        items.append(add);
      }
      items.append(control('Install signed CRX…', 'crx'), control('Load unpacked extension', 'install'),
        checkbox('Auto-update store extensions', manager.automatic, enabled => send('extensionUpdates', enabled)));
      if (manager.busy || manager.notice) {
        const info = node('p', manager.busy ? 'Working…' : manager.notice);
        info.setAttribute('role', 'status');
        items.append(info);
      }
      if (!manager.entries.length) items.append(empty('No extensions installed', 'Add one from the Chrome Web Store or load an unpacked folder.'));
      for (const e of manager.entries) {
        const card = node('div', '', 'memory-card extension-card');
        const actions = node('div', '', 'extension-actions');
        card.append(node('strong', e.name), node('small', e.version + (e.enabled ? ' · Enabled' : ' · Disabled')));
        if (e.error) card.append(node('p', e.error));
        if (e.popup) actions.append(control('Open', 'popup', e.id));
        if (e.source === 'store' && e.enabled) actions.append(control('Check for update', 'upgrade', e.id));
        if (e.options) actions.append(control('Options', 'options', e.id));
        actions.append(e.enabled ? control('Disable', 'disable', e.id) : control('Enable', 'enable', e.id),
          control('Remove', 'remove', e.id));
        card.append(actions);
        items.append(card);
      }
      return;
    }
    if (panel === 'passwords') {
      if (state.private) { items.append(node('p', 'Unavailable in private windows.')); return; }
      items.append(checkbox('Save and fill passwords', state.autofill, v => send('autofill', v)));
      if (!state.vault) items.append(node('p', 'Saving and filling require a sandboxed browser and an unlocked system keyring.'));
      if (!state.loginSite) { items.append(node('p', 'Open an HTTPS login page first.')); return; }
      items.append(node('h3', state.loginSite));
      if (!state.accounts.length) items.append(node('p', 'No saved logins here. Submit a sign-in form and choose Save when Nyx asks.'));
      const site = state.loginSite;
      for (const name of state.accounts) {
        const row = node('div', '', 'row');
        const fill = button('Fill', () => send('fill', site, name));
        fill.disabled = !state.vault || !state.autofill;
        fill.dataset.key = 'fill-' + name;
        row.append(node('span', name || 'No username', 'item'), fill,
          button('Delete', () => { if (confirm('Delete this saved login?')) send('forget', site, name); }));
        items.append(row);
      }
      return;
    }
    if (panel === 'shields') {
      items.append(memoryCard(), ...siteShields(),
        toggle('Keep background audio alive', 'Stops sites from pausing media when the window is hidden.', state.keepAlive, v => send('keepAlive', v)),
        toggle('Close to tray while playing', '', state.tray, v => send('tray', v)));
      return;
    }
    if (panel === 'settings') { renderSettings(items); return; }
    if (panel === 'downloads') { renderDownloads(items); return; }
    if (panel === 'history') { renderHistory(items); return; }
    if (panel === 'bookmarks') renderBookmarks(items);
  }

  const matches = (...text: string[]) => {
    const term = filter.value.trim().toLowerCase();
    return !term || text.some(t => t.toLowerCase().includes(term));
  };

  function renderSettings(items: HTMLElement) {
    const nav = node('div', '', 'settings-nav');
    nav.setAttribute('aria-label', 'Settings sections');
    const sections: HTMLElement[] = [];
    const add = (id: string, title: string, short: string, ...children: (Node | string)[]) => {
      const section = settingsSection(id, title, ...children);
      sections.push(section);
      nav.append(textButton(short, () => section.scrollIntoView({ block: 'start', behavior: 'smooth' }), 'nav-' + id, 'chip'));
    };
    const memory = [memoryCard(),
      toggle('Keep background audio alive', 'Stops sites from pausing media when the window is hidden.', state.keepAlive, v => send('keepAlive', v)),
      toggle('Close to tray while playing', 'Music keeps playing from the tray after you close the window.', state.tray, v => send('tray', v))];
    if (state.private) {
      items.append(node('p', 'This is a private window. Changes here last until it closes; open a regular window to change saved settings.', 'note'));
      add('search', 'Search', 'Search', engineSelect());
      add('memory', 'Memory & performance', 'Memory', ...memory);
      items.append(nav, ...sections);
      return;
    }
    add('appearance', 'Appearance', 'Appearance',
      toggle('Show bookmarks bar', 'Appears once you bookmark a page. Ctrl+Shift+B', state.bookmarksBar, v => send('bookmarksBar', v)));
    add('startup', 'On startup and exit', 'Startup',
      toggle('Continue where you left off', 'Reopens your tabs. Pages load only when you switch to them.', state.restoreSession, v => send('restoreSession', v)),
      toggle('Ask before closing a window with tabs', '', state.confirmClose, v => send('confirmClose', v)));
    add('search', 'Search and suggestions', 'Search', engineSelect(),
      toggle('Suggest history and bookmarks', 'Suggestions come from this device only. Nothing you type is sent while typing.', state.suggestions, v => send('suggestions', v)));
    const privacyActions = node('div', '', 'setting-actions');
    privacyActions.append(
      textButton('Clear browsing data…', () => { showClear = true; send('panel', 'history'); }, 'clear-data'),
      textButton('Manage passwords', () => send('panel', 'passwords'), 'manage-passwords'));
    add('privacy', 'Privacy and security', 'Privacy',
      toggle('Save browsing history', 'Also used for new-tab tiles and their local previews.', state.rememberHistory, v => send('rememberHistory', v)),
      toggle('Save and fill passwords', 'Encrypted with your system key store.', state.autofill, v => send('autofill', v)),
      privacyActions,
      node('p', 'Nyx requires sandboxed renderers, isolates site processes and blocks insecure connections outside loopback. These protections stay on when Shields is off.'));
    const shieldsLink = textButton('Shields for this site…', () => send('panel', 'shields'), 'site-shields');
    add('shields', 'Shields', 'Shields',
      node('p', 'Shields block ads, trackers and cross-site tracking on every site. Strict is the default; you can lower it per site.'),
      ...(/^https?:/.test(active.url) ? [node('div', '', 'metric')] : []), shieldsLink);
    add('memory', 'Memory and performance', 'Memory', ...memory);
    add('media', 'Protected media', 'Media', node('p', state.widevine), ...(mediaStatus ? [node('p', mediaStatus)] : []));
    const more = node('div', '', 'setting-actions');
    more.append(textButton('Extensions', () => send('panel', 'extensions'), 'go-extensions'),
      textButton('Updates', () => send('panel', 'updates'), 'go-updates'));
    add('about', 'About Nyx', 'About',
      node('strong', 'Nyx Browser ' + state.version, 'version'),
      node('p', 'Nyx sends no telemetry or usage data. Previews, history and bookmarks stay on this device.'), more);
    items.append(nav, ...sections);
  }

  function renderHistory(items: HTMLElement) {
    if (state.private) { items.append(empty('Private windows don’t save history', 'Pages you visit here are forgotten when the window closes.')); return; }
    const bar = node('div', '', 'panel-actions');
    bar.append(textButton(showClear ? 'Hide clear options' : 'Clear browsing data…', () => { showClear = !showClear; drawPanel(); }, 'toggle-clear'));
    items.append(bar);
    if (showClear) items.append(clearCard());
    if (!state.rememberHistory) items.append(node('p', 'Saving history is off. Turn on “Save browsing history” in Settings to keep new visits.', 'note'));
    let shown = 0;
    let hidden = 0;
    for (const group of state.history) {
      const entries = group.entries.filter(e => matches(e.title, e.url));
      if (!entries.length) continue;
      if (shown >= historyLimit) { hidden += entries.length; continue; }
      const heading = node('h3', group.label, 'day');
      items.append(heading);
      for (const entry of entries) {
        if (shown >= historyLimit) { hidden++; continue; }
        shown++;
        const row = node('div', '', 'row history-row');
        const open = button(entry.title || entry.url, () => send('navigate', entry.url));
        open.className = 'item entry';
        open.dataset.key = 'open-' + entry.url;
        open.title = entry.title + '\n' + entry.url;
        open.onauxclick = e => { if (e.button === 1) { e.preventDefault(); send('openTab', entry.url); } };
        open.onmousedown = e => { if (e.button === 1) e.preventDefault(); };
        open.onclick = e => { e.stopPropagation(); send(e.ctrlKey || e.metaKey ? 'openTab' : 'navigate', entry.url); };
        const text = node('span', '', 'entry-text');
        text.append(node('strong', entry.title || hostOf(entry.url)), node('small', hostOf(entry.url)));
        const time = node('small', entry.time
          ? new Date(entry.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '', 'time');
        open.replaceChildren(time, siteGlyph(entry), text);
        row.append(open, iconButton('Remove from history', 'trash', () => send('forgetVisit', entry.url), 'forget-' + entry.url));
        items.append(row);
      }
    }
    if (hidden) items.append(textButton('Show ' + Math.min(hidden, 150) + ' more', () => { historyLimit += 150; drawPanel(); }, 'more', 'more-btn'));
    if (!shown) items.append(filter.value ? empty('No matching history', 'Try a different word or site name.')
      : empty('No history yet', 'Sites you visit will show up here, grouped by day.'));
  }

  function clearCard() {
    const card = node('div', '', 'memory-card clear-card');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', 'Clear browsing data');
    const range = node('select');
    for (const [value, label] of [['hour', 'Last hour'], ['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['all', 'All time']])
      range.append(new Option(label, value));
    range.value = clearChoice.range;
    range.onchange = () => { clearChoice.range = range.value as ClearRange; };
    const rangeRow = node('label', '', 'setting');
    rangeRow.append(node('span', 'Time range'), range);
    const actions = node('div', '', 'setting-actions');
    const go = textButton('Clear data', () => {
      if (clearChoice.cookies && !confirm('Clear all cookies? You will be signed out of most sites.')) return;
      send('clearData', { ...clearChoice });
      showClear = false;
      drawPanel();
    }, 'clear-go', 'primary-btn');
    actions.append(textButton('Cancel', () => { showClear = false; drawPanel(); }, 'clear-cancel', 'quiet-btn'), go);
    card.append(node('strong', 'Clear browsing data'), rangeRow,
      toggle('Browsing history', 'Visits in the time range and their new-tab previews.', clearChoice.history, v => { clearChoice.history = v; }),
      toggle('Cached images and files', 'All time. Frees disk space; some sites load slower next time.', clearChoice.cache, v => { clearChoice.cache = v; }),
      toggle('Cookies', 'All time. Signs you out of most sites. Extension data is kept.', clearChoice.cookies, v => { clearChoice.cookies = v; }),
      actions);
    return card;
  }

  function renderDownloads(items: HTMLElement) {
    const bar = node('div', '', 'panel-actions');
    bar.append(textButton('Open downloads folder', () => send('downloadsFolder'), 'folder'));
    if (state.downloads.some(d => d.status !== 'progressing'))
      bar.append(textButton('Clear list', () => send('clearDownloads'), 'clear-list', 'quiet-btn'));
    items.append(bar);
    let shown = 0;
    for (const d of state.downloads.filter(d => matches(d.name))) {
      shown++;
      const row = node('div', '', 'row download-row');
      row.dataset.status = d.status;
      const ext = (/\.([a-z0-9]{1,4})$/i.exec(d.name)?.[1] ?? 'file').toUpperCase();
      const info = node('div', '', 'download-info');
      const missing = d.status === 'completed' && d.exists === false;
      const percent = d.total > 0 ? Math.min(100, Math.floor(d.received / d.total * 100)) : -1;
      const status = d.status === 'progressing'
        ? (d.paused ? 'Paused · ' : '') + formatSize(d.received) + (d.total > 0 ? ' of ' + formatSize(d.total) + ' · ' + percent + '%' : '')
        : d.status === 'completed' ? (missing ? 'Deleted' : formatSize(d.total || d.received))
        : d.status === 'cancelled' ? 'Cancelled' : 'Failed';
      const name = node('strong', d.name);
      name.title = d.name;
      info.append(name, node('small', status));
      if (d.status === 'progressing') {
        const bar = node('progress');
        bar.max = 100;
        if (percent >= 0) bar.value = percent;
        bar.setAttribute('aria-label', 'Downloading ' + d.name);
        info.append(bar);
      }
      const kind = node('span', ext.slice(0, 4), 'file-kind');
      if (d.status === 'completed' && !missing) {
        const open = button(d.name, () => send('download', 'open', d.id));
        open.className = 'item entry';
        open.title = 'Open ' + d.name;
        open.dataset.key = 'open-' + d.id;
        open.replaceChildren(kind, info);
        row.append(open, iconButton('Show in folder', 'folder', () => send('download', 'reveal', d.id), 'reveal-' + d.id));
      } else {
        const body = node('div', '', 'item entry');
        body.append(kind, info);
        row.append(body);
      }
      if (d.status === 'progressing') {
        row.append(d.paused
          ? iconButton('Resume', 'play', () => send('download', 'resume', d.id), 'resume-' + d.id)
          : iconButton('Pause', 'pause', () => send('download', 'pause', d.id), 'pause-' + d.id),
        iconButton('Cancel', 'close', () => send('download', 'cancel', d.id), 'cancel-' + d.id));
      } else {
        if (d.retry) row.append(iconButton('Retry', 'reload', () => send('download', 'retry', d.id), 'retry-' + d.id));
        row.append(iconButton('Remove from list', 'close', () => send('download', 'remove', d.id), 'remove-' + d.id));
      }
      items.append(row);
    }
    if (!shown) items.append(filter.value ? empty('No matching downloads') : empty('No downloads yet', 'Files you download in this session appear here.'));
  }

  function renderBookmarks(items: HTMLElement) {
    if (/^https?:\/\//.test(active.url) && !state.bookmarks.some(e => e.url === active.url)) {
      const bar = node('div', '', 'panel-actions');
      const add = textButton('Bookmark this tab', () => send('bookmark'), 'add-bookmark');
      add.prepend(icon('star'));
      bar.append(add);
      items.append(bar);
    }
    // Same order as the bookmarks bar.
    const ordered = [...state.bookmarks].reverse();
    let shown = 0;
    ordered.forEach((entry, index) => {
      if (!matches(entry.title, entry.url)) return;
      shown++;
      const row = node('div', '', 'row bookmark-row');
      if (editing === entry.url) {
        const form = node('div', '', 'edit-form');
        const title = node('input');
        title.value = entry.title;
        title.setAttribute('aria-label', 'Bookmark name');
        title.placeholder = 'Name';
        const address = node('input');
        address.value = entry.url;
        address.setAttribute('aria-label', 'Bookmark address');
        address.placeholder = 'https://';
        address.spellcheck = false;
        const save = () => {
          const value = address.value.trim();
          let ok = false;
          try { ok = /^https?:$/.test(new URL(value).protocol); } catch { /* invalid */ }
          if (!ok) { editError = 'Enter a full http:// or https:// address.'; drawPanel(); return; }
          if (value !== entry.url && state.bookmarks.some(e => e.url === value)) { editError = 'That address is already bookmarked.'; drawPanel(); return; }
          editing = ''; editError = '';
          send('editBookmark', entry.url, { title: title.value, url: value });
          drawPanel();
        };
        for (const input of [title, address]) input.onkeydown = e => { if (e.key === 'Enter') save(); };
        const actions = node('div', '', 'setting-actions');
        actions.append(textButton('Cancel', () => { editing = ''; editError = ''; drawPanel(); }, 'edit-cancel', 'quiet-btn'),
          textButton('Save', save, 'edit-save', 'primary-btn'));
        form.append(title, address);
        if (editError) { const error = node('small', editError, 'form-error'); error.setAttribute('role', 'alert'); form.append(error); }
        form.append(actions);
        row.append(form);
        items.append(row);
        requestAnimationFrame(() => { if (document.activeElement === document.body || !$('aside').contains(document.activeElement)) title.focus(); });
        return;
      }
      const open = button(entry.title || entry.url, () => send('navigate', entry.url));
      open.className = 'item entry';
      open.dataset.key = 'open-' + entry.url;
      open.title = entry.title + '\n' + entry.url;
      open.onclick = e => { e.stopPropagation(); send(e.ctrlKey || e.metaKey ? 'openTab' : 'navigate', entry.url); };
      open.onauxclick = e => { if (e.button === 1) { e.preventDefault(); send('openTab', entry.url); } };
      open.onmousedown = e => { if (e.button === 1) e.preventDefault(); };
      open.oncontextmenu = e => { e.preventDefault(); send('bookmarkMenu', entry.url, { x: e.clientX, y: e.clientY }); };
      const text = node('span', '', 'entry-text');
      text.append(node('strong', entry.title || hostOf(entry.url)), node('small', entry.url.replace(/^https:\/\//, '')));
      open.replaceChildren(siteGlyph(entry), text);
      const up = iconButton('Move up', 'up', () => send('moveBookmark', entry.url, 'earlier'), 'up-' + entry.url);
      up.disabled = index === 0;
      const down = iconButton('Move down', 'down', () => send('moveBookmark', entry.url, 'later'), 'down-' + entry.url);
      down.disabled = index === ordered.length - 1;
      row.append(open,
        iconButton('Edit', 'edit', () => { editing = entry.url; editError = ''; drawPanel(); }, 'edit-' + entry.url),
        up, down,
        iconButton('Delete bookmark', 'trash', () => send('remove', entry.url), 'remove-' + entry.url));
      items.append(row);
    });
    if (!shown) items.append(filter.value ? empty('No matching bookmarks')
      : empty('No bookmarks yet', 'Click the star in the address bar or press Ctrl+D to bookmark a page.'));
  }

  filter.oninput = drawPanel;
  let mediaStatus = '';
  async function probeWidevine() {
    const tryRobustness = async (robustness: string) => {
      const access = await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{
        initDataTypes: ['cenc'],
        videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness }],
      }, {
        initDataTypes: ['webm'],
        videoCapabilities: [{ contentType: 'video/webm; codecs="vp9"', robustness }],
      }]);
      await access.createMediaKeys();
    };
    try {
      await tryRobustness('HW_SECURE_ALL');
      mediaStatus = 'Media keys ready (Widevine L1 hardware-secure).';
      send('mediaProbe', 'L1');
    } catch {
      try {
        await tryRobustness('SW_SECURE_CRYPTO');
        mediaStatus = 'Media keys ready (Widevine L3 software-secure). Playback depends on the service.';
        send('mediaProbe', 'L3');
      } catch {
        mediaStatus = 'Media keys unavailable. Restart Nyx after first installation.';
        send('mediaProbe', 'unavailable');
      }
    }
    if (state.panel === 'settings') drawPanel();
  }
  let toolbarReady = false;
  subscribe(next => {
    const switched = state?.active !== next.active;
    const sleepChanged = state?.sleepingCount !== next.sleepingCount;
    const finding = !state?.find && next.find;
    if (state?.panel !== next.panel) {
      filter.value = '';
      purgeResult = '';
    }
    const probe = next.widevine.startsWith('Installed ') && state?.widevine !== next.widevine;
    state = next;
    if (probe && !state.private) void probeWidevine();
    active = state.tabs.find(t => t.id === state.active)!;
    const tabsKey = JSON.stringify([state.active, state.player?.id,
      state.tabs.map(t => [t.id, t.title, t.url, t.icon, t.error, t.audible, t.muted, t.sleeping, t.pinned, t.loading])]);
    if (lastTabs !== tabsKey) {
      lastTabs = tabsKey;
      renderTabs();
    }
    const extensionActionList = state.private ? [] : state.extensionActions ?? [];
    const extensionActionKey = JSON.stringify(extensionActionList);
    if (lastExtensionActions !== extensionActionKey) {
      lastExtensionActions = extensionActionKey;
      extensionActions.replaceChildren(...extensionActionList.map(extensionActionButton));
    }
    if (switched && document.activeElement === url) send('suggest', null);
    if (switched) $('.tab.active').scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (switched || document.activeElement !== url) showURL();
    url.placeholder = 'Search ' + state.engine + ' or enter address';
    $('main').hidden = !state.failure;
    if (state.failure) {
      const failure = state.failure;
      $('#error-icon').replaceChildren(icon(failure.icon));
      $('#error-title').textContent = failure.title;
      try { $('#error-host').textContent = new URL(active.url).hostname; }
      catch { $('#error-host').textContent = ''; }
      $('#reason').textContent = failure.advice;
      $('#error-code').textContent = failure.code;
      drawFailureTips(failure);
      btn('leave-error').textContent = active.back ? 'Go back' : 'New tab';
    }
    $('#security').replaceChildren(icon(active.url.startsWith('https:') && !active.loading && !active.error ? 'lock' : 'search'));
    btn('add-listing').hidden = !state.listing;
    btn('add-listing').textContent = state.listing?.installed ? 'Manage extension' : 'Add to Nyx';
    btn('add-listing').disabled = !!state.extensions?.busy;
    drawZoom();
    btn('extensions').hidden = state.private;
    const hasUpdate = state.updates?.status === 'available' || state.updates?.status === 'ready';
    btn('menu').classList.toggle('has-update', hasUpdate);
    btn('menu').title = hasUpdate ? 'Menu · Update available' : 'Menu';
    $('#private').hidden = !state.private;
    document.body.classList.toggle('bookmarks-bar', state.bookmarksBarVisible);
    $('#bookmarks-bar').hidden = !state.bookmarksBarVisible;
    const bookmarksKey = JSON.stringify(state.bookmarksBarVisible ? state.bookmarks : []);
    if (lastBookmarks !== bookmarksKey) {
      lastBookmarks = bookmarksKey;
      $('#bookmarks-bar').replaceChildren(...(state.bookmarksBarVisible ? [...state.bookmarks].reverse().map(bookmarkChip) : []));
    }
    btn('downloads').hidden = !state.downloadCount;
    btn('downloads').classList.toggle('active-download', state.downloading > 0);
    btn('downloads').title = state.downloading
      ? 'Downloads · ' + state.downloading + ' in progress (Ctrl+J)' : 'Downloads (Ctrl+J)';
    btn('back').disabled = !active.back;
    btn('forward').disabled = !active.forward;
    btn('reload').replaceChildren(icon(active.loading ? 'close' : 'reload'));
    btn('reload').title = active.loading ? 'Stop' : 'Reload';
    document.body.classList.toggle('loading', active.loading && !active.error);
    btn('passwords').classList.toggle('available', state.autofill && state.accounts.length > 0);
    btn('bookmark').classList.toggle('selected', state.bookmarks.some(e => e.url === active.url));
    $('#count').textContent = active.blocked ? String(active.blocked) : '';
    for (const panel of panels) btn(panel).classList.toggle('selected', panel === state.panel);
    $('#player').hidden = !state.player;
    if (state.player) {
      const player = state.player;
      const owner = state.tabs.find(t => t.id === player.id);
      $('#jump strong').textContent = player.title || owner?.title || 'Audio';
      $('#jump small').textContent = player.artist;
      btn('toggle').replaceChildren(icon(player.playing ? 'pause' : 'play'));
      btn('mute').replaceChildren(icon(owner?.muted ? 'muted' : 'sound'));
    }
    $('#finder').hidden = !state.find;
    $('#matches').textContent = state.matches;
    if (finding) { query.value = ''; query.focus(); }
    const panelKey = JSON.stringify([state.panel, state.panel === 'menu' ? [state.bookmarksBar, state.zoom]
      : state.panel === 'bookmarks' ? [state.bookmarks, active.url] : state.panel === 'passwords'
      ? [state.loginSite, state.accounts, state.vault, state.autofill]
      : state.panel === 'settings' || state.panel === 'shields'
      ? [state.widevine, state.version, active.url, state.mode, state.restoreSession, state.confirmClose, state.bookmarksBar, state.keepAlive, state.tray, state.memorySaver, state.engine, state.suggestions, state.rememberHistory, state.autofill]
      : state.panel === 'extensions' ? [state.extensions, state.listing] : state.panel && state[state.panel]]);
    const panelChanged = panelKey !== lastPanel;
    if (panelChanged) {
      lastPanel = panelKey;
      drawPanel();
    }
    if ((state.panel === 'shields' || state.panel === 'settings') && /^https?:/.test(active.url))
      $('.metric').textContent = active.blocked + ' blocked in this tab';
    if (panelChanged || sleepChanged) updateMemory();
    if (!toolbarReady && url.getBoundingClientRect().width > 0 &&
        $('.tab.active').getBoundingClientRect().height > 0 && btn('menu').getBoundingClientRect().width > 0) {
      toolbarReady = true;
      send('toolbarReady');
    }
  });
  send('ready');
})();

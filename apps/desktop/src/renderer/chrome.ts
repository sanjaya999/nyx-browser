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

  function drawPanel() {
    const panel = state.panel;
    $('aside').hidden = !panel;
    if (!panel) return;
    $('h2').textContent = panel === 'shields' ? 'Shields & memory' : panel[0].toUpperCase() + panel.slice(1);
    const items = $('#items');
    items.replaceChildren();
    filter.hidden = !['bookmarks', 'downloads', 'history'].includes(panel);
    if (panel === 'menu') {
      $('h2').textContent = 'Nyx';
      const open = (name: Panel) => () => send('panel', name);
      const run = (action: 'new' | 'private' | 'reopen') => () => { send('panel', null); send(action); };
      const entry = (label: string, click: () => void, keys = '') => {
        const b = button(label, click);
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
      items.append(meta,
        entry('New tab', run('new'), 'Ctrl+T'), entry('New window', () => { send('panel', null); send('newWindow'); }, 'Ctrl+N'),
        entry('New private window', run('private'), 'Ctrl+Shift+N'),
        entry('Reopen closed tab', run('reopen'), 'Ctrl+Shift+T'), node('hr'),
        entry('Bookmarks', open('bookmarks'), 'Ctrl+Shift+O'),
        entry(state.bookmarksBar ? 'Hide bookmarks bar' : 'Show bookmarks bar', () => send('bookmarksBar', !state.bookmarksBar), 'Ctrl+Shift+B'),
        entry('History', open('history'), 'Ctrl+H'), entry('Downloads', open('downloads'), 'Ctrl+J'),
        entry('Passwords & autofill', open('passwords')), entry('Extensions', open('extensions')), node('hr'),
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
      if (!manager.entries.length) items.append(node('p', 'No extensions installed.'));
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
      $('h2').textContent = 'Passwords & autofill';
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
        row.append(node('span', name || 'No username', 'item'), fill,
          button('Delete', () => { if (confirm('Delete this saved login?')) send('forget', site, name); }));
        items.append(row);
      }
      return;
    }
    if (panel === 'shields' || panel === 'settings') {
      if (panel === 'settings') {
        items.append(button('Updates', () => send('panel', 'updates')), button('Extensions', () => send('panel', 'extensions')), node('h3', 'Security'),
          node('p', 'Nyx requires sandboxed renderers, isolates site processes and blocks insecure connections outside loopback. These protections stay on when Shields is off.'));
      }
      if (panel === 'settings' && !state.private) {
        items.append(node('h3', 'Widevine protected media'), node('p', state.widevine));
        if (mediaStatus) items.append(node('p', mediaStatus));
        items.append(node('h3', 'On startup and exit'),
          checkbox('Continue where you left off', state.restoreSession, v => send('restoreSession', v)),
          checkbox('Ask before closing a window with tabs', state.confirmClose, v => send('confirmClose', v)),
          checkbox('Show bookmarks bar', state.bookmarksBar, v => send('bookmarksBar', v)),
          node('h3', 'Privacy'),
          checkbox('Save history', state.rememberHistory, v => send('rememberHistory', v)),
          checkbox('Suggest history and bookmarks', state.suggestions, v => send('suggestions', v)),
          checkbox('Save and fill passwords', state.autofill, v => send('autofill', v)));
      }
      const card = node('div', '', 'memory-card');
      const row = node('div', '', 'memory-row');
      const total = node('strong');
      total.id = 'nyx-ram';
      total.title = 'Total working set across all Nyx processes and windows';
      row.append(node('span', 'Nyx RAM'), total, node('span', '', 'pressure'));
      const actions = node('div', '', 'memory-row');
      const sleeping = node('small');
      sleeping.id = 'sleep-count';
      const purge = button('Turbo RAM Purge', () => send('sleepIdle'));
      purge.className = 'action-btn';
      purge.title = 'Put eligible background tabs to sleep and clear the code cache';
      const result = node('div', purgeResult);
      result.id = 'purge-result';
      result.setAttribute('role', 'status');
      actions.append(sleeping, purge);
      card.append(row, checkbox('Memory Saver', state.memorySaver, v => send('memorySaver', v)),
        actions, result);
      items.append(card);
      if (/^https?:/.test(active.url)) {
        items.append(node('h3', new URL(active.url).hostname), node('div', '', 'metric'));
        const group = node('div', '', 'segments');
        for (const mode of ['strict','standard','off'] as const) {
          const b = button(mode[0].toUpperCase() + mode.slice(1), () => send('mode', mode));
          b.classList.toggle('selected', state.mode === mode);
          group.append(b);
        }
        items.append(group, node('p', 'Strict adds CNAME checks and YouTube ad filtering.'),
          checkbox('Allowlist this site', state.mode === 'off', checked => send('mode', checked ? 'off' : 'strict')));
      } else items.append(node('p', 'Open a website to change its Shields settings.'));
      items.append(checkbox('Keep background audio alive', state.keepAlive, v => send('keepAlive', v)),
        checkbox('Close to tray while playing', state.tray, v => send('tray', v)));
      const engines = node('select');
      for (const engine of ['DuckDuckGo','Google']) engines.append(new Option(engine, engine));
      engines.value = state.engine;
      engines.onchange = () => send('engine', engines.value as Engine);
      const label = node('label', 'Search engine');
      label.append(engines);
      items.append(label);
      return;
    }
    const includes = (text: string) => text.toLowerCase().includes(filter.value.toLowerCase());
    if (panel === 'downloads') {
      for (const d of state.downloads.filter(d => includes(d.name))) {
        const row = node('div', '', 'row');
        const name = node('div', d.name, 'item');
        const size = (v: number) => (v / 1048576).toFixed(1) + ' MB';
        name.append(node('small', d.status + ' · ' + size(d.received) + (d.total > 0 ? ' / ' + size(d.total) : '')));
        row.append(name);
        if (d.status === 'completed') row.append(button('Show', () => send('reveal', d.id)));
        if (d.status === 'progressing') row.append(button('Cancel', () => send('cancel', d.id)));
        items.append(row);
      }
    } else {
      if (panel === 'history' && state.history.length) items.append(button('Clear history', () => send('clear')));
      for (const entry of state[panel].filter(e => includes(e.title + ' ' + e.url))) {
        const row = node('div', '', 'row');
        const open = button(entry.title, () => send('navigate', entry.url));
        open.className = 'item';
        open.append(node('small', entry.url));
        row.append(open);
        if (panel === 'bookmarks') row.append(button('Remove', () => send('remove', entry.url), 'close'));
        items.append(row);
      }
    }
    if (!items.querySelector('.row')) items.append(node('p', filter.value ? 'No results' : 'No ' + panel + ' yet'));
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
      btn('leave-error').textContent = active.back ? 'Go back' : 'New tab';
    }
    $('#security').replaceChildren(icon(active.url.startsWith('https:') && !active.loading && !active.error ? 'lock' : 'search'));
    btn('add-listing').hidden = !state.listing;
    btn('add-listing').textContent = state.listing?.installed ? 'Manage extension' : 'Add to Nyx';
    btn('add-listing').disabled = !!state.extensions?.busy;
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
    const panelKey = JSON.stringify([state.panel, state.panel === 'menu' ? state.bookmarksBar : state.panel === 'passwords'
      ? [state.loginSite, state.accounts, state.vault, state.autofill]
      : state.panel === 'settings' || state.panel === 'shields'
      ? [state.widevine, active.url, state.mode, state.restoreSession, state.confirmClose, state.bookmarksBar, state.keepAlive, state.tray, state.memorySaver, state.engine, state.suggestions, state.rememberHistory, state.autofill]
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

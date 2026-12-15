/*!
 * Nyx Browser — nyx-cosmetic-android.js
 * Applies cosmetic (element hiding) rules from ruleset.v1.json on Android.
 *
 * Usage from the WebView shell (document-start, main world, every frame):
 *   evaluateJavascript("window.__nyxCosmeticPayload = " + json + ";" + thisScript)
 * or, after injection:  window.__nyxApplyCosmetics({ hide: [...], unhide: [...] })
 * or with ready-made CSS: window.__nyxApplyCosmeticCss(css)
 *
 * Payload: { hide: string[], unhide?: string[] } (already resolved for the
 * page host: global + host-specific minus unhide) or a raw CSS string.
 *
 * Raw CSS usually joins thousands of selectors into a few rules, and a single
 * selector this engine cannot parse (e.g. :has() before Chromium 105) makes it
 * drop the whole rule. When the parsed sheet has fewer rules than the CSS, the
 * rules are rebuilt from the selectors that parse, so a bad selector only costs
 * itself.
 *
 * Uses a constructable CSSStyleSheet + document.adoptedStyleSheets, with a
 * <style> fallback (textContent only). Re-applying identical CSS is a no-op; a
 * hash of the applied CSS is kept, not the CSS itself.
 * No dynamic code evaluation or HTML-string sinks: Trusted-Types safe.
 * Plain ES2020 IIFE, idempotent.
 */
(function nyxCosmeticAndroid() {
  'use strict';
  var GUARD = '__nyxCosmeticAndroid';
  if (window[GUARD]) {
    // Re-injection: just apply a newly provided payload.
    try {
      if (window.__nyxCosmeticPayload && typeof window.__nyxApplyCosmetics === 'function') {
        window.__nyxApplyCosmetics(window.__nyxCosmeticPayload);
        window.__nyxCosmeticPayload = undefined;
      }
    } catch (_e) {
      /* ignore */
    }
    return;
  }
  try {
    Object.defineProperty(window, GUARD, { value: true, configurable: false, enumerable: false, writable: false });
  } catch (_e) {
    return;
  }

  var DECLARATION = '{display:none!important}';
  var CHUNK = 64;
  var SHELL_STYLE_ID = 'nyx-cosmetic-style'; // <style> the Android shell inserts while this helper is missing
  var sheet = null; // constructable sheet
  var styleEl = null; // fallback <style>
  var styleNeedsCheck = false; // raw CSS in styleEl not yet checked for dropped rules
  var appliedKey = fingerprint('');
  var adoptedSupport = null;
  var probe = null; // reusable validation sheet (false: unavailable)
  var probeFragment = null;

  /** Length + FNV-1a hash: identifies the applied CSS without keeping a copy of it alive. */
  function fingerprint(css) {
    var h = 0x811c9dc5;
    for (var i = 0; i < css.length; i++) {
      h ^= css.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return css.length + ':' + (h >>> 0);
  }

  function supportsAdopted() {
    if (adoptedSupport === null) {
      try {
        adoptedSupport = 'adoptedStyleSheets' in Document.prototype && typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype;
      } catch (_e) {
        adoptedSupport = false;
      }
    }
    return adoptedSupport;
  }

  function valid(sel) {
    if (probe === null) {
      try {
        probe = new CSSStyleSheet();
      } catch (_e) {
        probe = false;
      }
    }
    if (!probe) {
      try {
        if (!probeFragment) probeFragment = document.createDocumentFragment();
        probeFragment.querySelector(sel);
        return true;
      } catch (_e) {
        return false;
      }
    }
    try {
      probe.insertRule(sel + DECLARATION, 0);
      probe.deleteRule(0);
      return true;
    } catch (_e) {
      return false;
    }
  }

  /** Validate selectors with insertRule; invalid ones are dropped instead of killing a whole rule. */
  function buildRules(selectors, block) {
    var rules = [];
    for (var i = 0; i < selectors.length; i += CHUNK) {
      var chunk = selectors.slice(i, i + CHUNK);
      var joined = chunk.join(',\n');
      if (valid(joined)) {
        rules.push(joined + block);
      } else {
        for (var j = 0; j < chunk.length; j++) if (valid(chunk[j])) rules.push(chunk[j] + block);
      }
    }
    return rules.join('\n');
  }

  function cleanSelectors(list) {
    var out = [];
    var seen = Object.create(null);
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (typeof s !== 'string') continue;
      s = s.trim();
      // A selector must never be able to close the rule and inject declarations.
      if (!s || s.indexOf('{') !== -1 || s.indexOf('}') !== -1 || s.indexOf('</') !== -1) continue;
      if (seen[s]) continue;
      seen[s] = true;
      out.push(s);
    }
    return out;
  }

  /** CSS for a { hide, unhide } payload (object or JSON text). */
  function toCss(payload) {
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (_e) {
        return '';
      }
    }
    if (!payload || typeof payload !== 'object') return '';
    var hide = cleanSelectors(payload.hide);
    var unhide = cleanSelectors(payload.unhide);
    if (unhide.length) {
      var drop = Object.create(null);
      for (var i = 0; i < unhide.length; i++) drop[unhide[i]] = true;
      hide = hide.filter(function (s) {
        return !drop[s];
      });
    }
    return hide.length ? buildRules(hide, DECLARATION) : '';
  }

  // ---- dropped-rule repair (raw CSS only) ------------------------------------

  /** Upper bound on the number of rules in css: each one ends with '}'. */
  function closingBraces(css) {
    var n = 0;
    for (var i = css.indexOf('}'); i !== -1; i = css.indexOf('}', i + 1)) n++;
    return n;
  }

  /**
   * Top-level blocks of css as { prelude, body }, skipping comments and
   * respecting strings and escapes; null when the braces do not balance.
   */
  function splitBlocks(css) {
    var blocks = [];
    var depth = 0;
    var quote = 0;
    var start = 0;
    var open = 0;
    for (var i = 0; i < css.length; i++) {
      var c = css.charCodeAt(i);
      if (c === 0x5c) {
        i++;
      } else if (quote) {
        if (c === quote) quote = 0;
      } else if (c === 0x22 || c === 0x27) {
        quote = c;
      } else if (c === 0x2f && css.charCodeAt(i + 1) === 0x2a) {
        var end = css.indexOf('*/', i + 2);
        if (end === -1) break; // an unclosed comment runs to the end
        i = end + 1;
      } else if (c === 0x7b) {
        if (depth++ === 0) open = i;
      } else if (c === 0x7d) {
        if (!depth) return null;
        if (--depth === 0) {
          blocks.push({ prelude: css.slice(start, open).trim(), body: css.slice(open + 1, i) });
          start = i + 1;
        }
      }
    }
    return depth || quote ? null : blocks;
  }

  /** Split a selector list at top-level commas (not inside strings, (…) or […]). */
  function splitSelectors(list) {
    var out = [];
    var depth = 0;
    var quote = 0;
    var start = 0;
    for (var i = 0; i < list.length; i++) {
      var c = list.charCodeAt(i);
      if (c === 0x5c) {
        i++;
      } else if (quote) {
        if (c === quote) quote = 0;
      } else if (c === 0x22 || c === 0x27) {
        quote = c;
      } else if (c === 0x28 || c === 0x5b) {
        depth++;
      } else if (c === 0x29 || c === 0x5d) {
        if (depth) depth--;
      } else if (c === 0x2c && !depth) {
        pushSelector(out, list.slice(start, i));
        start = i + 1;
      }
    }
    pushSelector(out, list.slice(start));
    return out;
  }

  function pushSelector(out, sel) {
    sel = sel.trim();
    if (sel) out.push(sel);
  }

  function ruleCount(styleSheet) {
    try {
      return styleSheet.cssRules.length;
    } catch (_e) {
      return -1;
    }
  }

  /**
   * When parsing css into styleSheet dropped rules, the CSS rebuilt from the
   * selectors that do parse (each rule keeps its own declarations); else null.
   */
  function repairedCss(css, styleSheet) {
    var parsed = ruleCount(styleSheet);
    if (parsed < 0 || parsed >= closingBraces(css)) return null; // fast path: nothing dropped
    var blocks = splitBlocks(css);
    if (!blocks || blocks.length <= parsed) return null;
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (!b.prelude) continue;
      var block = '{' + b.body + '}';
      if (b.prelude.charAt(0) === '@') {
        out.push(b.prelude + block);
        continue;
      }
      var rules = buildRules(splitSelectors(b.prelude), block);
      if (rules) out.push(rules);
    }
    return out.join('\n');
  }

  // ---- applying ---------------------------------------------------------------

  function ensureStyleAttached() {
    if (!styleEl) return;
    var parent = document.head || document.documentElement;
    if (parent && styleEl.parentNode !== parent) parent.appendChild(styleEl);
    if (styleNeedsCheck && styleEl.sheet) {
      // styleEl.sheet exists only once the element is connected.
      styleNeedsCheck = false;
      var fixed = repairedCss(styleEl.textContent || '', styleEl.sheet);
      if (fixed !== null) styleEl.textContent = fixed;
    }
  }

  function applyCss(css, raw) {
    var key = fingerprint(css);
    if (key === appliedKey) {
      reassert(); // the page may have dropped the sheet / <style> since
      return true;
    }
    if (supportsAdopted()) {
      try {
        if (!sheet) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          if (raw) repairSheet(css);
          document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
        } else {
          sheet.replaceSync(css);
          if (raw) repairSheet(css);
          if (document.adoptedStyleSheets.indexOf(sheet) === -1) document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
        }
        appliedKey = key;
        return true;
      } catch (_e) {
        sheet = null;
      }
    }
    try {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.setAttribute('data-nyx', 'cosmetic');
      }
      styleEl.textContent = css; // text node, not an HTML sink
      styleNeedsCheck = raw;
      if (document.head || document.documentElement) ensureStyleAttached();
      else document.addEventListener('DOMContentLoaded', ensureStyleAttached, { once: true });
      appliedKey = key;
      return true;
    } catch (_e) {
      appliedKey = ''; // unknown state: let the next call retry
      return false;
    }
  }

  function repairSheet(css) {
    var fixed = repairedCss(css, sheet);
    if (fixed !== null) sheet.replaceSync(fixed);
  }

  function apply(payload) {
    try {
      if (typeof payload === 'string' && payload.charAt(0) !== '{') return applyCss(payload, true);
      return applyCss(toCss(payload), false);
    } catch (_e) {
      return false;
    }
  }

  /** The shell's raw-CSS entry point: replaces the <style> it would otherwise insert itself. */
  function applyShellCss(css) {
    if (typeof css !== 'string') return false;
    try {
      if (!applyCss(css, true)) return false;
      // An earlier call may have run before this helper existed and inserted the same CSS as a <style>:
      // drop it so the page does not hold and match two copies.
      var stale = document.getElementById(SHELL_STYLE_ID);
      if (stale && stale !== styleEl && stale.tagName === 'STYLE') stale.remove();
      return true;
    } catch (_e) {
      return false;
    }
  }

  // Pages occasionally reset adoptedStyleSheets / strip <style> tags: re-assert once the DOM is ready.
  function reassert() {
    try {
      if (sheet && document.adoptedStyleSheets.indexOf(sheet) === -1) document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
      ensureStyleAttached();
    } catch (_e) {
      /* ignore */
    }
  }
  document.addEventListener('DOMContentLoaded', reassert, { once: true });
  window.addEventListener('load', reassert, { once: true });

  try {
    Object.defineProperty(window, '__nyxApplyCosmetics', { value: apply, configurable: false, enumerable: false, writable: false });
  } catch (_e) {
    /* ignore */
  }
  try {
    Object.defineProperty(window, '__nyxApplyCosmeticCss', { value: applyShellCss, configurable: false, enumerable: false, writable: false });
  } catch (_e) {
    /* ignore */
  }

  try {
    if (window.__nyxCosmeticPayload) {
      apply(window.__nyxCosmeticPayload);
      window.__nyxCosmeticPayload = undefined;
    }
  } catch (_e) {
    /* ignore */
  }
})();

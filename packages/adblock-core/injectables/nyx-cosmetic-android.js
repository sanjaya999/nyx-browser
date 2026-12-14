/*!
 * Nyx Browser — nyx-cosmetic-android.js
 * Applies cosmetic (element hiding) rules from ruleset.v1.json on Android.
 *
 * Usage from the WebView shell (document-start, main world, every frame):
 *   evaluateJavascript("window.__nyxCosmeticPayload = " + json + ";" + thisScript)
 * or, after injection:  window.__nyxApplyCosmetics({ hide: [...], unhide: [...] })
 *
 * Payload: { hide: string[], unhide?: string[] } (already resolved for the
 * page host: global + host-specific minus unhide) or a raw CSS string.
 *
 * Uses a constructable CSSStyleSheet + document.adoptedStyleSheets, with a
 * <style> fallback (textContent only). No dynamic code evaluation or HTML-string sinks: Trusted-Types safe.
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
  var sheet = null; // constructable sheet
  var styleEl = null; // fallback <style>
  var appliedCss = '';

  function supportsAdopted() {
    try {
      return 'adoptedStyleSheets' in Document.prototype && typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype;
    } catch (_e) {
      return false;
    }
  }

  /** Validate selectors with insertRule; invalid ones are dropped instead of killing a whole rule. */
  function buildRules(selectors) {
    var rules = [];
    var probe = null;
    try {
      probe = new CSSStyleSheet();
    } catch (_e) {
      probe = null;
    }
    function valid(sel) {
      if (!probe) {
        try {
          document.createDocumentFragment().querySelector(sel);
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
    for (var i = 0; i < selectors.length; i += CHUNK) {
      var chunk = selectors.slice(i, i + CHUNK);
      var joined = chunk.join(',\n');
      if (valid(joined)) {
        rules.push(joined + DECLARATION);
      } else {
        for (var j = 0; j < chunk.length; j++) if (valid(chunk[j])) rules.push(chunk[j] + DECLARATION);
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

  function toCss(payload) {
    if (typeof payload === 'string') {
      try {
        if (payload.charAt(0) === '{') payload = JSON.parse(payload);
        else return payload;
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
    return hide.length ? buildRules(hide) : '';
  }

  function ensureStyleAttached() {
    if (!styleEl) return;
    var parent = document.head || document.documentElement;
    if (parent && styleEl.parentNode !== parent) parent.appendChild(styleEl);
  }

  function applyCss(css) {
    if (css === appliedCss) return true;
    appliedCss = css;
    if (supportsAdopted()) {
      try {
        if (!sheet) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
        } else {
          sheet.replaceSync(css);
          if (document.adoptedStyleSheets.indexOf(sheet) === -1) document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
        }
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
      if (document.head || document.documentElement) ensureStyleAttached();
      else document.addEventListener('DOMContentLoaded', ensureStyleAttached, { once: true });
      return true;
    } catch (_e) {
      return false;
    }
  }

  function apply(payload) {
    try {
      return applyCss(toCss(payload));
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
    if (window.__nyxCosmeticPayload) {
      apply(window.__nyxCosmeticPayload);
      window.__nyxCosmeticPayload = undefined;
    }
  } catch (_e) {
    /* ignore */
  }
})();

/*!
 * Nyx Browser — nyx-visibility.js
 * Keeps pages "visible" and "focused" so background audio/video keeps playing.
 * Plain ES2020 IIFE, no imports, no dynamic code evaluation or HTML-string sinks (Trusted-Types safe), idempotent.
 * Inject at document-start in the MAIN world of every frame.
 * Optional config (set before injection): window.__nyxConfig = { visibilitySpoofExclude: [...] }
 */
(function nyxVisibility() {
  'use strict';
  var GUARD = '__nyxVisibility';
  try {
    if (window[GUARD]) return;
    Object.defineProperty(window, GUARD, { value: true, configurable: false, enumerable: false, writable: false });
  } catch (_e) {
    return;
  }

  var DEFAULT_EXCLUDE = [
    'meet.google.com',
    'zoom.us',
    'zoom.com',
    'zoomgov.com',
    'teams.microsoft.com',
    'teams.live.com',
    'teams.cloud.microsoft',
    'webex.com',
    'whereby.com',
    'meet.jit.si',
    'discord.com',
    'app.slack.com',
  ];

  var cfg = (typeof window.__nyxConfig === 'object' && window.__nyxConfig) || {};
  var exclude = Array.isArray(cfg.visibilitySpoofExclude) ? cfg.visibilitySpoofExclude : DEFAULT_EXCLUDE;

  function hostMatches(host, list) {
    for (var i = 0; i < list.length; i++) {
      var d = String(list[i]).toLowerCase();
      if (host === d || (host.length > d.length && host.slice(-(d.length + 1)) === '.' + d)) return true;
    }
    return false;
  }

  var host = '';
  try {
    host = String(location.hostname || '').toLowerCase();
  } catch (_e) {
    host = '';
  }
  // Also honour the top-level host for iframes (e.g. a Meet iframe inside another page).
  var topHost = host;
  try {
    if (window.top && window.top !== window) topHost = String(window.top.location.hostname || '').toLowerCase();
  } catch (_e) {
    topHost = host; // cross-origin top: only the frame's own host is known
  }
  if (hostMatches(host, exclude) || hostMatches(topHost, exclude)) return;

  var DocProto = window.Document && window.Document.prototype;
  if (!DocProto) return;

  function defineGetter(proto, prop, value) {
    try {
      var desc = Object.getOwnPropertyDescriptor(proto, prop);
      if (desc && desc.configurable === false) return;
      var getter = {
        get: function () {
          return value;
        },
      }.get;
      Object.defineProperty(proto, prop, {
        configurable: true,
        enumerable: desc ? desc.enumerable : true,
        get: getter,
      });
    } catch (_e) {
      /* ignore */
    }
  }

  defineGetter(DocProto, 'hidden', false);
  defineGetter(DocProto, 'webkitHidden', false);
  defineGetter(DocProto, 'visibilityState', 'visible');
  defineGetter(DocProto, 'webkitVisibilityState', 'visible');

  try {
    var hasFocus = {
      hasFocus: function hasFocus() {
        return true;
      },
    }.hasFocus;
    Object.defineProperty(DocProto, 'hasFocus', { configurable: true, enumerable: true, writable: true, value: hasFocus });
  } catch (_e) {
    /* ignore */
  }

  function swallow(e) {
    e.stopImmediatePropagation();
  }

  // Capture phase on window runs before any page listener on document/window.
  var opts = { capture: true };
  try {
    window.addEventListener('visibilitychange', swallow, opts);
    window.addEventListener('webkitvisibilitychange', swallow, opts);
    window.addEventListener('freeze', swallow, opts);
    document.addEventListener('visibilitychange', swallow, opts);
    document.addEventListener('webkitvisibilitychange', swallow, opts);
    document.addEventListener('freeze', swallow, opts);
    // Only the *window* losing focus is hidden from the page; element blur
    // events (form validation etc.) must keep working.
    window.addEventListener(
      'blur',
      function (e) {
        if (e.target === window) e.stopImmediatePropagation();
      },
      opts,
    );
  } catch (_e) {
    /* ignore */
  }
})();

/*!
 * Nyx Browser — nyx-yt-defuser.js
 * YouTube / YouTube Music ad defuser.
 *  1. Prunes ad payloads (adPlacements, adSlots, playerAds, adBreakHeartbeatParams,
 *     enforcementMessageViewModel) from JSON.parse, Response.json/text and XHR
 *     responses of /youtubei/ endpoints, and from ytInitialPlayerResponse /
 *     ytInitialData assignments.
 *  2. SSAI fallback: while #movie_player has `.ad-showing`, clicks "Skip" or
 *     mutes + plays at 16x + seeks to the end, restoring rate/mute afterwards.
 *  3. Removes the anti-adblock enforcement dialog and resumes playback.
 * Plain ES2020 IIFE, no imports, no dynamic code evaluation or HTML-string sinks (Trusted-Types safe), idempotent.
 * Inject at document-start in the MAIN world of every frame.
 */
(function nyxYtDefuser() {
  'use strict';
  var GUARD = '__nyxYtDefuser';
  try {
    if (window[GUARD]) return;
    Object.defineProperty(window, GUARD, { value: true, configurable: false, enumerable: false, writable: false });
  } catch (_e) {
    return;
  }

  var host = '';
  try {
    host = String(location.hostname || '').toLowerCase();
  } catch (_e) {
    return;
  }
  var YT_HOSTS = ['youtube.com', 'youtube-nocookie.com', 'youtubekids.com'];
  var onYouTube = false;
  for (var h = 0; h < YT_HOSTS.length; h++) {
    var d = YT_HOSTS[h];
    if (host === d || host.slice(-(d.length + 1)) === '.' + d) onYouTube = true;
  }
  if (!onYouTube) return;

  var AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams', 'enforcementMessageViewModel'];
  var MAX_DEPTH = 24;
  var MAX_NODES = 200000;

  function mayContainAds(text) {
    if (typeof text !== 'string' || text.length < 20) return false;
    for (var i = 0; i < AD_KEYS.length; i++) if (text.indexOf(AD_KEYS[i]) !== -1) return true;
    return false;
  }

  /** Remove AD_KEYS anywhere in the object graph (bounded). Returns true if something was removed. */
  function prune(root) {
    if (!root || typeof root !== 'object') return false;
    var removed = false;
    var stack = [root];
    var depths = [0];
    var seen = 0;
    while (stack.length) {
      var node = stack.pop();
      var depth = depths.pop();
      if (++seen > MAX_NODES) break;
      if (Array.isArray(node)) {
        if (depth >= MAX_DEPTH) continue;
        for (var i = 0; i < node.length; i++) {
          var v = node[i];
          if (v && typeof v === 'object') {
            stack.push(v);
            depths.push(depth + 1);
          }
        }
        continue;
      }
      for (var k = 0; k < AD_KEYS.length; k++) {
        var key = AD_KEYS[k];
        if (Object.prototype.hasOwnProperty.call(node, key)) {
          try {
            delete node[key];
            removed = true;
          } catch (_e) {
            /* frozen */
          }
        }
      }
      if (depth >= MAX_DEPTH) continue;
      for (var prop in node) {
        if (!Object.prototype.hasOwnProperty.call(node, prop)) continue;
        var child = node[prop];
        if (child && typeof child === 'object') {
          stack.push(child);
          depths.push(depth + 1);
        }
      }
    }
    return removed;
  }

  function isYoutubeiUrl(url) {
    try {
      return String(url).indexOf('/youtubei/') !== -1;
    } catch (_e) {
      return false;
    }
  }

  function pruneJsonText(text) {
    if (!mayContainAds(text)) return text;
    try {
      var obj = origParse(text);
      return prune(obj) ? JSON.stringify(obj) : text;
    } catch (_e) {
      return text;
    }
  }

  // ---- JSON.parse ------------------------------------------------------------
  var origParse = JSON.parse;
  try {
    var wrappedParse = {
      parse: function parse(text, reviver) {
        var out = origParse.apply(this, arguments);
        try {
          if (typeof text === 'string' && mayContainAds(text)) prune(out);
        } catch (_e) {
          /* ignore */
        }
        return out;
      },
    }.parse;
    Object.defineProperty(JSON, 'parse', { configurable: true, enumerable: false, writable: true, value: wrappedParse });
  } catch (_e) {
    /* ignore */
  }

  // ---- fetch Response.json / Response.text ---------------------------------
  try {
    var RespProto = window.Response && window.Response.prototype;
    if (RespProto) {
      var origJson = RespProto.json;
      var origText = RespProto.text;
      if (typeof origJson === 'function') {
        var wrappedJson = {
          json: function json() {
            var p = origJson.apply(this, arguments);
            if (!isYoutubeiUrl(this.url)) return p;
            return p.then(function (obj) {
              try {
                prune(obj);
              } catch (_e) {
                /* ignore */
              }
              return obj;
            });
          },
        }.json;
        Object.defineProperty(RespProto, 'json', { configurable: true, enumerable: true, writable: true, value: wrappedJson });
      }
      if (typeof origText === 'function') {
        var wrappedText = {
          text: function text() {
            var p = origText.apply(this, arguments);
            if (!isYoutubeiUrl(this.url)) return p;
            return p.then(pruneJsonText);
          },
        }.text;
        Object.defineProperty(RespProto, 'text', { configurable: true, enumerable: true, writable: true, value: wrappedText });
      }
    }
  } catch (_e) {
    /* ignore */
  }

  // ---- XMLHttpRequest ------------------------------------------------------
  try {
    var XHRProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (XHRProto) {
      var xhrUrls = new WeakMap();
      var xhrCache = new WeakMap();
      var origOpen = XHRProto.open;
      var wrappedOpen = {
        open: function open(method, url) {
          try {
            xhrUrls.set(this, String(url));
            xhrCache.delete(this);
          } catch (_e) {
            /* ignore */
          }
          return origOpen.apply(this, arguments);
        },
      }.open;
      Object.defineProperty(XHRProto, 'open', { configurable: true, enumerable: true, writable: true, value: wrappedOpen });

      var patchGetter = function (prop) {
        var desc = Object.getOwnPropertyDescriptor(XHRProto, prop);
        if (!desc || typeof desc.get !== 'function' || desc.configurable === false) return;
        var origGet = desc.get;
        Object.defineProperty(XHRProto, prop, {
          configurable: true,
          enumerable: desc.enumerable,
          get: function () {
            var value = origGet.call(this);
            try {
              if (this.readyState !== 4 || !isYoutubeiUrl(xhrUrls.get(this) || this.responseURL)) return value;
              var cached = xhrCache.get(this);
              if (cached && cached.prop === prop && cached.raw === value) return cached.value;
              var out = value;
              if (typeof value === 'string') out = pruneJsonText(value);
              else if (value && typeof value === 'object' && !(value instanceof ArrayBuffer) && !(window.Blob && value instanceof Blob)) prune(value);
              xhrCache.set(this, { prop: prop, raw: value, value: out });
              return out;
            } catch (_e) {
              return value;
            }
          },
        });
      };
      patchGetter('responseText');
      patchGetter('response');
    }
  } catch (_e) {
    /* ignore */
  }

  // ---- ytInitialPlayerResponse / ytInitialData / ytplayer.config ----------------
  function trapGlobal(name) {
    try {
      var existing = window[name];
      if (existing && typeof existing === 'object') prune(existing);
      var desc = Object.getOwnPropertyDescriptor(window, name);
      if (desc && desc.configurable === false) return;
      var current = existing;
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: function () {
          return current;
        },
        set: function (v) {
          try {
            if (v && typeof v === 'object') prune(v);
          } catch (_e) {
            /* ignore */
          }
          current = v;
        },
      });
    } catch (_e) {
      /* ignore */
    }
  }
  trapGlobal('ytInitialPlayerResponse');
  trapGlobal('ytInitialData');
  trapGlobal('playerResponse');

  // ---- SSAI fallback + enforcement dialog ----------------------------------------
  var SKIP_SELECTORS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-slot button',
    'button.ytp-ad-skip-button-container',
    '.ytm-skip-ad-button',
    'button[id^="skip-button"]',
  ];
  var saved = null; // { video, muted, rate }
  var adTimer = 0;
  var player = null;
  var playerObserver = null;

  function findPlayer() {
    return document.getElementById('movie_player') || document.querySelector('.html5-video-player');
  }

  function clickSkip(root) {
    for (var i = 0; i < SKIP_SELECTORS.length; i++) {
      var b = root.querySelector(SKIP_SELECTORS[i]);
      if (b && typeof b.click === 'function') {
        try {
          b.click();
          return true;
        } catch (_e) {
          /* ignore */
        }
      }
    }
    return false;
  }

  function handleAd() {
    if (!player || !player.classList.contains('ad-showing')) {
      endAd();
      return;
    }
    var video = player.querySelector('video');
    if (clickSkip(player)) return;
    if (!video) return;
    if (!saved || saved.video !== video) saved = { video: video, muted: video.muted, rate: video.playbackRate };
    try {
      video.muted = true;
      if (video.playbackRate !== 16) video.playbackRate = 16;
      if (isFinite(video.duration) && video.duration > 0.5 && video.currentTime < video.duration - 0.25) {
        video.currentTime = video.duration - 0.1;
      }
      if (video.paused) {
        var p = video.play();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (_e) {
      /* ignore */
    }
    if (!adTimer) {
      adTimer = setInterval(handleAd, 250);
    }
  }

  function endAd() {
    if (adTimer) {
      clearInterval(adTimer);
      adTimer = 0;
    }
    if (saved) {
      var s = saved;
      saved = null;
      try {
        s.video.playbackRate = s.rate || 1;
        s.video.muted = s.muted;
      } catch (_e) {
        /* ignore */
      }
    }
  }

  function removeEnforcement() {
    var removed = false;
    try {
      var models = document.querySelectorAll('ytd-enforcement-message-view-model');
      for (var i = 0; i < models.length; i++) {
        var dialog = models[i].closest('tp-yt-paper-dialog') || models[i];
        dialog.remove();
        removed = true;
      }
      if (removed) {
        var backdrops = document.querySelectorAll('tp-yt-iron-overlay-backdrop');
        for (var j = 0; j < backdrops.length; j++) backdrops[j].remove();
        var v = document.querySelector('#movie_player video, .html5-video-player video');
        if (v && v.paused) {
          var p = v.play();
          if (p && typeof p.catch === 'function') p.catch(function () {});
        }
      }
    } catch (_e) {
      /* ignore */
    }
  }

  function attachPlayer(p) {
    if (player === p) return;
    if (playerObserver) playerObserver.disconnect();
    player = p;
    playerObserver = new MutationObserver(handleAd);
    playerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
    handleAd();
  }

  var scheduled = false;
  function onDomMutation() {
    if (scheduled) return;
    scheduled = true;
    var run = function () {
      scheduled = false;
      var p = findPlayer();
      if (p) attachPlayer(p);
      else if (player && !player.isConnected) player = null;
      removeEnforcement();
    };
    // setTimeout (not rAF): rAF never fires for background tabs, timers still do.
    setTimeout(run, 50);
  }

  function startObserving() {
    try {
      var root = document.documentElement;
      if (!root) {
        setTimeout(startObserving, 10);
        return;
      }
      var mo = new MutationObserver(onDomMutation);
      mo.observe(root, { childList: true, subtree: true });
      onDomMutation();
    } catch (_e) {
      /* ignore */
    }
  }
  startObserving();
})();

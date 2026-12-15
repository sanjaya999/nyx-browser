/*!
 * Nyx Browser — nyx-media-bridge.js
 * Reports page media state (MediaState, see @nyx/adblock-core types) to the
 * browser shell and exposes window.__nyxMediaControl(cmd) for notification /
 * lock-screen / tray controls.
 *
 * Transport (first available wins, looked up at send time):
 *   1. window.__nyxMediaReporter(state)        — desktop preload (contextBridge), receives an object
 *   2. window.nyxMedia.postMessage(json)       — Android WebMessageListener / JS interface, receives a JSON string
 *
 * Memory: the active element is held strongly only while it is in the document,
 * playing, or paused from the shell's controls (so a detached `new Audio()` can
 * still be resumed from the notification). Once it is detached and idle it is
 * held through a WeakRef, so a page that drops it lets it (and its media
 * buffers) be garbage-collected.
 *
 * Plain ES2020 IIFE, no imports, no dynamic code evaluation or HTML-string sinks, idempotent. Inject at
 * document-start in the MAIN world of every frame.
 */
(function nyxMediaBridge() {
  'use strict';
  var GUARD = '__nyxMediaBridge';
  try {
    if (window[GUARD]) return;
    Object.defineProperty(window, GUARD, { value: true, configurable: false, enumerable: false, writable: false });
  } catch (_e) {
    return;
  }

  var ACTIONS = ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'];
  var handlers = Object.create(null); // action -> page handler
  var tracked = typeof WeakSet === 'function' ? new WeakSet() : null;
  var canWeakRef = typeof WeakRef === 'function';
  var activeEl = null; // strong: in the document, playing, or paused by control()
  var activeRef = null; // WeakRef to a detached, idle active element
  var holdActive = false; // control() paused the detached activeEl: keep it so it can be resumed
  var lastTimeupdate = 0;
  var lastSentKey = '';
  var isTop = false;
  try {
    isTop = window.top === window;
  } catch (_e) {
    isTop = false;
  }

  // Capture transports early so later page code cannot silently swap them.
  var initialReporter = typeof window.__nyxMediaReporter === 'function' ? window.__nyxMediaReporter : null;
  var initialChannel = window.nyxMedia && typeof window.nyxMedia.postMessage === 'function' ? window.nyxMedia : null;

  function send(state) {
    try {
      var reporter = initialReporter || (typeof window.__nyxMediaReporter === 'function' ? window.__nyxMediaReporter : null);
      if (reporter) {
        reporter(state);
        return;
      }
      var channel = initialChannel || (window.nyxMedia && typeof window.nyxMedia.postMessage === 'function' ? window.nyxMedia : null);
      if (channel) channel.postMessage(JSON.stringify(state));
    } catch (_e) {
      /* transport errors must never break the page */
    }
  }

  function finiteOrNull(n) {
    return typeof n === 'number' && isFinite(n) && n >= 0 ? n : null;
  }

  function isPlaying(el) {
    return !!el && !el.paused && !el.ended && el.readyState > 2;
  }

  function setActive(el) {
    activeEl = el;
    activeRef = null;
    holdActive = false;
  }

  /** The active element or null. A detached, idle one is demoted to a WeakRef so the page can drop it. */
  function getActive() {
    var el = activeEl;
    if (el) {
      if (canWeakRef && !holdActive && el.isConnected === false && el.paused) {
        activeEl = null;
        activeRef = new WeakRef(el);
      }
      return el;
    }
    if (!activeRef) return null;
    el = activeRef.deref();
    if (!el) activeRef = null;
    else if (el.isConnected || !el.paused) setActive(el); // back in the document or playing again
    return el || null;
  }

  function pickElement() {
    var active = getActive();
    if (active && (active.isConnected || !active.paused)) return active;
    try {
      var list = document.querySelectorAll('video, audio');
      var fallback = null;
      for (var i = 0; i < list.length; i++) {
        if (isPlaying(list[i])) return list[i];
        if (!fallback && list[i].currentSrc) fallback = list[i];
      }
      return fallback || active;
    } catch (_e) {
      return active;
    }
  }

  function readMetadata() {
    try {
      var ms = navigator.mediaSession;
      var md = ms && ms.metadata;
      if (!md) return null;
      var art = [];
      var srcArt = md.artwork || [];
      for (var i = 0; i < srcArt.length && i < 8; i++) {
        var a = srcArt[i];
        if (a && a.src) art.push({ src: String(a.src), sizes: a.sizes ? String(a.sizes) : undefined, type: a.type ? String(a.type) : undefined });
      }
      return { title: String(md.title || ''), artist: String(md.artist || ''), album: String(md.album || ''), artwork: art };
    } catch (_e) {
      return null;
    }
  }

  function registeredActions() {
    var out = [];
    for (var i = 0; i < ACTIONS.length; i++) if (typeof handlers[ACTIONS[i]] === 'function') out.push(ACTIONS[i]);
    return out;
  }

  function buildState(eventName) {
    var el = pickElement();
    var sessionMetadata = readMetadata();
    var metadata = sessionMetadata;
    var msState = '';
    try {
      msState = (navigator.mediaSession && navigator.mediaSession.playbackState) || '';
    } catch (_e) {
      msState = '';
    }
    var playbackState = 'none';
    if (el) playbackState = el.paused || el.ended ? 'paused' : 'playing';
    if (msState === 'playing' || msState === 'paused') playbackState = el && !el.paused ? 'playing' : msState;
    if (!metadata && el) {
      var title = '';
      try {
        title = String(document.title || '');
      } catch (_e) {
        title = '';
      }
      metadata = { title: title, artist: '', album: '', artwork: [] };
    }
    return {
      v: 1,
      type: 'nyx-media-state',
      event: eventName,
      playbackState: playbackState,
      source: sessionMetadata ? 'mediaSession' : el ? 'element' : 'none',
      metadata: metadata,
      duration: el ? finiteOrNull(el.duration) : null,
      position: el ? finiteOrNull(el.currentTime) : null,
      playbackRate: el && typeof el.playbackRate === 'number' ? el.playbackRate : 1,
      muted: !!(el && el.muted),
      volume: el && typeof el.volume === 'number' ? el.volume : 1,
      mediaKind: el ? (el.tagName === 'AUDIO' ? 'audio' : 'video') : null,
      actions: registeredActions(),
      pageUrl: String(location.href),
      host: String(location.hostname),
      isTopFrame: isTop,
      timestamp: Date.now(),
    };
  }

  function report(eventName) {
    var state = buildState(eventName);
    if (eventName === 'timeupdate') {
      // Skip identical periodic reports (paused element still firing).
      var key = state.playbackState + '|' + Math.floor(state.position || 0) + '|' + state.playbackRate;
      if (key === lastSentKey) return;
      lastSentKey = key;
    } else {
      lastSentKey = '';
    }
    send(state);
  }

  var MEDIA_EVENTS = ['play', 'playing', 'pause', 'ended', 'ratechange', 'durationchange', 'emptied', 'volumechange'];

  function onMediaEvent(e) {
    var type = e.type;
    // timeupdate fires ~4x per second per element: drop it before any other work while throttled.
    if (type === 'timeupdate' && Date.now() - lastTimeupdate < 1000) return;
    var el = e.target;
    if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO')) return;
    if (type === 'play' || type === 'playing') setActive(el);
    else {
      var active = getActive();
      if (el !== active && !isPlaying(el) && active) return; // ignore background elements once one is active
    }
    if (type === 'timeupdate') lastTimeupdate = Date.now();
    report(type);
  }

  // Document-level capture sees media events of attached elements (they do not bubble).
  for (var i = 0; i < MEDIA_EVENTS.length; i++) document.addEventListener(MEDIA_EVENTS[i], onMediaEvent, true);
  document.addEventListener('timeupdate', onMediaEvent, true);

  // Detached / shadow-DOM elements (new Audio(), web components) never reach
  // the document: attach directly when play() is called.
  function track(el) {
    if (!el || !tracked || tracked.has(el)) return;
    tracked.add(el);
    if (el.isConnected && el.getRootNode && el.getRootNode() === document) return; // document listeners cover it
    for (var j = 0; j < MEDIA_EVENTS.length; j++) el.addEventListener(MEDIA_EVENTS[j], onMediaEvent, true);
    el.addEventListener('timeupdate', onMediaEvent, true);
  }

  try {
    var MediaProto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
    if (MediaProto && typeof MediaProto.play === 'function') {
      var origPlay = MediaProto.play;
      var wrappedPlay = {
        play: function play() {
          try {
            setActive(this);
            track(this);
          } catch (_e) {
            /* ignore */
          }
          return origPlay.apply(this, arguments);
        },
      }.play;
      Object.defineProperty(MediaProto, 'play', { configurable: true, enumerable: true, writable: true, value: wrappedPlay });
    }
  } catch (_e) {
    /* ignore */
  }

  // ---- mediaSession wrapping ------------------------------------------------
  try {
    var ms = navigator.mediaSession;
    var MSProto = window.MediaSession && window.MediaSession.prototype;
    if (ms && MSProto) {
      var origSetAction = MSProto.setActionHandler;
      if (typeof origSetAction === 'function') {
        var wrappedSetAction = {
          setActionHandler: function setActionHandler(action, handler) {
            try {
              handlers[String(action)] = typeof handler === 'function' ? handler : null;
            } catch (_e) {
              /* ignore */
            }
            var r = origSetAction.apply(this, arguments);
            queueReport('actions');
            return r;
          },
        }.setActionHandler;
        Object.defineProperty(MSProto, 'setActionHandler', { configurable: true, enumerable: true, writable: true, value: wrappedSetAction });
      }

      var wrapAccessor = function (prop, eventName) {
        var desc = Object.getOwnPropertyDescriptor(MSProto, prop);
        if (!desc || !desc.set || !desc.get || desc.configurable === false) return;
        var origGet = desc.get;
        var origSet = desc.set;
        Object.defineProperty(MSProto, prop, {
          configurable: true,
          enumerable: desc.enumerable,
          get: function () {
            return origGet.call(this);
          },
          set: function (v) {
            origSet.call(this, v);
            queueReport(eventName);
          },
        });
      };
      wrapAccessor('metadata', 'metadata');
      wrapAccessor('playbackState', 'playbackstate');

      var origSetPos = MSProto.setPositionState;
      if (typeof origSetPos === 'function') {
        var wrappedSetPos = {
          setPositionState: function setPositionState() {
            var r = origSetPos.apply(this, arguments);
            queueReport('positionstate');
            return r;
          },
        }.setPositionState;
        Object.defineProperty(MSProto, 'setPositionState', { configurable: true, enumerable: true, writable: true, value: wrappedSetPos });
      }
    }
  } catch (_e) {
    /* ignore */
  }

  var pendingReport = null;
  var pendingTimer = 0;
  function queueReport(eventName) {
    pendingReport = eventName;
    if (pendingTimer) return;
    pendingTimer = setTimeout(function () {
      pendingTimer = 0;
      var ev = pendingReport;
      pendingReport = null;
      if (ev) report(ev);
    }, 50);
  }

  // ---- control -------------------------------------------------------------
  function normalizeCommand(cmd) {
    if (typeof cmd === 'string') {
      try {
        if (cmd.charAt(0) === '{') return JSON.parse(cmd);
      } catch (_e) {
        /* fall through */
      }
      return { action: cmd };
    }
    return cmd && typeof cmd === 'object' ? cmd : null;
  }

  function control(rawCmd) {
    var cmd = normalizeCommand(rawCmd);
    if (!cmd || typeof cmd.action !== 'string') return false;
    var action = cmd.action.toLowerCase();
    var el = pickElement();

    if (action === 'toggle') {
      var playing = el ? !el.paused : false;
      try {
        if (navigator.mediaSession && navigator.mediaSession.playbackState === 'playing') playing = true;
      } catch (_e) {
        /* ignore */
      }
      action = playing ? 'pause' : 'play';
    }

    var details = { action: action };
    if (typeof cmd.seekTime === 'number') details.seekTime = cmd.seekTime;
    if (typeof cmd.seekOffset === 'number') details.seekOffset = cmd.seekOffset;
    if (cmd.fastSeek === true) details.fastSeek = true;

    var h = handlers[action];
    if (typeof h === 'function') {
      try {
        h.call(navigator.mediaSession, details);
        return true;
      } catch (_e) {
        /* fall back to the element */
      }
    }

    if (!el) return false;
    try {
      switch (action) {
        case 'play': {
          var p = el.play();
          if (p && typeof p.catch === 'function') p.catch(function () {});
          return true;
        }
        case 'pause':
          el.pause();
          if (el === activeEl && el.isConnected === false) holdActive = true;
          return true;
        case 'stop':
          el.pause();
          if (el === activeEl && el.isConnected === false) holdActive = true;
          try {
            el.currentTime = 0;
          } catch (_e) {
            /* ignore */
          }
          return true;
        case 'seekto':
          if (typeof details.seekTime !== 'number') return false;
          if (details.fastSeek && typeof el.fastSeek === 'function') el.fastSeek(details.seekTime);
          else el.currentTime = details.seekTime;
          return true;
        case 'seekforward':
        case 'seekbackward': {
          var off = typeof details.seekOffset === 'number' ? details.seekOffset : 10;
          var t = el.currentTime + (action === 'seekforward' ? off : -off);
          if (isFinite(el.duration)) t = Math.min(t, el.duration);
          el.currentTime = Math.max(0, t);
          return true;
        }
        default:
          return false; // nexttrack / previoustrack need a page handler
      }
    } catch (_e) {
      return false;
    }
  }

  try {
    Object.defineProperty(window, '__nyxMediaControl', { value: control, configurable: false, enumerable: false, writable: false });
    Object.defineProperty(window, '__nyxMediaSnapshot', {
      value: function () {
        return buildState('snapshot');
      },
      configurable: false,
      enumerable: false,
      writable: false,
    });
  } catch (_e) {
    /* ignore */
  }

  // Final report when the page goes away so the shell can clear its notification.
  try {
    window.addEventListener(
      'pagehide',
      function () {
        var s = buildState('pagehide');
        s.playbackState = 'none';
        send(s);
      },
      true,
    );
  } catch (_e) {
    /* ignore */
  }
})();

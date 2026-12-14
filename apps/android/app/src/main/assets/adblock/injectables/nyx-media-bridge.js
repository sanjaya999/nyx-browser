(function () {
  'use strict';
  if (window.__nyxMediaBridgeInstalled) return;
  window.__nyxMediaBridgeInstalled = true;

  var lastPayload = '';
  var activeMedia = null;

  function findPrimaryMedia() {
    var els = Array.prototype.slice.call(document.querySelectorAll('video, audio'));
    if (els.length === 0) return null;
    for (var i = 0; i < els.length; i++) {
      if (!els[i].paused && !els[i].ended && els[i].readyState > 0) {
        return els[i];
      }
    }
    if (activeMedia && document.contains(activeMedia)) return activeMedia;
    for (var j = 0; j < els.length; j++) {
      if (els[j].readyState > 0 || els[j].src || els[j].currentSrc) {
        return els[j];
      }
    }
    return els[0];
  }

  function extractMetadata() {
    var ms = navigator.mediaSession && navigator.mediaSession.metadata;
    var title = (ms && ms.title) ? ms.title : (document.title || location.hostname || 'Playing media');
    var artist = (ms && ms.artist) ? ms.artist : (location.hostname || '');
    var album = (ms && ms.album) ? ms.album : '';
    var artworkUrl = '';
    if (ms && ms.artwork && ms.artwork.length > 0) {
      artworkUrl = ms.artwork[ms.artwork.length - 1].src || '';
    }
    return { title: title, artist: artist, album: album, artworkUrl: artworkUrl };
  }

  function postState(force) {
    var media = findPrimaryMedia();
    if (media) activeMedia = media;
    var meta = extractMetadata();
    var playing = !!(media && !media.paused && !media.ended);
    var hasMedia = !!media;
    var duration = (media && isFinite(media.duration) && media.duration > 0) ? Math.floor(media.duration * 1000) : 0;
    var position = (media && isFinite(media.currentTime) && media.currentTime >= 0) ? Math.floor(media.currentTime * 1000) : 0;

    var state = {
      playing: playing,
      paused: hasMedia && !playing,
      hasMedia: hasMedia,
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      artworkUrl: meta.artworkUrl,
      duration: duration,
      position: position,
      url: location.href
    };
    var json = JSON.stringify(state);
    if (!force && json === lastPayload) return;
    lastPayload = json;

    try {
      if (window.nyxMedia && typeof window.nyxMedia.postMessage === 'function') {
        window.nyxMedia.postMessage(json);
      } else if (window.__nyxMediaFallback && typeof window.__nyxMediaFallback.onMediaState === 'function') {
        window.__nyxMediaFallback.onMediaState(json);
      }
    } catch (_) {}
  }

  function bindMedia(el) {
    if (!el || el.__nyxBound) return;
    el.__nyxBound = true;
    ['play', 'playing', 'pause', 'ended', 'loadedmetadata', 'emptied'].forEach(function (ev) {
      el.addEventListener(ev, function () {
        activeMedia = el;
        postState(true);
      }, true);
    });
  }

  function scanMedia() {
    var els = document.querySelectorAll('video, audio');
    for (var i = 0; i < els.length; i++) {
      bindMedia(els[i]);
    }
  }

  window.__nyxMediaControl = function (action) {
    var media = findPrimaryMedia();
    if (action === 'play') {
      if (media) {
        var p = media.play();
        if (p && p.catch) p.catch(function () {});
      }
    } else if (action === 'pause') {
      if (media) media.pause();
    } else if (action === 'toggle') {
      if (media) {
        if (media.paused) {
          var p2 = media.play();
          if (p2 && p2.catch) p2.catch(function () {});
        } else {
          media.pause();
        }
      }
    } else if (action === 'stop') {
      if (media) {
        media.pause();
        try { media.currentTime = 0; } catch (_) {}
      }
    } else if (action === 'next') {
      var nextBtn = document.querySelector('.ytp-next-button, [aria-label*="Next" i], button[data-testid="control-button-skip-forward"]');
      if (nextBtn) nextBtn.click();
    } else if (action === 'previous') {
      var prevBtn = document.querySelector('.ytp-prev-button, [aria-label*="Previous" i], button[data-testid="control-button-skip-back"]');
      if (prevBtn) prevBtn.click();
      else if (media) {
        try { media.currentTime = 0; } catch (_) {}
      }
    }
    setTimeout(function () { postState(true); }, 150);
  };

  var observer = new MutationObserver(function () {
    scanMedia();
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      observer.observe(document.documentElement, { childList: true, subtree: true });
      scanMedia();
      postState(false);
    });
  }

  setInterval(function () {
    scanMedia();
    postState(false);
  }, 2000);
})();

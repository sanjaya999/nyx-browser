(function () {
  'use strict';
  var host = location.hostname || '';
  if (!/(^|\.)youtube\.com$/.test(host) && host !== 'youtu.be') return;
  if (window.__nyxYtDefuserInstalled) return;
  window.__nyxYtDefuserInstalled = true;

  function pruneAds(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    try {
      if (Array.isArray(obj.adPlacements)) obj.adPlacements = [];
      if (Array.isArray(obj.playerAds)) obj.playerAds = [];
      if (Array.isArray(obj.adSlots)) obj.adSlots = [];
      if (obj.adBreakHeartbeatParams) delete obj.adBreakHeartbeatParams;
    } catch (_) {}
    return obj;
  }

  var origParse = JSON.parse;
  JSON.parse = function () {
    var result = origParse.apply(this, arguments);
    if (result && typeof result === 'object') {
      pruneAds(result);
      if (result.playerResponse) pruneAds(result.playerResponse);
    }
    return result;
  };

  if (window.ytInitialPlayerResponse) {
    pruneAds(window.ytInitialPlayerResponse);
  }

  setInterval(function () {
    var skipBtn = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
    if (skipBtn) skipBtn.click();

    var adShowing = document.querySelector('.ad-showing');
    if (adShowing) {
      var video = document.querySelector('video');
      if (video && isFinite(video.duration) && video.duration > 0) {
        video.muted = true;
        video.currentTime = video.duration;
      }
    }
  }, 600);
})();

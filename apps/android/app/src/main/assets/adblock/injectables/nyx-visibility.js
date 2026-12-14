(function () {
  'use strict';
  if (window.__nyxVisibilityPatched) return;
  window.__nyxVisibilityPatched = true;

  try {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: function () { return false; }
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: function () { return 'visible'; }
    });
    Object.defineProperty(document, 'webkitHidden', {
      configurable: true,
      get: function () { return false; }
    });
    Object.defineProperty(document, 'webkitVisibilityState', {
      configurable: true,
      get: function () { return 'visible'; }
    });
  } catch (_) {}

  var blockVisibilityEvent = function (e) {
    if (e && (e.type === 'visibilitychange' || e.type === 'webkitvisibilitychange')) {
      e.stopImmediatePropagation();
    }
  };
  document.addEventListener('visibilitychange', blockVisibilityEvent, true);
  document.addEventListener('webkitvisibilitychange', blockVisibilityEvent, true);
  window.addEventListener('pagehide', function (e) {
    e.stopImmediatePropagation();
  }, true);
})();

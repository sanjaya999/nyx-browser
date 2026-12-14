(function () {
  'use strict';
  window.__nyxApplyCosmeticCss = function (cssText) {
    if (!cssText || typeof cssText !== 'string') return;
    var styleId = 'nyx-cosmetic-style';
    var style = document.getElementById(styleId);
    if (!style) {
      style = document.createElement('style');
      style.id = styleId;
      style.type = 'text/css';
      var parent = document.head || document.documentElement;
      if (parent) parent.appendChild(style);
    }
    if (style.textContent !== cssText) {
      style.textContent = cssText;
    }
  };
})();

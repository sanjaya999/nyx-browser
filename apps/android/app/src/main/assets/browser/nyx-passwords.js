/*!
 * Nyx Browser — nyx-passwords.js (Android built-in password manager, page side)
 * Runs at document-start in the top frame only. Talks to the app through the
 * `nyxPasswords` WebMessageListener object. The app verifies that every message
 * comes from the main frame of the tab's own https origin, and it only sends
 * credentials back after the user taps "Fill".
 * Plain ES2017, no eval, no HTML sinks (Trusted-Types safe), idempotent.
 */
(function nyxPasswords() {
  'use strict';
  if (location.protocol !== 'https:' || window.top !== window || window.__nyxPasswords) return;
  window.__nyxPasswords = true;
  var bridge = window.nyxPasswords;
  if (!bridge || typeof bridge.postMessage !== 'function') return;

  var USER_TYPES = ['text', 'email', 'tel', 'number', ''];
  var SUBMIT_TEXT = /(log|sign)\s*-?\s*(in|on)|continue|next|submit|enter|anmelden|connexion|entrar|iniciar|войти|登录|ログイン/i;

  function send(msg) {
    try { bridge.postMessage(JSON.stringify(msg)); } catch (e) { /* ignore */ }
  }
  function visible(el) {
    return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  }
  function inputs(root) {
    return Array.prototype.slice.call((root || document).querySelectorAll('input'));
  }
  function sameOriginForm(input) {
    try { return !input || !input.form || new URL(input.form.action || location.href, location.href).origin === location.origin; }
    catch (e) { return false; }
  }
  function passwordFields() {
    return inputs().filter(function (i) { return i.type === 'password' && visible(i) && !i.disabled; });
  }
  function isUserField(i) {
    var t = (i.getAttribute('type') || '').toLowerCase();
    if (USER_TYPES.indexOf(t) === -1 || !visible(i) || i.disabled) return false;
    var hint = ((i.autocomplete || '') + ' ' + (i.name || '') + ' ' + (i.id || '') + ' ' + (i.placeholder || '')).toLowerCase();
    if (/search|captcha|otp|code|query/.test(hint)) return false;
    return true;
  }
  function usernameFieldFor(pw) {
    var scope = (pw && pw.form) || document;
    var all = inputs(scope);
    var idx = pw ? all.indexOf(pw) : all.length;
    for (var i = idx - 1; i >= 0; i--) if (isUserField(all[i])) return all[i];
    var direct = scope.querySelector('input[autocomplete~="username"], input[autocomplete~="email"], input[type="email"]');
    return direct && visible(direct) ? direct : null;
  }
  // Preserve a two-step sign-in only in the native tab, never in site storage.
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (e.isTrusted && t && t.tagName === 'INPUT' && isUserField(t) && sameOriginForm(t) &&
        (t.autocomplete === 'username' || t.type === 'email' || /^(user(name)?|login|email)$/i.test(t.name))) {
      send({ type: 'login-user', username: t.value.trim().slice(0, 256) });
    }
  }, true);

  var lastSent = '';
  function report(form) {
    var pws = passwordFields().filter(function (p) { return p.value && p.form === form; });
    if (!pws.length) return;
    // Change-password forms (current / new / confirm): the last one is the new password.
    var pw = pws[pws.length - 1];
    if (!sameOriginForm(pw)) return;
    var userField = usernameFieldFor(pws[0]);
    var username = (userField && userField.value ? userField.value : '').trim();
    var key = username + '\u0000' + pw.value;
    if (key === lastSent) return;
    lastSent = key;
    send({ type: 'submit', username: username, password: pw.value });
  }

  document.addEventListener('submit', function (e) {
    if (e.isTrusted) report(e.target);
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.isTrusted && e.key === 'Enter' && e.target && e.target.type === 'password') report(e.target.form);
  }, true);
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('button, input[type="submit"], input[type="button"], [role="button"], a') : null;
    if (!e.isTrusted || !el) return;
    var label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
    if (el.type === 'submit' || SUBMIT_TEXT.test(label)) report(el.form || el.closest('form'));
  }, true);

  // Tell the app when a login form shows up so it can offer saved logins.
  var offered = false;
  var filling = false;
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (filling || !el || el.tagName !== 'INPUT') return;
    if (el.type === 'password' || el.autocomplete === 'username' || el.type === 'email') {
      offered = false;
      checkForm();
    }
  }, true);
  window.addEventListener('nyx-request-fill', function () {
    send({ type: 'login-form' });
  });
  function checkForm() {
    if (offered) return;
    var pw = passwordFields()[0];
    var user = pw ? usernameFieldFor(pw) : document.querySelector('input[autocomplete~="username"], input[type="email"]');
    if (pw || (user && visible(user))) {
      offered = true;
      send({ type: 'login-form', hasPassword: !!pw });
    }
  }
  var pending = 0;
  function scheduleCheck() {
    if (offered || pending) return;
    pending = setTimeout(function () { pending = 0; checkForm(); }, 400);
  }
  document.addEventListener('DOMContentLoaded', scheduleCheck);
  window.addEventListener('load', scheduleCheck);
  try {
    new MutationObserver(scheduleCheck).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) { /* ignore */ }
  // SPA route changes re-arm the offer.
  window.addEventListener('popstate', function () { offered = false; scheduleCheck(); });

  // Fill (only ever sent after the user taps "Fill" in the app).
  var valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  function setValue(el, v) {
    el.focus();
    valueSetter.call(el, v); // native setter so React/Vue controlled inputs notice
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  }
  bridge.onmessage = function (event) {
    var msg;
    try { msg = JSON.parse(event.data); } catch (e) { return; }
    if (!msg || msg.type !== 'fill') return;
    var pw = passwordFields()[0];
    var user = pw ? usernameFieldFor(pw) : document.querySelector('input[autocomplete~="username"], input[type="email"]');
    if (!sameOriginForm(pw) || !sameOriginForm(user)) return;
    filling = true;
    try {
      if (user && isUserField(user) && msg.username) setValue(user, msg.username);
      if (pw && pw.isConnected && pw.type === 'password' && visible(pw) && sameOriginForm(pw) && msg.password && pw.autocomplete !== 'new-password') setValue(pw, msg.password);
    } finally { filling = false; }
    lastSent = (msg.username || '') + '\u0000' + (msg.password || '');
  };
})();

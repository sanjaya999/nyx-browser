import { contextBridge, ipcRenderer, webFrame } from 'electron';

if (process.isMainFrame) ipcRenderer.send('nyx:renderer-security', process.sandboxed, process.contextIsolated);

function visibility() { void 'nyx-visibility'; }
function mediaBridge() { void 'nyx-media-bridge'; }
function defuser() { void 'nyx-yt-defuser'; }

function inject(func: () => void) {
  try {
    contextBridge.executeInMainWorld({ func });
  } catch {
    void webFrame.executeJavaScript('(' + func.toString() + ')()').catch(() => {});
  }
}

let loginEnabled = false;
if (/^https?:$/.test(location.protocol)) {
  const options = ipcRenderer.sendSync('nyx:page-options');
  loginEnabled = options.logins;
  let started = false;
  let last = '';
  function report(payload: unknown) {
    try {
      if (typeof payload === 'string' && payload.length > 65536) return;
      const value = typeof payload === 'string' ? JSON.parse(payload) : payload;
      if (value?.type !== 'nyx-media-state' || value.v !== 1) return;
      const playing = value.playbackState === 'playing';
      if (!started && !playing) return;
      started = true;
      const state = { playing, title: String(value.metadata?.title || document.title).slice(0, 256),
        artist: String(value.metadata?.artist || location.hostname).slice(0, 256) };
      const key = JSON.stringify(state);
      if (last === key) return;
      last = key;
      ipcRenderer.send('nyx:media-state', state);
    } catch { /* Ignore malformed page messages. */ }
  }
  try {
    contextBridge.exposeInMainWorld('__nyxMediaReporter', report);
  } catch { /* Ignore if already exposed. */ }
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.type !== 'nyx-media-state') return;
    report(event.data);
  });
  if (options.keepAlive) inject(visibility);
  if (options.strict) inject(defuser);
  inject(mediaBridge);
}

// Isolated preload. No password API is exposed to the page or its subframes.
if (loginEnabled && process.isMainFrame && location.protocol === 'https:') {
  const usable = (i: HTMLInputElement) => !i.disabled && !i.readOnly && i.getClientRects().length > 0;
  function fields(root: Document | HTMLFormElement) {
    const inputs = [...root.querySelectorAll('input')].filter(usable);
    const password = inputs.find(i => i.type === 'password' && i.autocomplete !== 'new-password');
    const username = inputs.find(i => i.autocomplete === 'username' || i.type === 'email') ??
      (password && inputs.slice(0, inputs.indexOf(password)).reverse().find(i => i.type === 'text'));
    return { username, password };
  }
  function sameOriginForm(form: HTMLFormElement) {
    try { return new URL(form.action || location.href, location.href).origin === location.origin; }
    catch { return false; }
  }
  document.addEventListener('submit', e => {
    if (!e.isTrusted || !(e.target instanceof HTMLFormElement) || !navigator.userActivation.hasBeenActive) return;
    if (!sameOriginForm(e.target)) return;
    const { username, password } = fields(e.target);
    if (password?.value) ipcRenderer.send('nyx:save-login', location.origin, username?.value || '', password.value);
  }, true);
  ipcRenderer.on('nyx:fill', (_, login) => {
    if (login.origin !== location.origin || document.visibilityState !== 'visible') return;
    const target = [...document.forms].find(form => fields(form).password);
    const { username, password } = fields(target || document);
    if ((password?.form && !sameOriginForm(password.form)) || (username?.form && !sameOriginForm(username.form))) return;
    function fill(input: HTMLInputElement, value: string) {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (username && login.username && /^(text|email|tel)$/.test(username.type)) fill(username, login.username);
    if (password && password.type === 'password' && password.isConnected && usable(password)) fill(password, login.password);
  });
}

import { contextBridge, ipcRenderer, webFrame } from 'electron';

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

if (/^https?:$/.test(location.protocol)) {
  const options = ipcRenderer.sendSync('nyx:page-options');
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

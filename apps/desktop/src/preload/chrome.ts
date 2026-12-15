import { contextBridge, ipcRenderer } from 'electron';

if (process.isMainFrame) ipcRenderer.send('nyx:renderer-security', process.sandboxed, process.contextIsolated);

const bridge: Window['nyxChrome'] = {
  send(action, ...args) {
    ipcRenderer.send('nyx:command', action, ...args);
  },
  onSuggestions(callback) {
    ipcRenderer.on('nyx:suggestions', (_, items, inline) => callback(items, typeof inline === 'string' ? inline : ''));
  },
  subscribe(callback) {
    ipcRenderer.on('nyx:state', (_, state) => callback(state));
  },
  onMemory(callback) {
    ipcRenderer.on('nyx:memory', (_, report) => callback(report));
  },
  onPurged(callback) {
    ipcRenderer.on('nyx:purged', (_, slept) => callback(slept));
  },
  focusAddress(callback) {
    ipcRenderer.on('nyx:focus', () => callback());
  },
};
contextBridge.exposeInMainWorld('nyxChrome', bridge);

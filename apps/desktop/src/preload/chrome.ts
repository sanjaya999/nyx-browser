import { contextBridge, ipcRenderer } from 'electron';

const bridge: Window['nyxChrome'] = {
  send(action, ...args) {
    ipcRenderer.send('nyx:command', action, ...args);
  },
  subscribe(callback) {
    ipcRenderer.on('nyx:state', (_, state) => callback(state));
  },
  focusAddress(callback) {
    ipcRenderer.on('nyx:focus', () => callback());
  },
};
contextBridge.exposeInMainWorld('nyxChrome', bridge);

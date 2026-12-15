import { contextBridge } from 'electron';

// Report Nyx's actual access policy to extension pages and MV3 workers.
// Do not expose Electron objects or a bridge into the browsing session.
if (process.type === 'service-worker' || location.protocol === 'chrome-extension:') {
  contextBridge.executeInMainWorld({ func: () => {
    const api = (globalThis as any).chrome;
    if (location.protocol !== 'chrome-extension:' || !api?.runtime?.id) return;
    const extension = api.extension ??= {};
    for (const method of ['isAllowedFileSchemeAccess', 'isAllowedIncognitoAccess']) {
      extension[method] ??= (callback?: (allowed: boolean) => void) =>
        callback ? queueMicrotask(() => callback(false)) : Promise.resolve(false);
    }
  } });
}

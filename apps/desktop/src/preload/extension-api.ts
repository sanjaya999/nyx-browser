import { contextBridge, ipcRenderer } from 'electron';

// Only extension documents and MV3 workers get this preload. The main process
// independently validates the sender frame/session and the extension manifest.
if (process.type === 'service-worker' || location.protocol === 'chrome-extension:') {
  const bridge = {
    invoke(method: string, args: unknown[]) {
      return ipcRenderer.invoke('nyx:extension-api', method, Array.isArray(args) ? args : []);
    },
    onEvent(callback: (payload: unknown) => void) {
      if (typeof callback !== 'function') return;
      ipcRenderer.on('nyx:extension-event', (_event, payload) => {
        try { callback(payload); } catch { /* Isolated worlds cannot dispatch directly. */ }
      });
    },
  };

  // Pass the narrow bridge as a proxied argument instead of exposing it on the
  // extension's global object. The main process independently validates the
  // sender frame/session and extension manifest on every call.
  contextBridge.executeInMainWorld({ func: (bridge: any) => {
    const api = (globalThis as any).chrome;
    if (location.protocol !== 'chrome-extension:' || !api?.runtime?.id) return;
    const extension = api.extension ??= {};
    for (const method of ['isAllowedFileSchemeAccess', 'isAllowedIncognitoAccess']) {
      extension[method] ??= (callback?: (allowed: boolean) => void) =>
        callback ? queueMicrotask(() => callback(false)) : Promise.resolve(false);
    }
    if (!bridge || typeof bridge.invoke !== 'function') return;

    const events = new Map<string, any>();
    const makeEvent = (name: string) => {
      const existing = events.get(name);
      if (existing) return existing;
      const listeners: Array<(...args: any[]) => void> = [];
      const event = {
        addListener(listener: (...args: any[]) => void) {
          if (typeof listener === 'function' && !listeners.includes(listener)) listeners.push(listener);
        },
        removeListener(listener: (...args: any[]) => void) {
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        },
        hasListener(listener: (...args: any[]) => void) {
          return listeners.includes(listener);
        },
        _dispatch(args: any[]) {
          for (const listener of [...listeners]) {
            try { listener(...args); } catch { /* A failing listener must not stop others. */ }
          }
        },
      };
      events.set(name, event);
      return event;
    };

    let subscribed = false;
    const subscribe = () => {
      if (subscribed) return;
      subscribed = true;
      if (typeof bridge.onEvent !== 'function') return;
      bridge.onEvent((payload: any) => {
        if (!payload || typeof payload.event !== 'string' || !Array.isArray(payload.args)) return;
        const event = events.get(payload.event);
        if (event) event._dispatch(payload.args);
      });
    };

    const invoke = (method: string) => (...args: any[]) => {
      let callback: ((result: any) => void) | undefined;
      if (typeof args[args.length - 1] === 'function') callback = args.pop();
      const promise = Promise.resolve().then(() => bridge.invoke(method, args));
      if (!callback) return promise;
      promise.then(result => {
        try { callback!(result); } catch { /* Chrome surfaces listener errors to the console. */ }
      }, error => {
        try { api.runtime.lastError = { message: error?.message || String(error) }; } catch { /* Ignore. */ }
        try { callback!(undefined); } catch { /* Chrome surfaces listener errors to the console. */ }
        finally { try { delete api.runtime.lastError; } catch { /* Ignore. */ } }
      });
      return undefined;
    };

    const tabs = api.tabs = api.tabs ?? {};
    Object.assign(tabs, {
      query: invoke('tabs.query'),
      get: invoke('tabs.get'),
      create: invoke('tabs.create'),
      update: invoke('tabs.update'),
      remove: invoke('tabs.remove'),
      reload: invoke('tabs.reload'),
      onActivated: makeEvent('tabs.onActivated'),
      onUpdated: makeEvent('tabs.onUpdated'),
      onRemoved: makeEvent('tabs.onRemoved'),
    });

    const windows = api.windows = api.windows ?? {};
    Object.assign(windows, {
      getCurrent: invoke('windows.getCurrent'),
      getAll: invoke('windows.getAll'),
      getLastFocused: invoke('windows.getLastFocused'),
    });

    const action = api.action = api.action ?? {};
    const onClicked = makeEvent('action.onClicked');
    Object.assign(action, {
      setBadgeText: invoke('action.setBadgeText'),
      setBadgeBackgroundColor: invoke('action.setBadgeBackgroundColor'),
      setTitle: invoke('action.setTitle'),
      setPopup: invoke('action.setPopup'),
      onClicked,
    });
    const browserAction = api.browserAction = api.browserAction ?? {};
    Object.assign(browserAction, {
      setBadgeText: action.setBadgeText,
      setBadgeBackgroundColor: action.setBadgeBackgroundColor,
      setTitle: action.setTitle,
      setPopup: action.setPopup,
      onClicked,
    });

    const cookies = api.cookies = api.cookies ?? {};
    Object.assign(cookies, {
      get: invoke('cookies.get'),
      getAll: invoke('cookies.getAll'),
      set: invoke('cookies.set'),
      remove: invoke('cookies.remove'),
      getAllCookieStores: invoke('cookies.getAllCookieStores'),
      onChanged: makeEvent('cookies.onChanged'),
    });

    const permissions = api.permissions = api.permissions ?? {};
    Object.assign(permissions, {
      contains: invoke('permissions.contains'),
      request: invoke('permissions.request'),
      getAll: invoke('permissions.getAll'),
      onAdded: makeEvent('permissions.onAdded'),
      onRemoved: makeEvent('permissions.onRemoved'),
    });

    subscribe();
  }, args: [bridge] });
}

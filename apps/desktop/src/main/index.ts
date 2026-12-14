import './flags';
import { app, protocol, session } from 'electron';
import { Browser } from './browser-window';
import { installIPC } from './ipc';
import { NyxBlockingContext } from './shields';
import { Storage } from './storage';

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  protocol.registerSchemesAsPrivileged([{ scheme: 'nyx', privileges: { standard: true, secure: true } }]);
  const windows = new Set<Browser>();
  let openNormal: (() => void) | undefined;
  app.on('second-instance', () => {
    const win = [...windows].find(b => !b.incognito)?.win;
    if (win) { win.restore(); win.show(); win.focus(); }
    else openNormal?.();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    app.setAppUserModelId('com.nyx.browser');
    const profile = new Storage(app.getPath('userData'));
    const shields = new NyxBlockingContext(id => {
      for (const b of windows) if (b.tabs.hasWebContents(id)) b.refresh();
    });
    shields.attach(session.defaultSession, profile);
    installIPC(windows);
    function open(incognito: boolean) {
      const browser = new Browser(incognito, incognito ? new Storage() : profile, shields, () => open(true));
      windows.add(browser);
      browser.win.once('closed', () => windows.delete(browser));
    }
    openNormal = () => open(false);
    app.on('activate', () => { if (![...windows].some(b => !b.incognito)) open(false); });
    open(false);
  }).catch(error => { console.error(error); app.exit(1); });
}

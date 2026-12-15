import './flags';
import { prepareWidevine } from './widevine';
import { unsafeSwitches } from './security';
import { app, dialog, protocol, session } from 'electron';

// Guard the main process so unexpected async extension or IPC rejections never crash the entire browser.
process.on('unhandledRejection', reason => {
  console.error('[nyx] Unhandled rejection:', reason);
});
process.on('uncaughtException', error => {
  console.error('[nyx] Uncaught exception:', error);
});
import { Browser } from './browser-window';
import { installIPC } from './ipc';
import { NyxBlockingContext } from './shields';
import { Updater } from './updates';
import { isQuitting } from './tray';
import { Storage } from './storage';
import { SessionStore, type SavedWindow } from './session-store';

// Electron adds this internally even without a command-line argument.
// Remove the default and still reject explicit overrides from the launcher.
if (!process.argv.some(arg => /^--allow-file-access-from-files(?:=|$)/.test(arg))) {
  app.commandLine.removeSwitch('allow-file-access-from-files');
}

// Some Linux portable launchers silently append --no-sandbox if user namespaces
// are unavailable. Never create a browser window or a page in that configuration.
if (unsafeSwitches.some(flag => app.commandLine.hasSwitch(flag))) {
  dialog.showErrorBox('Nyx requires sandboxing',
    process.platform === 'linux' && app.commandLine.hasSwitch('no-sandbox')
      ? 'Your launcher disabled the sandbox. Remove --no-sandbox from old shortcuts. ' +
        'If the AppImage still shows this message, your system may restrict user namespaces. ' +
        'On Ubuntu or Debian, install the Nyx .deb and open Nyx from the applications menu.'
      : 'The launcher passed an unsafe Chromium option. Remove it and restart Nyx.');
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.enableSandbox();
  app.on('certificate-error', (event, _contents, _url, _error, _certificate, callback) => {
    event.preventDefault();
    callback(false);
  });
  app.on('web-contents-created', (_, contents) => {
    contents.on('will-attach-webview', event => event.preventDefault());
  });
  protocol.registerSchemesAsPrivileged([{ scheme: 'nyx', privileges: { standard: true, secure: true } }]);
  const windows = new Set<Browser>();
  let openNormal: (() => void) | undefined;
  app.on('second-instance', () => {
    const win = [...windows].find(b => !b.incognito)?.win;
    if (win) { win.restore(); win.show(); win.focus(); }
    else openNormal?.();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(async () => {
    const { components } = require('electron');
    await prepareWidevine(components, () => {
      for (const b of windows) b.refresh();
    });
    app.setAppUserModelId('com.nyx.browser');
    const profile = new Storage(app.getPath('userData'));
    const shields = new NyxBlockingContext(id => {
      for (const b of windows) if (b.tabs.hasWebContents(id)) b.refresh();
    });
    shields.attach(session.defaultSession, profile);
    const regular = session.fromPartition('persist:nyx');
    for (const type of ['frame', 'service-worker'] as const) {
      regular.registerPreloadScript({ type, filePath: require.resolve('../preload/extension-api') });
    }
    const updater = new Updater(profile, () => {
      for (const b of windows) if (!b.incognito) b.refresh();
    });
    updater.start();
    installIPC(windows);
    // "Continue where you left off": remember regular windows' tabs, never private ones.
    const sessions = new SessionStore(app.getPath('userData'));
    const snapshot = (): SavedWindow[] => profile.settings.restoreSession
      ? [...windows].filter(b => !b.incognito && !b.win.isDestroyed()).map(b => b.tabs.sessionSnapshot())
      : [];
    const remember = () => sessions.save(snapshot());
    app.on('before-quit', () => sessions.freeze(snapshot()));
    function open(incognito: boolean, url?: string, restore?: SavedWindow) {
      if (!incognito && !isQuitting) sessions.thaw();
      const browser = new Browser(incognito, incognito ? new Storage() : profile, shields,
        link => open(true, link), () => open(false), incognito ? undefined : updater, url, restore);
      windows.add(browser);
      if (!incognito) {
        browser.onStateChange = remember;
        browser.onClosing = () => {
          // The last regular window keeps its tabs for next launch; any other window just drops out.
          const others = [...windows].filter(b => !b.incognito && b !== browser);
          if (!others.length) sessions.freeze(snapshot());
        };
      }
      browser.win.once('closed', () => {
        windows.delete(browser);
        if (!incognito) remember();
      });
    }
    openNormal = () => open(false);
    app.on('activate', () => { if (![...windows].some(b => !b.incognito)) open(false); });
    const saved = profile.settings.restoreSession ? sessions.load() : [];
    if (saved.length) for (const window of saved) open(false, undefined, window);
    else open(false);
  }).catch(error => { console.error(error); app.exit(1); });
}

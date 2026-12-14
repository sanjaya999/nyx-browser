import { app, Menu, nativeImage, Tray } from 'electron';
import { join } from 'node:path';
import type { TabManager } from './tab-manager';

export let isQuitting = false;
app.on('before-quit', () => { isQuitting = true; });
const icon = (name: string) => nativeImage.createFromPath(join(app.getAppPath(), 'resources', name + '.png'));

export class PlaybackTray {
  private tray?: Tray;
  private last = '';

  constructor(private tabs: TabManager) {
    const { win } = tabs;
    win.on('close', event => {
      if (isQuitting || !tabs.tabs.size || !tabs.media.player?.playing) return;
      if (this.tray) {
        event.preventDefault();
        win.hide();
      } else if (process.platform === 'linux') {
        event.preventDefault();
        win.minimize();
      }
    });
    win.once('closed', () => this.tray?.destroy());
  }

  update() {
    const { win, media, profile } = this.tabs;
    const enabled = profile.settings.closeToTrayWhilePlaying;
    if (enabled && !this.tray) {
      this.tray = new Tray(icon('icon').resize({ width: 24, height: 24 }));
      const toggle = () => win.isVisible() && !win.isMinimized() ? win.hide() : win.show();
      this.tray.setToolTip('Nyx Browser');
      this.tray.on('click', toggle);
      this.tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Show / Hide', click: toggle },
        { label: 'Play / Pause', click: () => this.tabs.control('toggle') },
        { label: 'Next', click: () => this.tabs.control('next') },
        { label: 'Previous', click: () => this.tabs.control('previous') },
        { type: 'separator' }, { label: 'Quit Nyx Browser', click: () => app.quit() },
      ]));
    } else if (!enabled && this.tray) {
      this.tray.destroy();
      this.tray = undefined;
    }
    if (process.platform !== 'win32') return;
    const status = media.player ? media.player.playing ? 'pause' : 'play' : '';
    if (this.last === status) return;
    this.last = status;
    win.setThumbarButtons(status ? [
      { tooltip: 'Previous', icon: icon('previous'), click: () => this.tabs.control('previous') },
      { tooltip: status === 'play' ? 'Play' : 'Pause', icon: icon(status), click: () => this.tabs.control('toggle') },
      { tooltip: 'Next', icon: icon('next'), click: () => this.tabs.control('next') },
    ] : []);
  }
}

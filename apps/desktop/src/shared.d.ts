type Mode = 'strict' | 'standard' | 'off';
type ExtensionAction = 'store' | 'crx' | 'upgrade' | 'install' | 'enable' | 'disable' | 'remove' | 'options' | 'popup';
interface ExtensionActionInfo {
  id: string; name: string; title: string; badgeText: string; badgeColor: string; popup: boolean; icon?: string;
}
interface ExtensionPanelEntry {
  id: string; name: string; version: string; enabled: boolean; source?: 'store' | 'crx'; popup: boolean; options: boolean; error?: string;
  action?: { title: string; badgeText: string; badgeColor: string; icon?: string };
}
interface ExtensionPanel {
  entries: ExtensionPanelEntry[];
  busy: boolean; notice: string; automatic: boolean;
}
type UpdateAction = 'check' | 'download' | 'install';
interface UpdatePanel {
  current: string; automatic: boolean; portable: boolean;
  status: 'idle' | 'available' | 'busy' | 'ready'; message: string;
}
type Panel = 'updates' | 'extensions' | 'menu' | 'settings' | 'passwords' | 'shields' | 'bookmarks' | 'history' | 'downloads';
type Engine = 'DuckDuckGo' | 'Google';
type MediaCommand = 'toggle' | 'previous' | 'next';
interface Entry { url: string; title: string; icon?: string }
interface TabInfo extends Entry {
  id: number; icon: string; muted: boolean; audible: boolean; loading: boolean;
  back: boolean; forward: boolean; blocked: number; error: string; sleeping: boolean;
  pinned: boolean;
}
interface MediaState { playing: boolean; title: string; artist: string }
interface DownloadInfo { id: number; name: string; received: number; total: number; status: string }
interface MemoryReport {
  tier: 'normal' | 'moderate' | 'critical';
  totalMB: number | null;
  tabMB: Partial<Record<number, number>>;
}
interface BrowserState {
  widevine: string; updates?: UpdatePanel;
  listing?: { id: string; installed: boolean };
  extensions?: ExtensionPanel; extensionActions?: ExtensionActionInfo[];
  failure?: { title: string; advice: string; icon: string; code: string };
  suggestions: boolean; rememberHistory: boolean; autofill: boolean;
  loginSite: string; accounts: string[]; vault: boolean;
  tabs: TabInfo[]; active: number; private: boolean; panel: Panel | null;
  find: boolean; matches: string; mode: Mode; keepAlive: boolean; tray: boolean;
  memorySaver: boolean; sleepingCount: number; engine: Engine;
  player?: MediaState & { id: number }; bookmarks: Entry[]; history: Entry[]; downloads: DownloadInfo[];
  bookmarksBar: boolean; bookmarksBarVisible: boolean; confirmClose: boolean; restoreSession: boolean;
  downloadCount: number; downloading: number;
}
interface Actions {
  update: [UpdateAction]; autoUpdate: [boolean];
  extension: [ExtensionAction, string]; extensionClick: [string, { x: number; y: number; width: number; height?: number }?];
  addListing: [string]; extensionUpdates: [boolean];
  devtools: []; suggest: [string | null]; suggestions: [boolean]; rememberHistory: [boolean]; autofill: [boolean];
  fill: [string, string]; forget: [string, string];
  new: []; switch: [number]; close: [number]; mute: [number]; reopen: []; private: [];
  moveTab: [number, number]; tabMenu: [number, { x: number; y: number }?]; addressMenu: [{ x: number; y: number }?];
  openAddress: [string];
  navigate: [string]; openTab: [string]; bookmarkMenu: [string, { x: number; y: number }?];
  bookmarksBar: [boolean]; confirmClose: [boolean]; restoreSession: [boolean]; newWindow: []; print: [];
  back: []; forward: []; reload: []; bookmark: []; remove: [string]; clear: [];
  panel: [Panel | null]; mode: [Mode]; keepAlive: [boolean]; tray: [boolean];
  memorySaver: [boolean]; sleepIdle: []; engine: [Engine];
  find: [boolean]; search: [string, boolean, boolean]; media: [MediaCommand];
  cancel: [number]; reveal: [number]; ready: []; toolbarReady: []; mediaProbe: ['L1' | 'L3' | 'unavailable' | boolean];
}
interface Window {
  nyxChrome: {
    send<K extends keyof Actions>(action: K, ...args: Actions[K]): void;
    onSuggestions(cb: (items: Entry[], inline: string) => void): void;
    subscribe(cb: (state: BrowserState) => void): void;
    onMemory(cb: (report: MemoryReport) => void): void;
    onPurged(cb: (slept: number) => void): void;
    focusAddress(cb: () => void): void;
  };
}

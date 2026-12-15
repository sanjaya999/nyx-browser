<p align="center">
  <img src="apps/desktop/resources/icon.png" width="112" height="112" alt="Nyx Browser Eclipse icon">
</p>

<h1 align="center">Nyx Browser</h1>

<p align="center">
  A Chromium-based browser for Android, Linux, and Windows with built-in ad blocking and background audio.
</p>

<p align="center">
  <a href="https://github.com/sanjaya999/nyx-browser/releases/latest">Latest release</a> ·
  <a href="#download">Downloads</a> ·
  <a href="#features">Features</a> ·
  <a href="#development">Development</a>
</p>

## Download

[Nyx v0.4.1](https://github.com/sanjaya999/nyx-browser/releases/tag/v0.4.1) adds draggable and pinned tabs, a bookmarks bar and a redesigned new tab page. It also improves extension compatibility and recovery after a tab crashes.

| Platform | Download v0.4.1 |
| --- | --- |
| Android 8.0+ | [Signed APK](https://github.com/sanjaya999/nyx-browser/releases/download/v0.4.1/nyx-browser-0.4.1.apk) |
| Linux x86-64 | [AppImage](https://github.com/sanjaya999/nyx-browser/releases/download/v0.4.1/nyx-browser-0.4.1-x86_64.AppImage) · [Debian / Ubuntu package](https://github.com/sanjaya999/nyx-browser/releases/download/v0.4.1/nyx-browser-0.4.1-amd64.deb) |
| Windows x64 | [Installer](https://github.com/sanjaya999/nyx-browser/releases/download/v0.4.1/Nyx-Browser-Setup-0.4.1-x64.exe) · [Portable app](https://github.com/sanjaya999/nyx-browser/releases/download/v0.4.1/Nyx-Browser-Portable-0.4.1-x64.exe) |

## Features

### Ad and tracker blocking

Nyx blocks network requests, hides ad elements, and removes tracking parameters such as `utm_source`, `fbclid`, and `gclid` from links. It also tries HTTPS first and includes rules for YouTube and other media sites.

If a sign-in button or video player stops working, open **Shields** and switch that site to **Standard** or **Off**. Other sites keep their existing settings.

### Background audio

- **Android** keeps audio playing when you switch apps or lock the screen. Control playback from the lock screen or notification. Unplugging headphones pauses playback.
- **Linux and Windows** keep audio playing in background tabs and minimized windows. Use the toolbar mini-player to control playback without leaving your current tab.

### Android

Open the **⋮** menu at the bottom right to manage browsing data and preferences.

| To… | Choose |
| --- | --- |
| Change the default search engine | **Search engine** → Google, DuckDuckGo, Brave Search, Startpage, or Bing |
| Save a page | **Add bookmark**, then **Bookmarks** to reopen it. Long-press a bookmark to delete it. |
| Review or clear visited pages | **History** → **Clear** to remove the list |
| Manage saved logins | **Passwords & autofill** to view, copy, or delete a login |
| Find downloaded files | **Downloads** to open the system downloads list |

On an HTTPS sign-in page, Nyx can offer to save or update a password. When you return to the same origin, tap **Fill** and choose an account if you have more than one. Nyx encrypts saved logins on the device using Android Keystore.

For uploads, tap the website’s file picker button to choose a file from your device.

### Linux and Windows

Tabs share the title bar with the window controls. The toolbar includes a rounded address bar and a progress indicator. Open the side drawer to change your search engine.

### Desktop installation and updates

If your toolbar is missing or you use v0.2.1 or earlier, [download the new version](#download) and install it manually once. From v0.3.0 onward, open **⋮ → Updates** to check for newer desktop releases.

- **Windows x64** — Run the Setup executable. Keep the portable executable only if you want to replace it manually.
- **Debian or Ubuntu x64** — Open the `.deb` with your package installer or run `sudo apt install ./nyx-browser-0.4.1-amd64.deb` from its folder.
- **Other Linux x64** — Right-click the downloaded AppImage, open **Properties → Permissions**, allow execution, then double-click it. The exact wording depends on your file manager.

The v0.3.0 AppImage requires `libfuse.so.2`. New builds bundle the FUSE library and still require access to `/dev/fuse`. If a shortcut points to an old extracted copy, launch the new file directly. Remove `--no-sandbox` from old shortcuts. If your system restricts unprivileged user namespaces, use the Debian package on Ubuntu or Debian and start Nyx from the applications menu. Keep sandboxing enabled.

Open **⋮ → Updates** to check now or turn off automatic checks. Packaged builds check GitHub at startup and daily for newer stable releases. Commits to main alone do not trigger an update. A dot on the menu indicates an available update. Choose **Download update** to save it under Downloads. Nyx checks the file size and SHA-256 digest against GitHub release metadata. This check does not establish a publisher signature.

Save your work, then choose **Open installer** and confirm. Nyx exits so your system can finish the installation. For AppImage or Windows portable builds, use **Show in folder**, quit Nyx and replace the previous file.

### Desktop shortcuts

| Action | Shortcut |
| --- | --- |
| New window / private window | Ctrl+N / Ctrl+Shift+N |
| New tab / close / reopen | Ctrl+T / Ctrl+W / Ctrl+Shift+T |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab or Ctrl+PageDown / Ctrl+PageUp |
| Select a tab / last tab | Ctrl+1 through Ctrl+8 / Ctrl+9 |
| Address bar / find on page | Ctrl+L or Ctrl+K / Ctrl+F |
| Toggle bookmark / open bookmarks | Ctrl+D / Ctrl+Shift+O |
| History / downloads / settings | Ctrl+H / Ctrl+J / Ctrl+, |
| Reload / reload without cache | Ctrl+R / Ctrl+Shift+R |
| Zoom in / out / reset | Ctrl++ / Ctrl+- / Ctrl+0 |
| Print / developer tools | Ctrl+P / Ctrl+Shift+I or F12 |

### Chromium extensions on desktop

1. Open **⋮ → Extensions → Browse Chrome Web Store** in a regular desktop window.
2. Open an extension listing. Select **Add to Nyx** beside the address bar. The store's **Add to Chrome** button may stay disabled.
3. Review the extension's permissions, site access and compatibility warnings. Select **Add extension** to approve, then reload any open tabs where you want it to run.

Nyx verifies the store and developer signatures against the listing ID. **Extensions** also accepts developer-signed CRX3 packages and unpacked folders containing `manifest.json`. Only install code you trust. Unpacked extensions run directly from their folders, and edits to files other than the manifest can take effect without another prompt.

Use **Extensions** to open, disable or remove an extension. Removing an unpacked extension leaves its source folder intact. Store extensions check for updates automatically unless you turn off **Auto-update store extensions**. Updates requesting new permissions need review.

Nyx adds browser APIs on top of [Electron’s extension support](https://www.electronjs.org/docs/latest/api/extensions). Some extensions require unavailable APIs such as `sidePanel`, `nativeMessaging` or `identity`. Installation alone does not guarantee that every feature works. Extensions are unavailable in private windows and on Android.

### Protected media

On Windows and Linux, Nyx uses [castLabs Electron for Content Security](https://github.com/castlabs/electron-releases) to download the Widevine module on first use. Open **⋮ → Settings** to check its status. Linux may require a restart after the first download. A successful media key check confirms that the module responds. Each streaming service decides which devices and playback quality it supports.

Android uses the device's System WebView. When a site asks for protected media access, Nyx asks you for permission.

## Development

Nyx uses Electron and TypeScript on desktop and Kotlin with Android System WebView on Android. Both use filter data from the shared blocking package.

| Source | What it contains |
| --- | --- |
| [Shared blocking engine](packages/adblock-core/) | Filter compiler, URL cleaning, HTTPS upgrades, page scripts, and test vectors |
| [Android app](apps/android/) | Material 3 interface, WebView request filtering, password storage, and media playback service |
| [Desktop app](apps/desktop/) | Electron window, tabs, mini-player, and per-session filtering with Ghostery’s ad blocker |
| [Eclipse artwork](apps/desktop/resources/icon.svg) | SVG source for the desktop icon |

The filter compiler combines EasyList, EasyPrivacy, uBlock Origin filters, Peter Lowe’s list, Fanboy Annoyances, AdGuard CNAME rules, and Nyx media rules. Bundled fallback lists are available for offline builds.

Use the [Codespaces configuration](.devcontainer/) for cloud development. [GitHub Actions](.github/workflows/) builds Android, Linux, and Windows packages. The [release workflow](.github/workflows/release.yml) verifies the APK signature and publishes binaries to [GitHub Releases](https://github.com/sanjaya999/nyx-browser/releases).

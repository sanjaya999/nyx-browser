# Nyx Browser

**Nyx Browser** is a fast, privacy-first, multi-platform Chromium-based browser for **Linux**, **Windows**, and **Android**, engineered around two core goals:

1. **Ultra-Strict Ad & Tracker Blocking** (Brave Shields + uBlock Origin grade)
2. **Rock-Solid Background Music & Audio Playback** (background tabs, minimized/tray mode on desktop, and screen-off playback on Android)

---

## Key Features

### Strict Ad & Tracker Blocking (`@nyx/adblock-core`)
- **Multi-list engine**: EasyList, EasyPrivacy, uBlock Origin (`filters`, `badware`, `privacy`, `quick-fixes`, `unbreak`), Peter Lowe's Ad & Tracking Servers, Fanboy Annoyances, AdGuard CNAME-cloaked trackers, and custom Nyx YouTube/media rules — with bundled offline fallback seed lists.
- **Network + Cosmetic + Scriptlet defense**:
  - Desktop (Linux & Windows): Electron 45 Chromium with a centralized per-session `NyxBlockingContext` powered by `@ghostery/adblocker` + Trusted-Types-safe main-world scriptlet injection (`contextBridge.executeInMainWorld`).
  - Android: High-performance pure-Kotlin AdBlock engine with lock-free O(1) domain-suffix matching, token-indexed URL rules, third-party eTLD+1 checks, `ServiceWorkerControllerCompat` interception (so YouTube/Spotify service workers cannot bypass blocking), and `adoptedStyleSheets` cosmetic CSS injection.
- **Tracking parameter stripping**: Strips `utm_*`, `fbclid`, `gclid`, YouTube `si`/`pp`, Spotify `si`/`context`, X/Twitter `ref_src`, and 30+ tracking parameters automatically.
- **HTTPS-First**: Automatically upgrades `http://` navigations with private-IP/localhost bypass and redirect-loop protection.
- **YouTube Ad Defuser**: Prunes `adPlacements`, `adSlots`, `playerAds`, and enforcement dialogs across `JSON.parse`, `fetch`, `XHR`, and `ytInitialPlayerResponse`, with an SSAI auto-skip fallback.

### Background Music & Audio Playback
- **Desktop (Linux & Windows)**:
  - `WebContentsView` tabs remain attached and unthrottled (`backgroundThrottling: false`, `--disable-renderer-backgrounding`, `--disable-background-timer-throttling`, `--disable-backgrounding-occluded-windows`, `--autoplay-policy=no-user-gesture-required`).
  - Page Visibility API spoofing (`nyx-visibility.js`) keeps media playing in background tabs without breaking form inputs or video-conferencing apps (Meet/Zoom/Teams excluded).
  - Toolbar **Mini-Player Bar**, `powerSaveBlocker` during active playback, and **Close-to-Tray while playing** (minimize-by-default on Linux unless tray is opted in).
- **Android**:
  - Custom `NyxWebView` overriding `onWindowVisibilityChanged` + Application-scoped `TabManager` (`MutableContextWrapper`) so screen-off and Activity recreation never stop audio.
  - `MediaPlaybackService` Foreground Service (`foregroundServiceType="mediaPlayback"`) with `MediaSessionCompat`, lock-screen & notification Play/Pause/Prev/Next/Stop controls, `PARTIAL_WAKE_LOCK` while playing, and headphone-unplug (`ACTION_AUDIO_BECOMING_NOISY`) auto-pause.

---

## Repository Structure

```text
nyx-browser/
├── packages/adblock-core/   # Shared filter compiler, URL cleaner, HTTPS-first, injectables, test vectors
├── apps/desktop/            # Electron 45 + TypeScript Chromium browser (Linux & Windows)
├── apps/android/            # Kotlin + Material 3 Chromium WebView browser (Android 8+)
├── .devcontainer/           # 1-click GitHub Codespaces environment
└── .github/workflows/ci.yml # Cloud CI builds, tests, and multi-platform GitHub Releases
```

---

## Cloud Builds & Downloads

All heavy builds and tests run on **GitHub Actions** (Linux `ubuntu-latest`, Windows `windows-latest`, and Android Gradle on `ubuntu-latest`) or inside **GitHub Codespaces** via `.devcontainer/devcontainer.json` — zero local build load required.

Download prebuilt binaries from the [Releases](https://github.com/sanjaya999/nyx-browser/releases) page:
- **Linux**: `.AppImage` and `.deb`
- **Windows**: NSIS installer `.exe` and portable `.exe`
- **Android**: `.apk`

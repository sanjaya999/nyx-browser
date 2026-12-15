# @nyx/adblock-core

Shared ad/tracker blocking core for **Nyx Browser** (Desktop/Electron + Android/WebView).

- Fetches upstream filter lists (EasyList, EasyPrivacy, uBlock filters + quick-fixes/unbreak/privacy/badware, Peter Lowe, Fanboy Annoyances, AdGuard CNAME trackers) with mirrors, retries and validation. If they are unavailable, it falls back to the shipped offline seed list.
- Preprocesses `!#if` blocks per target (`desktop`, `android`).
- **Desktop**: compiles a `@ghostery/adblocker` engine and writes it as `desktop-ghostery.bin`.
- **Android**: compiles `ruleset.v1.json` (`AndroidRulesetV1`), with a TS reference matcher in `src/match-android.ts` that the Kotlin port must match.
- Shared logic for URL tracking-param cleaning, HTTPS-First, page injectables, and cross-platform test vectors.

## Commands

```bash
npm run build            # tsc -> dist/
npm test                 # vitest (always runs in seed mode: NYX_FILTERS=seed)
npm run build:bundle     # node dist/cli-build-bundle.js  (live lists)
NYX_FILTERS=seed npm run build:bundle   # offline + deterministic (or --seed)
SOURCE_DATE_EPOCH=1767225600 npm run build:bundle   # reproducible timestamps
node scripts/sync-android.mjs           # copy bundle + vectors into apps/android
```

`build:bundle` writes `dist/bundle/`:

| File | Consumer |
| --- | --- |
| `manifest.json` | both (sources, hashes, stats, `degraded`) |
| `desktop-ghostery.bin` | desktop: `ElectronBlocker.deserialize(buf)` |
| `ruleset.v1.json` | Android |
| `seed-domains.txt` | Android cold start |
| `rules/*.json` | desktop (Android gets them inside the ruleset) |
| `injectables/*.js` | both |

When they exist, it also copies:

- `apps/desktop/resources/filters/`: `desktop-ghostery.bin`, `manifest.json`, `rules/`, `injectables/`
- `apps/android/app/src/main/assets/adblock/`: `ruleset.v1.json`, `seed-domains.txt`, `injectables/`

## Safety guard

`src/guard.ts` removes every blocking rule that mentions `googlevideo.com`, and every whole-host block of YouTube, ytimg, ggpht, Spotify, SoundCloud and other media hosts, from **all** lists on both platforms. Path-level rules such as `||youtube.com/api/stats/ads` are kept.

## Integration notes

### Desktop (Electron)

- Load the engine with `ElectronBlocker.deserialize(fs.readFileSync('resources/filters/desktop-ghostery.bin'))`. The `@ghostery/adblocker*` packages must be **exactly 2.20.3** (the root `overrides` pins this), because the serialized format is tied to that version.
- When upstream lists are fetched, uBO `resources.json` is embedded, so `##+js(...)` scriptlets and `$redirect` work. Check `manifest.engine.resources`.
- Inject `nyx-visibility.js`, `nyx-media-bridge.js` and (on YouTube hosts) `nyx-yt-defuser.js` into the **main world** at document start in every frame. For example, from the preload use `webFrame.executeJavaScript(src)`, or use `session.registerPreloadScript` together with `contextBridge.exposeInMainWorld('__nyxMediaReporter', fn)`.
- Set `window.__nyxConfig = { visibilitySpoofExclude }` before injecting `nyx-visibility.js` to override the built-in exclude list.
- Use `cleanUrl()` in `webRequest.onBeforeRequest` for `mainFrame` requests. Use `decideHttpsUpgrade()` and `isFallbackError()` for HTTPS-First, keeping a per-session `Set` of fallback hosts.

### Android (WebView)

- Load `assets/adblock/seed-domains.txt` immediately at startup, then `ruleset.v1.json` off the main thread. Port `src/match-android.ts` exactly:
  - Tokenize the lower-cased URL into `[a-z0-9]{3,}` runs. `_` is a separator, not a token character. Look up the rules indexed under each run, plus the `""` bucket.
  - Block when the host or a parent is in `blockedDomains`, or a block rule matches.
  - Then allow when the host or a parent is in `exceptionDomains`, or an exception rule matches.
  - An empty `resourceTypes` means every type except `document`.
- Cosmetics: compute hide selectors with `getAndroidCosmetics()` semantics (global + host + parents + `name.*` entities, minus unhide). Then inject `window.__nyxCosmeticPayload = {hide:[...]}` followed by `nyx-cosmetic-android.js`. Alternatively, pass ready-made CSS to `window.__nyxApplyCosmeticCss(css)`: it applies the CSS through an adopted stylesheet, which also works under a strict `style-src` CSP where an inline `<style>` is blocked. It rebuilds any rule that an unsupported selector would drop entirely (for example `:has()` before Chromium 105), and treats re-applying identical CSS as a no-op.
- Media: expose `nyxMedia` via `WebViewCompat.addWebMessageListener`, which receives a JSON `MediaState` string. Drive controls with `evaluateJavascript("__nyxMediaControl({action:'pause'})")`. Do not call `WebView.onPause()` / `pauseTimers()` while media is playing.
- `ruleset.degraded == true` means seed-only coverage. Surface it in the shield UI.
- Run the shared vectors in `test/vectors/*.json` (copied to `app/src/test/resources/vectors/` by the sync script) in JVM unit tests. `adblock-match.json` is defined against the **seed** build.

### `ruleset.v1.json` layout

The ruleset is compact JSON (no whitespace) and minimal. Matchers must not rely on redundant entries:

- `blockedDomains` / `exceptionDomains` omit a subdomain when a parent in the same list already covers it. The subdomain stays when an entry of the other list sits on it or between the two (`||ad.com^` + `@@||good.ad.com^` keeps `||bad.good.ad.com^`). So always check the host **and every parent**. Under `maxBlockedDomains`, a kept parent takes the priority of the highest-priority subdomain it covers, so the cap never drops coverage that an earlier entry provided.
- A `||host/…` block rule is dropped when `host` is already domain-blocked and no exception domain applies. Every matcher checks `blockedDomains` first.
- `cosmeticByDomain` drops a hide selector that a parent key (or `name.*` parent entity) already hides, and an unhide selector that nothing hides. It omits keys left empty.
- `AndroidUrlRule.token` is the rule's least crowded safe token. It is a `[a-z0-9]{3,}` run that every matching URL contains as a whole token. The compiler prefers runs that are not glued to `_`, then runs that are not ubiquitous (`http`, `www`, `com`, `js`, `static`, …), then the rarest run across the ruleset, then the longest. Use it as given. `""` means the rule has no safe token and belongs in the always-scanned bucket.

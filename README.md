# NovaBrowser

A fast, ad-free browser built on the open-source **Chromium** engine, with Brave-style shields, a memory-saving tab engine, and a responsive interface that adapts from a 340 px window to a 4K desktop or tablet.

> **About the engine:** this repository builds a complete browser product on top of Chromium (via Electron). Compiling Chromium itself from source requires ~100–150 GB of disk and 16–32 GB of RAM; the machine this was built on has 42 GB free and 7 GB RAM, so a full engine compile is not physically possible there. The exact from-source recipe, including where to add native ad blocking and how to build for Android, is in [`docs/FULL_CHROMIUM_BUILD.md`](docs/FULL_CHROMIUM_BUILD.md).

![NovaBrowser new tab](docs/screenshots/newtab.png)
![NovaBrowser shields](docs/screenshots/shields.png)

---

## What you get

- **Ad & tracker blocking by default** — Ghostery's adblocker engine with EasyList, EasyPrivacy and uBlock-compatible rules. Network blocking **and** cosmetic filtering (blank ad slots are removed) run inside every tab.
- **Brave-style shields** — per-site on/off switch, per-page blocked counter, all-time stats, and a persistent allowlist. Toggling a site reloads it so cosmetic filters are applied cleanly.
- **Private search** — DuckDuckGo by default; Brave Search, Startpage, Google and Bing are selectable.
- **Memory saver** — inactive tabs hibernate after a configurable interval (5/10/20/30/60 min or never). Audio tabs, the active tab and tabs with DevTools open are never slept. A "Lite" profile is selected automatically on low-RAM machines.
- **Real browser chrome** — tabs, address bar with search, back/forward/reload/stop, bookmarks, history, downloads, find-free zoom, DevTools, context menus, permission prompts, popup handling and keyboard shortcuts.
- **Adaptive UI** — fluid toolbar, touch-sized controls on coarse pointers, compact layouts below 560 px, dark/light/system themes, reduced-motion support.
- **Cross-platform packaging** — AppImage + deb (x64/arm64), NSIS + portable (x64/arm64), DMG + ZIP (x64/arm64) via electron-builder.
- **Hardened renderer** — sandboxed pages, context isolation, no Node.js in web content, HTTP(S)-only omnibox handling, and explicit permission prompts.

---

## Run it

Requirements: Node.js 20+ and npm. On Debian/Ubuntu also install the usual Electron runtime libraries (`libgtk-3-0`, `libnss3`, `libasound2`, `libx11-xcb1`, etc.).

```bash
cd novabrowser
npm install
npm start
```

First launch downloads the filter lists once (a few MB) and caches them for seven days in the app data directory. Everything else is local.

Run the automated smoke test (loads `example.com`, verifies the shields engine matches a real ad URL, captures screenshots to `/tmp/novabrowser-smoke/`):

```bash
npm run smoke
```

### Development model lock

The repository pins OpenCode's default coding model to **DeepSeek V4.1 Flash
1017** (`opencode/deepseek-v4.1-flash-free`) — the top open-weight model on
BenchLM's 3 December 2026 leaderboard. This is a development tool, not a
NovaBrowser runtime dependency. The exact upstream revision, MIT license, and
upgrade policy are in [`docs/DEVELOPMENT_MODEL.md`](docs/DEVELOPMENT_MODEL.md).
Verify the pin with:

```bash
npm run model:check
```

## Build installers

```bash
npm run dist:linux   # AppImage + deb, x64 and arm64
npm run dist:win     # NSIS installer + portable, x64 and arm64
npm run dist:mac     # DMG + ZIP, x64 and arm64
```

Artifacts land in `dist/`. Cross-building arm64 is supported by electron-builder. macOS builds should be produced on macOS; sign/notarize before distribution. Windows builds can be produced on Linux, but signing is recommended.

| Device family | Target | Notes |
| --- | --- | --- |
| Linux x64 / arm64 | AppImage, deb | `npm run dist:linux` |
| Windows x64 / arm64 | NSIS, portable | `npm run dist:win` |
| macOS Intel / Apple Silicon | DMG, ZIP | `npm run dist:mac` on macOS |
| Tablets / small laptops | same binaries | responsive UI + touch targets |
| Low-RAM devices | same binaries | auto "Lite" profile, tab hibernation |
| Android | not included | needs a Chromium/WebView shell (see docs) |
| iOS | not possible | Apple requires WebKit for all browsers |

---

## How the shields work

`src/main/adblock.js` initialises Ghostery's `@ghostery/adblocker-electron` engine from prebuilt EasyList + EasyPrivacy rules and enables it on the tab session. The wrapper exposes dynamic hooks that add:

1. **Per-site bypass** — requests and cosmetic injection are skipped when the active tab's registrable domain is on the allowlist, or when global shields are off.
2. **Telemetry** — a wrapped `onBeforeRequest` callback counts cancellations/redirects per tab and per site, which powers the toolbar badge, new-tab stats and settings.
3. **Cosmetic filtering** — the library registers a session preload that injects CSS/scriptlets into pages; the same bypass policy applies.
4. **Resilient caching** — the serialized engine is cached for seven days; if the CDN is unreachable, a stale cache is used rather than disabling protection.

The engine is MPL-2.0 open source. Filter lists are downloaded from Ghostery's public CDN.

**Limits:** YouTube first-party pre-rolls, Twitch and some server-side-inserted ads are not removable by a network blocker. Electron does not ship Google Widevine, so DRM services (Netflix, Spotify) will not play. Both limitations are shared by every Chromium fork without proprietary components.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| New tab / close tab | `Ctrl+T` / `Ctrl+W` |
| Focus address bar | `Ctrl+L` |
| Reload / stop | `Ctrl+R` / `Esc` |
| Back / forward | `Alt+Left` / `Alt+Right` |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Jump to tab 1–8 / last tab | `Ctrl+1…8` / `Ctrl+9` |
| Bookmark page | `Ctrl+D` |
| History / bookmarks | `Ctrl+H` / `Ctrl+Shift+O` |
| Zoom in / out / reset | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| Full screen / DevTools | `F11` / `F12` |

## Project layout

```
novabrowser/
├─ src/main/main.js       # windows, WebContentsView tabs, IPC, shortcuts, session policy
├─ src/main/adblock.js    # Ghostery engine + per-site bypass + counters
├─ src/main/store.js      # settings, history, bookmarks, allowlist, site stats (JSON)
├─ src/preload/ui.js      # contextBridge API for the chrome UI
├─ src/renderer/          # new tab, settings, history, bookmarks, shields/menu popovers
├─ assets/                # SVG + generated PNG/ICO icons
├─ scripts/make-icons.py  # regenerate icons from assets/icon.svg
├─ docs/FULL_CHROMIUM_BUILD.md
└─ package.json           # electron-builder matrix
```

User data (settings, history, bookmarks, cached engine) lives in Electron's `app.getPath('userData')` — typically `~/.config/NovaBrowser/` on Linux, `%APPDATA%\NovaBrowser\` on Windows and `~/Library/Application Support/NovaBrowser/` on macOS. Nothing is uploaded.

## Security notes

- Web content runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, and `webviewTag: false`.
- The omnibox only accepts `http:`/`https:` URLs; every other scheme is treated as a search query, so `javascript:`/`file:` payloads cannot be launched from the address bar.
- Permissions (camera, microphone, geolocation, notifications, screen capture, clipboard read) trigger a native allow/block prompt per request.
- Popups are either opened as tabs or as a separate Chromium window that shares the adblocked session; `mailto:`/`tel:` links go to the OS handler.
- The only remote assets loaded by the chrome UI are site favicons, requested by the page you are already visiting.

## License

MIT for NovaBrowser. Chromium and Electron are BSD-licensed; the Ghostery adblocker is MPL-2.0. Filter lists retain their respective licenses.

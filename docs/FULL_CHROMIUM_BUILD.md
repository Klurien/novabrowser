# Building Chromium from source (the real engine build)

NovaBrowser ships as a Chromium-based product via Electron because the build machine here has **42 GB free disk and 7 GB RAM**. A real Chromium checkout + build is roughly:

| Resource | Minimum | Comfortable |
| --- | --- | --- |
| Disk | 100 GB free (checkout ~35 GB, build ~45–60 GB, toolchains) | 150–200 GB SSD |
| RAM | 16 GB + 16 GB swap (linker peaks) | 32–64 GB |
| CPU | 8 cores | 16–32 cores |
| Time | 8–20 h on 8 cores | 1–3 h on 32 cores |

Do not attempt this on the current machine: `fetch` alone will exhaust the free space before compilation starts.

---

## 1. Prerequisites (Ubuntu/Debian example)

```bash
sudo apt-get update
sudo apt-get install -y git python3 curl lsb-release sudo
```

Get `depot_tools` (contains `fetch`, `gclient`, `gn`, `autoninja`):

```bash
mkdir -p ~/chromium && cd ~/chromium
git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git
export PATH="$HOME/chromium/depot_tools:$PATH"
# Add the export to ~/.bashrc so new shells see it.
```

## 2. Fetch the source

```bash
cd ~/chromium
fetch --nohooks --no-history chromium
cd src
./build/install-build-deps.sh          # distro packages, fonts, sysroots
gclient runhooks
```

`--no-history` saves tens of GB. If you need git history, use plain `fetch chromium` and budget another ~50 GB.

## 3. Generate a lean release build

```bash
gn gen out/Release --args='
  is_debug = false
  is_component_build = false
  is_official_build = true
  symbol_level = 0
  blink_symbol_level = 0
  enable_nacl = false
  use_thin_lto = false
  chrome_pgo_phase = 0
  treat_warnings_as_errors = false
'
autoninja -C out/Release chrome
```

- `is_component_build = true` gives much faster incremental links during development but a slower/bulkier final product.
- `use_thin_lto = false` cuts link memory and time at some performance cost.
- `ccache`/`sccache` helps a lot across rebuilds:

```bash
sudo apt-get install -y ccache
export CCACHE_DIR="$HOME/.ccache"
gn args out/Release   # add: cc_wrapper = "ccache"
```

- On a 7 GB machine the linker will OOM. Add swap (16–32 GB) and build with `autoninja -C out/Release -j 2 chrome`; expect a very long build.

Output: `out/Release/chrome`.

Run it:

```bash
./out/Release/chrome --user-data-dir=/tmp/chromium-profile
```

## 4. Add Brave-style blocking to a Chromium build

Electron gives us a clean interception point; Chromium itself needs a patch or an extension. Three viable approaches, from easiest to most native:

### A. Bundle an MV3 adblock extension (fastest path)

1. Vendor a content blocker such as uBlock Origin Lite into `chrome/browser/resources/`.
2. Register it as a **component extension** so it cannot be disabled and updates with the browser. Follow the component-extension pattern in `chrome/browser/component_updater/` and add the extension to the component manifest.
3. Or, for a managed deployment, force-install it via policy:

```json
{
  "ExtensionSettings": {
    "uBlock0@raymondhill.net": {
      "installation_mode": "force_installed",
      "update_url": "https://clients2.google.com/service/update2/crx"
    }
  }
}
```

This is the same fundamental mechanism Brave used before native Shields: the browser owns the extension and the UI.

### B. Native Shields (what Brave does)

Brave's engine is open source (`brave/adblock-rust`, `brave-core`). The integration touches:

- `components/brave_shields/` — settings, per-site exceptions, counters.
- `services/network/` — a `URLLoaderThrottle` that consults the filter engine before requests are sent (`AdblockRequestHandler`).
- `chrome/browser/ui/` — the toolbar shield panel and per-tab counters.
- `components/content_settings/` — persist allowlists and cosmetic filter rules.
- `third_party/rust/adblock/` — Rust crate linked with `adblock-rust`.

A smaller home-grown version:

1. Add `third_party/adblock/` and a GN target that links `adblock-rust` via `rust_static_library`.
2. Implement a `URLLoaderThrottle` in `services/network/` that calls the engine's `check_network_request`.
3. Expose a `ContentSettingsType` for shields, a per-tab counter via `TabSpecificContentSettings`, and a bubble in the toolbar.
4. Inject cosmetic CSS through `RenderFrameHost::InsertStylesheet` / a `DocumentUserData` scriptlet based on engine output.

Build time and review effort are significant — budget weeks, not hours.

### C. Extension + enterprise policy (no engine patch)

If the goal is a deployable ad-free Chromium rather than a branded fork, ship stock Chromium with a managed policy that force-installs uBlock Origin and sets a homepage/search policy. This is the cheapest production path and is fully supported.

## 5. Android

Chromium for Android is a separate build target:

```bash
gn gen out/Android --args='
  target_os = "android"
  target_cpu = "arm64"
  is_debug = false
  is_official_build = true
  symbol_level = 0
'
autoninja -C out/Android chrome_public_apk
```

Requires the Android SDK/NDK and a device or emulator. A Brave-like UI on Android is a Java/Kotlin shell around `//chrome/android`; the adblock engine should be linked natively (same `adblock-rust` crate) or injected as an extension if the build supports it.

## 6. iOS reality check

Apple's App Store rules require every browser to use **WebKit** (`WKWebView`) for rendering. A Chromium-based browser cannot ship on iOS; Chrome/Brave/Edge on iOS are WebKit shells. Any "all devices" plan must account for this. NovaBrowser's current desktop matrix is Linux/Windows/macOS; a mobile companion would target Android (Chromium/WebView) and iOS (WebKit) separately.

## 7. Packaging a custom Chromium

```bash
# Linux
autoninja -C out/Release chrome_sandbox chrome
# then use a .deb recipe or AppImage tooling around out/Release
```

For a branded product you also need to change:

- `chrome/app/theme/` icons and `chrome/browser/resources/` branding,
- `chrome/common/chrome_version.h` and the product name strings,
- the updater/installer (`chrome/installer/`),
- code signing and notarization on macOS/Windows.

This repository's Electron layer is deliberately swappable: replace `src/main/main.js`'s `WebContentsView` with `//content` embedding (CEF or Chromium's `content_shell`) and the renderer UI can stay almost unchanged.

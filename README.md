# antigravity-themes-mac

A **macOS-optimized** fork & evolution of [`antigravity-themes`](https://github.com/materialwebunofficial/antigravity-themes) with a **Universal Custom Wallpaper Engine** and built-in **Wallpaper Studio** for **Antigravity Desktop**.

Use **any background you want** — local photos, Apple `.heic` / `.tiff` images, GIFs, looping 4K `.mp4` / `.mov` / `.webm` live videos, your current **macOS Desktop Wallpaper**, remote URLs, custom CSS gradients, or solid colors — smoothly rendered behind macOS-crafted frosted glass or subtly behind any included theme (**Matte**, **Nordic Frost**, **E-Ink / Paper**, **Material 3 Expressive**).

> Unofficial community project. Not affiliated with, endorsed by, or sponsored by Google LLC.

---

## Why this repo exists (macOS Fixes & Optimizations)

Upstream `antigravity-themes` was built and tested on Windows 11. This repo fixes the macOS breakage and re-architects wallpaper rendering for Apple Silicon & Retina displays:

1. **Zero `.app` Tampering (Apple Code Signature Safe)**:
   - `/Applications/Antigravity.app` on macOS ships with **Hardened Runtime**, **Notarization**, **Sealed Resources**, and `ElectronAsarIntegrity`. Modifying `Contents/Resources` breaks Gatekeeper/TCC permissions.
   - Default `install` uses a proper **macOS LaunchAgent** (`ProcessType=Background` on Apple Silicon efficiency cores, `launchctl bootstrap` / `bootout`) + localhost media server, OR `install --sidecar` (runs inside Antigravity's plugin sidecar lifecycle with **zero LaunchAgent**).
   - Also fixes upstream's macOS path bug in `lib/keeper.mjs` (`Contents/MacOS/Antigravity` → `../Resources`, not `MacOS/resources`).
2. **Fixed macOS Title Bar Menu & Traffic Lights**:
   - Upstream looked only for Windows' HTML menu bar (`[data-testid="title-menu-bar-item"]`), making the Theme menu completely invisible on macOS.
   - Adds a native macOS translucent **Theme & Wallpaper pill** that stays clear of macOS traffic lights (`{ x: 12, y: 12 }`), shifts automatically in Fullscreen, avoids top-bar button collisions, and skips Windows-only `setTitleBarOverlay` canvas probes.
3. **macOS-Native Shortcuts (`e.code` Safe)**:
   - No more `Fn + Ctrl + Shift + F12` on MacBooks. Uses `e.code` (immune to macOS Option dead-key remapping across US/Telex/VNI layouts):
     - **`⌥⌘W`** — Open / close **Wallpaper Studio**
     - **`⌥⌘T`** — Cycle themes
     - **`⌥⌘B`** — Instant toggle wallpaper backdrop (focus mode)
     - Right-click the title-bar pill → Open Wallpaper Studio directly
4. **Apple Silicon / Retina 120Hz GPU Performance**:
   - Eliminates `background-attachment: fixed` scroll jank and multi-megabyte base64 CSS blobs.
   - Renders backgrounds on a **single GPU-composited fixed layer** (`#agy-wallpaper-backdrop`) streamed over a localhost token-authenticated HTTP Range (`206`) media server.
   - Auto-converts `.heic` / `.heif` / `.tiff` / `.bmp` and caps oversized photos (>3840px) via macOS built-in `/usr/bin/sips` (zero npm dependencies).
   - Auto-pauses looping video wallpapers when Antigravity loses focus/visibility (0% background GPU drain).
   - Includes a 1-click **Apple Silicon Battery Saver** toggle that disables heavy `backdrop-filter` passes while keeping crisp translucent glass tints.
5. **macOS Native Typography**:
   - Uses `SF Pro Text`, `SF Pro Display`, `New York`, and `SF Mono` across UI, code blocks, Context Card, and Swarm sidecar frames.

---

## Quick Start (macOS)

Requires **Node.js 22+** (`brew install node`). Zero npm dependencies — install in one command directly from GitHub:

```sh
# Recommended on macOS: Signature-safe LaunchAgent + live Wallpaper Studio
npx -y github:NotSusOk/antigravity-themes-mac install

# Alternative: zero LaunchAgent (Antigravity Plugin Sidecar — runs only while Antigravity is open)
npx -y github:NotSusOk/antigravity-themes-mac install --sidecar

# Verify macOS setup
npx -y github:NotSusOk/antigravity-themes-mac doctor
```

Or clone locally:

```sh
git clone https://github.com/NotSusOk/antigravity-themes-mac.git
cd antigravity-themes-mac
node bin/cli.mjs install
```

Once installed, open Antigravity Desktop and press **`⌥⌘W`** (or click the **Theme** pill in the title bar → **Wallpaper Studio…**).

---

## Using ANY Background You Want

### Option A — In-App Wallpaper Studio (`⌥⌘W`)
- **Drag & Drop** any `.jpg`, `.png`, `.webp`, `.avif`, `.gif`, `.svg`, `.heic`, `.mp4`, `.mov`, or `.webm` directly from Finder.
- **Clipboard Paste (`⌘V`)** — copy any image from Safari/Figma/screenshot and paste straight into Wallpaper Studio.
- **Use Mac Wallpaper** — 1-click sync of your current macOS Desktop wallpaper.
- **Import from URL** — paste any `https://...` image or video URL (downloaded and cached locally).
- **Studio Presets & Custom Gradients/Colors** — 8 curated macOS mesh presets, live 3-stop gradient builder, or solid color picker.
- **Live Glass Controls**: Scrim Dim, Background Blur (with automatic edge-bleed overscan), Brightness, Saturation, Vignette, Glass Panel Opacity, Glass Blur, Fit (`Cover`/`Contain`/`Stretch`), 3×3 Focal Point grid, Auto-Extract Accent from wallpaper, Dark Glass / Light Frost override, **Apply Behind All Themes** (use your wallpaper behind Matte, Nordic, Paper, or MD3E!), and **Battery Saver**.

### Option B — CLI Commands (`node bin/cli.mjs` or `agtm`)

```sh
# Set ANY local image, HEIC photo, GIF, or looping MP4/MOV/WebM video
node bin/cli.mjs wallpaper set ~/Pictures/my-wallpaper.heic
node bin/cli.mjs wallpaper set ~/Movies/tokyo-rain.mp4

# Set from any direct URL
node bin/cli.mjs wallpaper set https://example.com/wallpaper.jpg

# Sync your current macOS Desktop wallpaper
node bin/cli.mjs wallpaper macos

# Apply a built-in macOS Studio preset, custom gradient, or solid color
node bin/cli.mjs wallpaper preset sequoia-twilight
node bin/cli.mjs wallpaper gradient "linear-gradient(135deg, #0f172a, #312e81, #701a75)"
node bin/cli.mjs wallpaper color "#0d1117"

# Fine-tune glass & performance live across all open windows
node bin/cli.mjs wallpaper tune --dim 0.35 --blur 4 --glass 0.72 --accent auto
node bin/cli.mjs wallpaper tune --all-themes on --battery-saver off

# Open Wallpaper Studio UI from terminal / list saved library
node bin/cli.mjs wallpaper open
node bin/cli.mjs wallpaper list
node bin/cli.mjs wallpaper use <id-or-name>
node bin/cli.mjs wallpaper remove <id>

# Switch themes
node bin/cli.mjs theme                 # list themes
node bin/cli.mjs theme wallpaper       # Wallpaper Glass (default)
node bin/cli.mjs theme matte           # Matte
node bin/cli.mjs theme nordic          # Nordic Frost
node bin/cli.mjs theme paper           # E-Ink / Paper
node bin/cli.mjs theme md3e-ocean      # Material 3 Expressive (teal/ocean/forest/amber/coral)
node bin/cli.mjs theme antigravity     # Default Antigravity look
```

Optional global CLI link:
```sh
npm link
# Now you can run `agtm wallpaper macos`, `agtm doctor`, etc. from anywhere!
```

---

## Privacy & Security

- **Localhost only**: Binds strictly to `127.0.0.1` with a random 128-bit per-session auth token.
- **Strict CORS allowlist**: Only accepts requests from `https?://127.0.0.1:*`, `https?://localhost:*`, and `plugin://*`.
- **Safe file handling**: Strict media extension/MIME allowlist, path-traversal protection (`path.basename` + regex validation), sandboxed SVG headers, and zero telemetry.
- **Clean uninstall**: `node bin/cli.mjs uninstall` cleanly unloads the LaunchAgent (`launchctl bootout`), removes the plugin, restores open windows, and preserves your `wallpapers/` folder unless you pass `--purge`.

---

## Development & Tests

```sh
# Live-reload CSS/JS changes into running Antigravity windows
node bin/cli.mjs stop
node bin/cli.mjs run --dev

# Run the zero-dependency test suite
npm test
```

## License & Credits

Licensed under **Apache License 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
Derived from [`@materialwebunofficial/antigravity-themes`](https://github.com/materialwebunofficial/antigravity-themes).

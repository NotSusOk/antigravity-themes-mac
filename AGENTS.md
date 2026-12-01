# Notes for AI agents

## Installing on macOS

Run directly with `npx` (no clone or build required):

```sh
npx -y github:NotSusOk/antigravity-themes-mac install
```

On macOS, `install` uses a signature-safe LaunchAgent (`~/Library/LaunchAgents/dev.antigravity-themes-mac.plist`) plus a localhost-only media server so `/Applications/Antigravity.app`'s Apple Silicon code signature and notarization stay untouched and any wallpaper (images, HEIC, videos, gradients, macOS desktop wallpaper) works across restarts and app updates.

For zero LaunchAgent (runs only while Antigravity is open):

```sh
npx -y github:NotSusOk/antigravity-themes-mac install --sidecar
```

Check health and macOS diagnostics with:

```sh
npx -y github:NotSusOk/antigravity-themes-mac doctor
npx -y github:NotSusOk/antigravity-themes-mac status
```

Set any wallpaper from the CLI:

```sh
npx -y github:NotSusOk/antigravity-themes-mac wallpaper set /path/to/image-or-video
npx -y github:NotSusOk/antigravity-themes-mac wallpaper macos
npx -y github:NotSusOk/antigravity-themes-mac wallpaper open
```

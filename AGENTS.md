# Notes for AI agents

## Installing on macOS

Run from this repository:

```sh
node bin/cli.mjs install
```

On macOS, `install` uses a signature-safe LaunchAgent (`~/Library/LaunchAgents/dev.antigravity-themes-mac.plist`) plus a localhost-only media server so `/Applications/Antigravity.app`'s Apple Silicon code signature and notarization stay untouched and any wallpaper (images, HEIC, videos, gradients, macOS desktop wallpaper) works across restarts and app updates.

For zero LaunchAgent (runs only while Antigravity is open):

```sh
node bin/cli.mjs install --sidecar
```

Check health and macOS diagnostics with:

```sh
node bin/cli.mjs doctor
node bin/cli.mjs status
```

Set any wallpaper from the CLI:

```sh
node bin/cli.mjs wallpaper set /path/to/image-or-video
node bin/cli.mjs wallpaper macos
node bin/cli.mjs wallpaper open
```

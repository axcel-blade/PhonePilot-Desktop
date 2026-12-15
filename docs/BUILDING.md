# Build PhonePilot

## Run from source

You need Node 22 or newer, pnpm, adb (part of Android SDK Platform-Tools), and the .NET 10 SDK for
Bluetooth.

```powershell
pnpm install
pnpm build
pnpm build:bluetooth
pnpm desktop
```

The first start may download Electron. `pnpm desktop --mock` uses a pretend phone. Mirroring looks for
scrcpy in `tools/scrcpy`, then on the PATH.

`pnpm check` builds, lints and tests everything. No phone is needed.

## Make the installer

You also need:

- [Inno Setup 6](https://jrsoftware.org/isinfo.php)
- The Windows 64-bit version of [scrcpy](https://github.com/Genymobile/scrcpy/releases), unpacked so
  that `tools/scrcpy/scrcpy.exe` exists. Compare the download with the SHA-256 on that page.

```powershell
pnpm package:windows
```

This makes `release/PhonePilot-Setup-<version>.exe`. It contains Electron, the Bluetooth helper with its
.NET runtime, scrcpy and adb, so the PC needs nothing else. The version comes from `package.json`.

The installer is not code signed, so Windows warns about it. Avoiding that needs a certificate from a
certificate authority.

## Publish a release

The apps find updates through GitHub, so the names must be exact:

- The tag is `v` and the version, such as `v1.1.0`. Set the same version in `package.json` first.
- PhonePilot-Desktop needs the file `PhonePilot-Setup-1.1.0.exe`.
- PhonePilot-Mobile needs the file `PhonePilot-1.1.0.apk`.
- Attach the file before you publish. Drafts and pre-releases are ignored.

Each app only looks at its own repository. A release without the right file shows up as a problem under
**About**.

## Make the signed APK

See [PhonePilot Mobile](https://github.com/axcel-blade/PhonePilot-Mobile#signed-release).

## The website

[The website](https://axcel-blade.github.io/PhonePilot-Desktop/) is an [Astro](https://astro.build)
project of its own in `site`. To work on it:

```powershell
cd site
pnpm install
pnpm dev
```

`pnpm build` checks and builds it. Changes that reach `main` are published automatically. Astro sends
usage statistics to its makers unless you run `pnpm astro telemetry disable` once.

## Icons

`design/icons.ai` is the Illustrator source of every icon. It has one artboard each for `app`, `tray`,
`tray-stopped` and `glyph`, the one-colour version that Android uses. After a change, export them again to:

- `apps/desktop/assets`: `icon.png` (256 px), `tray.png` and `tray-stopped.png` (32 px), and `icon.ico`, with
  the `tray` drawing at 16, 24 and 32 px and `app` at 48 and 256 px
- `site/public/icon.svg`, here and in PhonePilot-Mobile
- `ic_launcher_foreground.xml` and `ic_notification.xml` in PhonePilot-Mobile

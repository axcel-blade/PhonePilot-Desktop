# Changelog

What changed in each version. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org/).

## [1.1.0](https://github.com/axcel-blade/PhonePilot-Desktop/releases/tag/v1.1.0) - 2026-12-15

### Added

- Updates: PhonePilot tells you about a new release on GitHub, and installs it when you press Update
- Connect an AI: finds the AI apps on your PC and connects them with one click
- About page, with the version and the Axcel Blade logo

### Fixed

- Running PhonePilot from source no longer gives the installed app the Electron name and icon
- Building the installer can no longer put folder names from your PC into the Bluetooth helper

## [1.0.0](https://github.com/axcel-blade/PhonePilot-Desktop/releases/tag/v1.0.0) - 2026-12-15

The first version.

### Added

- MCP server with 19 tools to read and control an Android phone
- Connections to the Android app over USB, Wi-Fi and Bluetooth, encrypted and checked on both sides
- Control through adb, also without the Android app
- Desktop app with QR pairing, approval popups, permissions, blocked apps, a searchable log and STOP
- Live mirroring with scrcpy
- Windows installer that contains everything it needs
- Setup guide, troubleshooting and security notes
- Project website

# PhonePilot Desktop

[![CI](https://github.com/axcel-blade/PhonePilot-Desktop/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/axcel-blade/PhonePilot-Desktop/actions/workflows/ci.yml)
[![Website](https://github.com/axcel-blade/PhonePilot-Desktop/actions/workflows/pages.yml/badge.svg)](https://axcel-blade.github.io/PhonePilot-Desktop/)
[![Latest release](https://img.shields.io/github/v/release/axcel-blade/PhonePilot-Desktop?display_name=tag&logo=github)](https://github.com/axcel-blade/PhonePilot-Desktop/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-c4f82a)](LICENSE)
[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4)](docs/SETUP_GUIDE.md)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![MCP](https://img.shields.io/badge/protocol-MCP-555)](https://modelcontextprotocol.io)
[![No cloud](https://img.shields.io/badge/cloud-none-555)](docs/SECURITY.md)

Lets an AI client control your own Android phone from your Windows PC through
[MCP](https://modelcontextprotocol.io).

It works with the [PhonePilot Android app](https://github.com/axcel-blade/PhonePilot-Mobile) over USB, Wi-Fi or Bluetooth,
and through adb without the app. You approve sensitive actions, see a log of everything, and can STOP it
at any time.

- [Website](https://axcel-blade.github.io/PhonePilot-Desktop/)
- [Setup guide](docs/SETUP_GUIDE.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Security notes](docs/SECURITY.md): please read what it cannot protect against
- [Build it yourself](docs/BUILDING.md)

```
AI client ──stdio──> MCP server ──127.0.0.1 + token──> desktop app (hosts core) ──TLS──> PhonePilot app
                                                                          └──adb──> phone without the app
```

The MCP server only forwards calls. Core makes every decision: permissions, blocked apps, STOP and
the action log.

## Quick start

Install PhonePilot with the [setup guide](docs/SETUP_GUIDE.md), or run it from source:

```powershell
pnpm install
pnpm build
pnpm desktop
```

## The desktop app

- **Phones** shows each phone and the connection in use. Pair, unpair and mirror the screen here.
- **Permissions** sets each tool to _Allow_, _Ask me_ or _Never_, and holds the blocked-apps list.
  Changes apply at once.
- **Activity** is the searchable log. It stores the length of typed text and messages, not the text.
- **STOP** cancels and blocks everything at once, and closes mirroring. It stays on after a restart.
  It is also in the menu of the tray icon, which turns red.

When an AI wants to do something that needs your approval, a popup in the corner shows exactly what.
**Allow once** counts for that one action only. Without an answer within 60 seconds, the answer is no.

Closing the window keeps PhonePilot running in the taskbar corner. To end it, right-click the icon
there and choose **Quit**.

**Mirroring** uses [scrcpy](https://github.com/Genymobile/scrcpy). The installer includes it. It needs USB debugging or wireless debugging,
so it does not work over Bluetooth. Mirroring is for you only: AI clients cannot start it.

## Connections

Bluetooth is much slower than Wi-Fi, so PhonePilot adjusts:

- Screenshots are shrunk to at most 1200 pixels. The result then also has `screenWidth` and
  `screenHeight`, because `tap` and `swipe` always use full screen coordinates.
- Files can be at most 5 MB. Change this with `bluetoothMaxFileBytes`.
- There is no live mirroring over Bluetooth.

PhonePilot prefers USB, then Wi-Fi, then Bluetooth, and changes between them by itself. An action that
was cut off is never repeated: you get `outcome_unknown` instead. If the PC gets a new Wi-Fi address, connect once by USB so the phone
learns it, or pair again.

## Commands

The desktop app does all of this too. `pnpm core start` runs the service without it. Nobody can then
approve anything, so whatever needs approval is denied. Run one or the other, not both. `stop`,
`resume`, `status` and `log` work with either.

| Command                         | What it does                                               |
| ------------------------------- | ---------------------------------------------------------- |
| `pnpm desktop`                  | Run the desktop app                                        |
| `pnpm core start`               | Run the service without the desktop app                    |
| `pnpm core stop`                | **STOP:** cancel and block all actions, even after restart |
| `pnpm core resume`              | Allow actions again                                        |
| `pnpm core status`              | Show whether it is running and whether STOP is active      |
| `pnpm core log [text]`          | Show recent actions, optionally filtered                   |
| `pnpm --silent core mcp-config` | Print the settings for an AI client                        |
| `pnpm core pair`                | Show a QR code to pair the Android app (`--text` for text) |
| `pnpm core phones`              | List paired phones                                         |
| `pnpm core unpair <id>`         | Forget a paired phone                                      |
| `pnpm check`                    | Build, lint and test                                       |

## What works

With the Android app, everything works except `install_app`, which needs adb. `press_key tab` is not
possible, and arrow keys need Android 13. `send_sms`, `make_call`, `install_app` and `delete_file`
always ask you first.

Without the app, or for what is not turned on in the app while USB debugging is on:

| Tools                                                           | Over adb                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------- |
| list_devices, connection_status, device_info, get_notifications | Yes                                                            |
| get_ui_tree                                                     | Yes, but takes seconds and fails while the screen keeps moving |
| screenshot                                                      | Yes, except in apps that forbid it                             |
| tap, swipe, press_key, open_app                                 | Yes                                                            |
| type_text                                                       | Plain English letters, digits and symbols only                 |
| pull_file, push_file                                            | Yes, between `/sdcard` and the transfer folder                 |
| get_clipboard, set_clipboard, send_sms                          | No: returns `unsupported`                                      |
| make_call, install_app, delete_file                             | Yes, after your approval                                       |

## Settings

Everything is kept in `%USERPROFILE%\.phonepilot`, which only your Windows user can open. Files are
exchanged through its `transfer` folder. The desktop app changes permissions
and app lists for you. For anything else, edit `config.json` there and restart PhonePilot:

```json
{
  "permissions": { "pull_file": "deny", "screenshot": "ask" },
  "blockedApps": ["com.example.private"],
  "allowedApps": ["com.riverbank.walks"],
  "adbPath": "C:\\platform-tools\\adb.exe",
  "scrcpyPath": "C:\\scrcpy\\scrcpy.exe",
  "maxFileBytes": 104857600,
  "bluetoothMaxFileBytes": 5242880,
  "port": 47821,
  "usbPort": 47822,
  "wifiPort": 47823,
  "updates": true,
  "wifi": true,
  "bluetooth": true
}
```

- `permissions`: `allow`, `ask` or `deny` for each tool. Sensitive tools cannot be set to `allow`.
  Without the desktop app, `ask` means no.
- `updates`: set to `false` to stop looking for new versions on GitHub.
- `wifi`, `bluetooth`: set one to `false` to turn off that kind of connection. Pair again after
  changing a port.
- `blockedApps` adds apps to the block list. `allowedApps` removes apps that a default rule blocks.

The default list covers well-known banking, payment, password and authenticator apps, plus any package
name containing words such as "bank" or "wallet". **It cannot know every app, so add your own bank.**

## Code layout

- `apps/desktop`: the desktop app (Electron and React), which hosts core
- `packages/protocol`: message and tool schemas, error types, and fixtures shared with the Android app
- `packages/core`: the service, rules, adb driver, transports and mock phone
- `packages/mcp-server`: the MCP server
- `helpers/bluetooth-win`: the Windows Bluetooth helper (C#), which core starts by itself

## Help and contributing

- [Get help](SUPPORT.md)
- [Contribute](CONTRIBUTING.md), following the [code of conduct](CODE_OF_CONDUCT.md)
- [Report a security problem](docs/SECURITY.md#report-a-security-problem)
- [What changed](CHANGELOG.md)

Released under the [MIT License](LICENSE).

<a href="https://github.com/axcel-blade">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/public/axcel-blade-white.svg">
    <img src="site/public/axcel-blade-black.svg" width="190" alt="Developed by Axcel Blade">
  </picture>
</a>

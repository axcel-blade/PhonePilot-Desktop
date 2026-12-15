# Setup guide

You need a Windows 10 (2004 or newer) or Windows 11 PC, an Android 11 or newer phone, and these two
files:

- `PhonePilot-Setup-1.0.0.exe` for the PC
- `PhonePilot-1.0.0.apk` for the phone

To make them yourself, see [Build PhonePilot](BUILDING.md).

## 1. Install on the PC

1. Open `PhonePilot-Setup-1.0.0.exe`.
2. Windows may say **Windows protected your PC**, because the installer has no paid code signing
   certificate. Only continue if you made the file yourself or trust where it came from. Then choose
   **More info** > **Run anyway**.
3. Follow the steps. It installs for your Windows user only and does not need administrator rights.
4. If the Windows firewall asks about PhonePilot, allow **private** networks only. Wi-Fi needs this. USB
   and Bluetooth do not.

PhonePilot lives in the taskbar corner. Closing its window does not end it: right-click the icon and
choose **Quit**.

## 2. Install on the phone

1. Copy the `.apk` file to the phone, for example with a USB cable, and open it with the Files app.
2. Android asks to allow installing from this source. Allow it, install, and turn it off again after.
   Play Protect may warn that it does not know the app.
3. Open PhonePilot, tap **Set up**, and allow **Show notifications**.
4. Under **Phone control**, tap **Open settings**, choose PhonePilot and turn it on.

   If Android says **Restricted setting**: open the phone's settings for the PhonePilot app (App
   info), tap the three dots at the top right, choose **Allow restricted settings**, and try again. The
   three dots only appear after Android has shown that message once.

5. Turn on only what else you want to use.

## 3. Pair them

1. On the PC, open **Phones** and press **Pair a phone**.
2. On the phone, tap **Pair with a PC** and scan the code. Check the PC's name and accept.

The code works once, for two minutes. The phone and the PC must be able to reach each other in one of
these ways:

| Connection    | What it needs                                                              |
| ------------- | -------------------------------------------------------------------------- |
| **Wi-Fi**     | Both on the same network, set to _Private_ in Windows                      |
| **USB**       | A data cable, and USB debugging turned on (see below)                      |
| **Bluetooth** | Both paired in Windows Settings first, and **Bluetooth** allowed in Set up |

PhonePilot uses USB first, then Wi-Fi, then Bluetooth, and changes between them by itself.

### USB debugging

Needed for USB, mirroring, and installing apps. Everything else works without it.

1. On the phone, open Settings > About phone, and tap **Build number** seven times. On Samsung it is
   under **Software information**.
2. Open **Developer options** and turn on **USB debugging**.
3. Connect the cable and accept the question on the phone.

It is powerful, so turn it off when you do not need it.

## 4. Choose what is allowed

Open **Permissions** on the PC. Reading the screen and tapping are allowed at first. Sending messages,
making calls, installing apps and deleting files always ask you.

**Add your own bank under Blocked apps.** Many banking, payment and password apps are blocked already,
but PhonePilot cannot know every app.

## 5. Connect your AI client

1. On the PC, open **Connect an AI**. It lists the AI apps on your PC that PhonePilot knows: Claude,
   Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini CLI and LM Studio.
2. Press **Connect** next to the one you want to use.
3. Close that app completely, open it again, and ask it: _"Which phones are connected?"_

PhonePilot only changes its own entry in the settings of that app. It keeps a copy of the old file next to
it, with `.before-phonepilot` at the end of the name. **Disconnect** removes the entry again.

For any other AI client, open **Connect another AI app by hand**, press **Copy settings**, and paste them
into its MCP settings. If it already has an `mcpServers` section, add only the `phonepilot` part to it.

PhonePilot must be running while you use it. It does not start with Windows by itself.

## Every day

- **STOP** blocks everything at once. It is in the PhonePilot window, the menu of its taskbar icon, and
  the notification on the phone. Lift it where you pressed it.
- A popup in the corner asks before anything sensitive. Without an answer in 60 seconds, the answer is no.
- **Activity** shows what AI clients did.
- **Mirror the screen** shows the phone live on the PC.

## Update or remove

- **Update:** PhonePilot tells you when there is a new version. Pairings and settings stay.
  - On the PC, open **About** and press **Update**. PhonePilot closes and opens again by itself.
  - On the phone, tap **Update** on the home screen. The first time, Android asks you to allow PhonePilot
    to install apps. Google Play Protect may also offer to scan the app, because it is not from Google Play.
  - To stop looking for new versions, turn it off under **About** on the PC and under **Set up** on the
    phone.
- **Update from 1.0.0:** that version cannot update itself yet. Open the newer
  [installer](https://github.com/axcel-blade/PhonePilot-Desktop/releases/latest) and
  [`.apk`](https://github.com/axcel-blade/PhonePilot-Mobile/releases/latest) once.
- **Remove from the PC:** first press **Disconnect** next to each AI app under **Connect an AI**. Then use
  Windows Settings > Apps. It asks whether to delete your pairings,
  settings and log too.
- **Remove from the phone:** uninstall it like any app. Then press **Unpair** on the PC.

If something does not work, see [Troubleshooting](TROUBLESHOOTING.md).

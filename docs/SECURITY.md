# Security notes

## Report a security problem

**Do not open a public issue for it.** Report it privately instead: open the
[Security tab](https://github.com/axcel-blade/PhonePilot-Desktop/security) and choose **Report a vulnerability**.

Please include:

- What an attacker could do, and what they need for it
- The steps to see it happen
- Your PhonePilot, Windows and Android versions, and the connection: USB, Wi-Fi or Bluetooth

Remove personal data first. Never send `identity.json`, `phones.json`, `client.json`, `admin.json`, a pairing
code or a signing key.

Only the newest version gets security fixes. This is a small project, so there is no promised response
time and no reward. Please give it a fair chance to be fixed before you publish details.

## What is enforced

- Core listens on 127.0.0.1 only, needs a random token that changes at every start, and refuses
  requests from web pages.
- There are two tokens. The one MCP clients use can call tools, but cannot lift STOP.
- Every call goes through the same steps: STOP, parameters, permission, approval, foreground app,
  action, log. Reads check the foreground app again afterwards and are thrown away if a blocked app
  appeared.
- Sensitive tools always need approval. With nobody to ask, the answer is no.
- The approval popup shows every parameter, and makes invisible characters visible. An approval counts
  for that one action. Closing the popup, STOP, or 60 seconds without an answer mean no. A click in the
  first moment is ignored, in case the popup appeared under your mouse.
- Password fields are never typed into, and their contents are removed from the screen list.
- No raw shell tool. Everything sent to the phone's shell is quoted in one tested function.
- Files only move between the transfer folder and `/sdcard`, never `/sdcard/Android`, and never
  overwrite anything.
- The log records lengths instead of typed text and messages, and never records results. It does
  keep phone numbers, file names and app names.
- The PhonePilot app itself is on the block list, so an AI cannot pair, unpair or lift STOP there. The
  only thing it can do while that app is open is press Home to leave it.
- No telemetry and no cloud server. Anything a tool returns does go to your AI client, and from there
  to its provider.

## Updates

- Both apps ask GitHub for the latest release of PhonePilot, at most once a day. GitHub sees your
  internet address, but PhonePilot sends nothing about you, your phone or your PC. You can turn this off.
- Nothing is downloaded or installed until you press **Update**.
- The file must belong to that release, and its size and SHA-256 must match what GitHub lists. Otherwise
  it is deleted and never opened.
- On the phone, Android also asks you every time, and refuses an app signed with another key. The PC has
  no such second check, because the installer is not code signed. Someone who takes over the GitHub
  account could publish a harmful PC update.

## The desktop app

- Its pages run in a sandbox, without access to files or programs. They can only use a short list of
  calls, which the main process checks. They cannot open web pages themselves or load anything from the internet.
- Only the popup can approve an action. The main window cannot.
- It changes the settings of an AI app only when you press **Connect** or **Disconnect**, and only its own
  entry there.
- MCP clients cannot approve actions, change permissions or start mirroring.
- It is always visible in the taskbar corner while it runs.
- Mirroring shows the whole phone, including blocked apps, and what you do there is not in the log.
  It is scrcpy with adb, so it does not use the app's encrypted connection. Copied text is not shared
  automatically.

## The connection to the Android app

- The phone always connects to the PC, with TLS 1.3 and a certificate on both sides. The phone only
  accepts the exact PC certificate from the QR code. The PC only accepts paired phones.
- The QR code holds a secret that works once and expires after two minutes. Anyone who sees it in that
  time could pair their own phone. They could not control yours.
- The phone's key is made in Android Keystore and cannot be copied out. The PC's key is protected with
  Windows DPAPI. Each pairing uses a new phone key.
- The USB port listens on 127.0.0.1 only. The Wi-Fi port (47823) is open to your network, but answers
  nothing without a paired certificate, or a pairing that you just started.
- Bluetooth uses the same TLS 1.3, certificates and checks as Wi-Fi, inside the Bluetooth connection. It
  does not rely on Bluetooth's own encryption, although Windows requires that too.
- The Bluetooth helper only carries encrypted bytes. It has no keys and cannot read or change messages.
  Only devices that you paired in Windows can reach it, and they still need a paired certificate.
- STOP on the phone and STOP on the PC are separate. Each blocks everything, and each can only be
  lifted where it was pressed. Core never uses adb to get around STOP on the phone.
- The phone checks STOP, file paths and password fields itself, and does not rely on the PC for them.

## What it cannot protect against

- **Programs running as you.** Any program with your Windows account can use adb directly, read
  the tokens, or click in the approval popup. If your AI client can also run commands on the PC, it could bypass PhonePilot. Do not
  approve `adb` commands or changes to `.phonepilot` there.
- **A changed installer.** The Windows installer is not code signed, so Windows cannot tell who made
  it. Only use one that you built or trust. This is also true for updates. The Android app is signed, and only accepts updates with the
  same key.
- **USB debugging is powerful.** Turn it off when you do not need it.
- **Actions done by tapping.** Approval covers the sensitive tools. An AI that can tap can also press
  Send in a messaging app. Block such apps, or set `tap` to `deny`, if that matters to you.
- **Timing.** An app can come to the front in the moment between the check and the action. An action
  that was already sent cannot be taken back, and after STOP the phone may finish a gesture that it
  has already received.
- **What a screenshot shows.** It can include a notification banner, a floating window, or a password
  that you chose to reveal.
- **Unmarked passwords.** Fields are recognised by how the app marks them, or by their name. A PIN pad
  that an app draws itself looks like ordinary buttons. Block such apps.
- **Unknown apps.** The default block list is a starting point, not a guarantee.

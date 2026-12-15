# Troubleshooting

Start with **Phones** > **Connection details** on the PC. It says which kinds of connection are on, and
why one is not.

## Installing

| Problem                                             | What to do                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| "Windows protected your PC"                         | The installer is not signed with a paid certificate. If you trust the file, choose **More info** > **Run anyway**.                   |
| "App not installed" on the phone                    | The phone has PhonePilot signed with another key, such as a test build. Uninstall that first. This removes its pairing.              |
| "Restricted setting"                                | App info > three dots > **Allow restricted settings**, then turn on Phone control again.                                             |
| Phone control cannot be turned on                   | Samsung's **Auto Blocker** can prevent this and the installation. Look for it in the phone's settings under Security.                |
| "PhonePilot could not start ... already be running" | Quit the other one from the taskbar corner, or stop `pnpm core start`. If another program uses the port, change it in `config.json`. |

## Connecting

**The phone does not pair or connect over Wi-Fi**

1. Check that both are on the same network. Guest networks often keep devices apart.
2. In Windows Settings > Network & internet, set the network to **Private**.
3. In Windows Security > Firewall > _Allow an app through firewall_, check that PhonePilot is allowed on
   private networks.
4. Turn off a VPN on either side to test.
5. If the PC got a new address, connect once by USB or pair again. The phone remembers the old one.

**The phone is not found over USB**

1. Use a data cable. Some cables only charge.
2. Unlock the phone and accept the USB debugging question.
3. Turn USB debugging off and on, and connect the cable again.

**No Bluetooth connection**

1. Pair the phone and PC in Windows Settings > Bluetooth & devices.
2. In the phone app, open **Set up** and allow **Bluetooth**.
3. Connect once by USB or Wi-Fi, or pair PhonePilot again, so the phone learns the PC's address.

**The connection keeps dropping**

Phones close background apps to save battery. Allow **Stay connected** in Set up, and check the phone's
own battery settings. After you force-stop the app, Android also turns off Phone control: turn it on
again in Set up.

**The phone stays listed as not connected after you removed the app**

Press **Unpair** on the PC.

## Error messages from tools

| Message                      | What to do                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `core_unavailable`           | Start PhonePilot on the PC.                                                                    |
| `no_device`                  | No phone is connected. See above.                                                              |
| `device_not_ready`           | Unlock the phone and accept the debugging question.                                            |
| `stopped`                    | STOP is active. Lift it where it was pressed: on the PC or in the phone app.                   |
| `approval_denied`            | You pressed Deny, or nobody answered within 60 seconds.                                        |
| `permission_denied`          | The tool is set to **Never** under Permissions.                                                |
| `app_blocked`                | The app on the phone's screen is blocked. Switch to another app, or change the list.           |
| `foreground_unknown`         | The screen may be off. Use `press_key wake`.                                                   |
| `screen_unavailable`         | Unlock the phone or close the notification shade.                                              |
| `outcome_unknown`            | The connection broke during the action. It may have happened: look at the phone first.         |
| `unsupported`                | This phone or connection cannot do it. The message says what is needed.                        |
| `action_failed` on every tap | Without the phone app, Xiaomi, Oppo and similar also need _USB debugging (Security settings)_. |

## Mirroring

- It needs USB debugging or wireless debugging. It does not work over Bluetooth.
- A black picture usually means that the app on the screen forbids screenshots.
- STOP closes it. You can open it again afterwards.

## The AI client does not show PhonePilot

1. Close the AI client completely, also in the taskbar corner, and open it again.
2. Open **Connect an AI**. If it says **Connected to another copy of PhonePilot**, press
   **Connect to this copy**. This happens when PhonePilot moved to another folder.
3. If it says **Cannot be connected automatically**, the settings of that client contain comments or a
   mistake. PhonePilot does not touch them then, so add its settings by hand.
4. If you pasted the settings yourself, check that they are valid JSON and that there is only one
   `mcpServers` section.

## Updating does not work

- **"Check your internet connection":** PhonePilot could not reach github.com. A firewall or company
  network may block it.
- **"The download is damaged or was changed":** try again. If it keeps happening, do not install the file
  by hand. Something on your network may be changing downloads.
- **"The new version does not fit this one" on the phone:** you have a test build, which is signed with
  another key. Uninstall it, install the new `.apk` and pair again.
- You can always download the [installer](https://github.com/axcel-blade/PhonePilot-Desktop/releases/latest)
  and the [`.apk`](https://github.com/axcel-blade/PhonePilot-Mobile/releases/latest) yourself.

## Start over

Quit PhonePilot and delete `%USERPROFILE%\.phonepilot`. This removes all pairings, settings, the log and
transferred files, and cannot be undone. On the phone, unpair, then pair again.

# The WorkPulse desktop agent

The agent is a small tray app that runs on each employee's computer. It records working and idle time, the app and website in front, and screenshots, then uploads them to your WorkPulse server. This page is for whoever installs it on office computers.

## Get the installers

On GitHub, open **Actions → Release → Run workflow**, or push a tag such as `v1.0.0`. The workflow builds:

| Platform | File |
|---|---|
| Windows 10/11 (64-bit) | `WorkPulse-Setup-x.y.z.exe` |
| macOS (Apple Silicon) | `WorkPulse-x.y.z-mac-arm64.dmg` |
| macOS (Intel) | `WorkPulse-x.y.z-mac-x64.dmg` |
| Linux | `WorkPulse-x.y.z-linux-x86_64.AppImage` or `…-linux-amd64.deb` |

A tag run attaches them to a GitHub Release. A manual run keeps them as downloadable workflow artifacts. Copy them into your server's `DATA_DIR/downloads` folder so they appear on the dashboard's **Install agent** page and so running agents can update themselves (see [deployment.md](deployment.md#hosting-agent-installers-and-auto-update)).

**Code signing.** Unsigned builds work, but Windows SmartScreen shows "Windows protected your PC" (choose *More info → Run anyway*), and macOS blocks the app until it is allowed under *System Settings → Privacy & Security*. To sign, add these repository secrets before running the Release workflow: `CSC_LINK` and `CSC_KEY_PASSWORD` (a base64 `.p12` code-signing certificate), and for macOS notarisation also `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`.

## Install

### Windows

Run `WorkPulse-Setup-x.y.z.exe`. It installs for all users (administrator rights needed), adds Start menu and desktop shortcuts, and opens WorkPulse at the end.

Silent install, for many PCs at once (Intune, Group Policy, PDQ or a script run as administrator):

```bat
WorkPulse-Setup-1.0.0.exe /S
```

### macOS

Open the `.dmg` for the Mac's chip (Apple menu → About This Mac) and drag WorkPulse to Applications. Open it once. It lives in the menu bar, not the Dock. Then grant the permissions below.

### Linux

The AppImage runs on most distributions: `chmod +x WorkPulse-*.AppImage` and open it. Or install the `.deb` with `sudo apt install ./WorkPulse-*.deb`. Use an X11 session: under Wayland, Linux does not let apps see which window is in front, so app and website tracking and screenshots may not work.

## First run

1. Enter the **server address** (for example `https://workpulse.findeependence.com`) and the employee's email and password. Create employees first under **Employees & teams** in the dashboard.
2. The employee reads the monitoring notice, which lists exactly what is recorded under your settings, and selects **I understand, continue**.
3. The window closes to the tray. From now on WorkPulse starts at login and begins tracking automatically, if *Start tracking automatically* is on in Settings.

### Pre-set the server address

So employees only type their email and password, set the address in advance in one of two ways:

- **In the build:** put it in `agent/config.json` before running the Release workflow.

  ```json
  { "serverUrl": "https://workpulse.findeependence.com" }
  ```

- **Per computer:** set the environment variable `WORKPULSE_SERVER_URL` (for example a system environment variable pushed by Group Policy).

Either one only fills the field the first time. The address the employee signs in with is what the agent keeps using.

## macOS permissions

macOS asks the user to allow each of these once, under **System Settings → Privacy & Security**:

| Permission | Needed for | Without it |
|---|---|---|
| **Screen Recording** | Screenshots | Screenshots are blank or skipped. Time tracking still works. |
| **Accessibility** | Window titles, and keyboard and mouse counts | Apps are still recorded but titles may be missing. Activity is measured from the system idle timer instead, so time and idle stay accurate. |
| **Automation** (per browser) | The website in Safari, Chrome, Edge, Brave, Arc, Vivaldi, Opera or Chromium | Browsers are recorded as the app only, with no website. |

After switching on Screen Recording, quit WorkPulse from the menu bar and open it again. With a device management tool (Jamf, Kandji, Intune) you can grant these through a PPPC profile for the bundle ID `com.findeependence.workpulse` instead.

## Everyday use

The tray icon (menu bar on macOS) shows whether tracking is on. Its menu has:

- **Open WorkPulse**: today's worked and idle time and the current status.
- **Start tracking** / **Stop tracking**: employees can stop only if *Employees can stop tracking* is on in Settings. Stopped time is never counted and shows in the employee's sessions.
- **Open dashboard**: opens the server in the browser, where employees see their own day, attendance and leave.
- **Quit**: stops tracking. The session ends as "Agent closed" and the person shows as offline, so the gap is visible.

Tracking pauses by itself when the screen locks or the computer sleeps, and resumes on unlock or wake. If you sign out on a shared PC, the agent stops tracking and the next person signs in with their own account.

## Offline and restarts

Data goes into a queue on disk before it is uploaded. If the network or the server is down, the agent keeps tracking and uploads everything once it is back, in order and without duplicates. The queue survives restarts and shutdowns. Today's totals in the agent window are kept across restarts too.

## Updates

The agent checks your server's `downloads` folder for a newer version a minute after start and then every six hours. It downloads in the background and installs the next time the agent restarts (usually at the next sign-in or reboot). Nothing has to be done on each PC: copy the new release files into `DATA_DIR/downloads`.

## Where things are stored

| | Windows | macOS | Linux |
|---|---|---|---|
| Settings, queue, logs | `%APPDATA%\FinDeependence WorkPulse` | `~/Library/Application Support/FinDeependence WorkPulse` | `~/.config/FinDeependence WorkPulse` |

The sign-in token is encrypted with the operating system's key store (Windows data protection, the macOS Keychain, or the Linux Secret Service where one is running). The log is `logs/agent.log` in that folder and rotates at 5 MB. It never contains screenshots, window titles or passwords.

## Troubleshooting

| Problem | What to check |
|---|---|
| "Cannot reach the server" or "Server did not respond" at sign-in | The address is correct and opens in a browser on that PC, including `https://`. A company proxy or firewall allows it. |
| "Wrong email or password" | Reset the password in **Employees & teams**. |
| "This account is disabled" | Re-enable the employee in **Employees & teams**. |
| Signed in but never tracking | *Track this person* must be on for them in **Employees & teams**; when it is off the agent signs in but records nothing. |
| Person shows offline but says they are working | They quit the agent, or the PC cannot reach the server. Open WorkPulse from the tray: it shows "All data uploaded" with the time, or how many items are waiting to upload. Data is not lost, it uploads when the connection returns. |
| macOS says WorkPulse "is damaged" or "cannot be opened" | The build is not signed. Sign it (see *Code signing* above), or on that Mac run `xattr -cr "/Applications/FinDeependence WorkPulse.app"` once in Terminal, then open it again. |
| No screenshots from a Mac | Screen Recording permission (above), then quit and reopen WorkPulse. |
| No websites, only browser names | macOS: Automation permission for that browser. All platforms: *Record websites* must be on in Settings. Websites are read from the address bar of the browser in front. |
| Time looks wrong on one PC | The **Devices** tab in Employees & teams shows each computer's clock difference. Differences over 30 seconds are corrected automatically, but fix the PC's clock (turn on automatic time). |
| Remove WorkPulse from a computer | Windows: Settings → Apps → FinDeependence WorkPulse → Uninstall. macOS: Quit from the menu bar and delete it from Applications. Then revoke the computer in **Devices**. |

## Development

```bash
cd agent && npm install && npm start
```

`npm test` runs the tracker and queue unit tests. `xvfb-run -a npm run e2e` starts a real server and the real agent, signs in, tracks for a measured time and checks what arrived on the server. Set `WORKPULSE_USER_DATA` to keep a development profile separate from an installed agent.

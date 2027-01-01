# Zeus Native iOS Shell (Free Apple ID / $0 Setup)

This folder builds a lightweight, zero-secret native iOS wrapper for **Zeus for T3** using SwiftUI and `WKWebView`.

## What It Gives You

- **Instant UI updates without rebuilding the `.ipa`:** The app loads your live Zeus web UI over Tailscale HTTPS inside a persistent `WKWebView`.
- **1-tap `zeus://` deep links:** Tapping a Bark notification jumps straight to the right question card, session, or chat inside Zeus (`zeus://open?question=...`, `?session=...`, or `?channel=...`).
- **Local Home Screen icon badge:** Unread counts update on the Zeus app icon using iOS's local `UNUserNotificationCenter.setBadgeCount`, which works on a **free Apple ID** (no $99/year Apple Developer account or APNs entitlement needed). **Note:** Because this uses a local JS bridge without APNs, the icon number only updates while the Zeus app's page is running (it does not update in the background while the app is closed or suspended).
- **Native file downloads:** Non-image chat attachments and photo downloads use `WKDownload` and open the iOS Share / Save to Files sheet, with an error alert if a download fails.
- **Zero private data baked into the `.ipa`:** Your Tailscale URL is never committed or hardcoded. You enter or scan it on first launch, and only the clean server origin is stored in your iPhone's Keychain.
- **Idle audio:** Only a call or the optional mic test activates the native audio session.

## What done means for native calls

- Start from **Talk to Zeus**, lock the phone, and have at least three exchanges with Brian, including a reply that starts while locked.
- Unlock to one responsive call. Interrupt it with Siri or a phone call and verify both directions recover. If iOS refuses to give the mic back while locked, the call waits, and opening Zeus carries it on.
- Check speaker, receiver, Bluetooth and car audio while parked. Disconnect and reconnect Tailscale mid-turn and check for missed or duplicate speech.
- End Call releases the mic and playback. Verify music resumes and idle Zeus leaves AirPlay alone.
- Safari and Home Screen calls continue to use the existing web implementation.

## Definition of Done (Milestone 2 Test Build)

This test build is done when all of the following hold:

1. **Clean cloud Mac build:** GitHub Actions (`Build Unsigned iOS IPA`) compiles and archives `Zeus-unsigned.ipa` with zero errors from a clean branch containing only the iOS shell work and zero private data.
2. **Real error recovery without dropping pairing:** When the server returns an unreachable/error HTTP status (for example `502` when the PC is awake but Zeus is stopped) or fails to connect, the app shows **Can't Reach Zeus** with **Retry** and **Change Server URL** and preserves any unfinished pairing URL until a real `2xx`/`3xx` load succeeds (auth responses `401`/`403` still render without showing the offline screen and also keep the pairing link intact).
3. **Working attachment downloads:** Tapping a non-image chat attachment or image download opens the iOS Share / Save to Files sheet instead of doing nothing, and shows a visible alert if the download fails.
4. **Core shell flows verified on iPhone (manual test checklist):** First-time pairing, chat, opening a `zeus://` deep link, saving a chat attachment, and seeing the error screen when Zeus is unreachable.
5. On a command approval, tap **Open in T3**. Confirm T3 Code opens directly to that thread. If iOS cannot open the app, the same link should open in the Safari sheet.

## Definition of Done (Milestone 3 — Step 1: 2-Minute Locked-Screen Mic Spike)

Step 1 is done when all of the following hold on a real iPhone:

1. **Clearly labelled test entry with zero impact on normal Zeus:** The test is opened only from an explicit test entry (long-press the **Zeus** icon → **Mic Test (2 min)**, open `zeus://mic-test`, or tap **Locked-Screen Mic Test (2 min)** inside **Server URL** settings). Installing this build over the existing app keeps the saved server URL, login session, and normal chat behavior intact, and leaves live Zeus and web call code untouched.
2. **Sustained locked-screen capture + playback for ~2 minutes:** Starting the test while the app is open, then locking the iPhone for ~2 minutes, keeps capturing live non-zero microphone audio continuously (no unexplained capture gaps > 2 s) AND plays periodic test chimes to completion while locked.
3. **Local-only, auto-stopping, clean audio teardown:** Audio stays strictly on the iPhone (nothing recorded to disk, nothing uploaded, no speech sent anywhere). The test stops automatically at 2 minutes, offers an obvious **Stop Test** button at any time, and deactivates `AVAudioSession` with `.notifyOthersOnDeactivation` on stop.
4. **Plain-English in-app result screen:** After stopping (or unlocking after 2 minutes), the app shows a clear **Pass / Incomplete / Fail** summary with total time, time locked, mic seconds captured while locked, seconds of sound heard while locked, chimes played while locked, longest gap, and any interruptions or route changes so the user can read or screenshot it.

### Known Limits (Test Build)

- **Icon badge updates only while running:** Unread badge counts update only while the app's page is open/running.
- **No push notifications from this app yet:** Bark alerts are not live for this native app yet — keep your existing Home Screen Zeus web app until alerts are wired up.
- **Make `blob:` document export:** Make's Export button creates a detached `blob:` anchor and calls `URL.revokeObjectURL()` synchronously right after `click()`. While `WKDownload` is wired for same-origin `blob:` download links (with a failure alert if WebKit rejects it), Make's blob export is not guaranteed to work in `WKWebView` without a future web-side/native export bridge and is treated as a known limit for this build.
- **Native calls:** Grant microphone and speech recognition access. This build requires on-device English recognition. Only the transcript goes to the existing Zeus chat. Wait for Brian to finish before speaking again. Two falling notes mean the call stopped. The native call does not read out session news between turns, as the web call does. The native call screen does not send pending web attachments or use the optional shadow test.

---

## Step 1 — Download `Zeus-unsigned.ipa` from GitHub Actions

No Mac is required. GitHub Actions builds the unsigned `.ipa` automatically on `macos-latest`:

1. Open your repository on GitHub and click the **Actions** tab.
2. Select **Build Unsigned iOS IPA** in the left sidebar.
3. Open the latest successful run (or click **Run workflow** to trigger a fresh build).
4. Under **Artifacts**, download **`Zeus-unsigned-ipa`** and unzip it to get **`Zeus-unsigned.ipa`**.

---

## Step 2 — Install on iPhone with Sideloadly (Recommended on Windows)

Sideloadly signs the `.ipa` with your free Apple ID using **1 of your 3 free active app slots**, with **zero conflict with Tailscale's VPN**.

### One-time Windows prerequisites
1. Install **iTunes (direct Apple installer, NOT the Microsoft Store version)** and **iCloud for Windows (direct Apple installer, NOT the Microsoft Store version)** if you don't already have Apple's USB drivers installed.
2. Download and install **Sideloadly** for Windows from [sideloadly.io](https://sideloadly.io/).
3. Plug your iPhone into your Windows PC via USB and tap **Trust** on the iPhone if prompted.

### Install Zeus
1. Open **Sideloadly** on Windows.
2. Confirm your iPhone appears under **iDevice**.
3. Drag and drop **`Zeus-unsigned.ipa`** onto the IPA box on the left.
4. Enter your free **Apple ID** email.
5. Click **Start** and enter your Apple ID password / 2FA code when prompted.
6. Wait until Sideloadly shows **Done**.

### Trust the app on your iPhone (one-time)
1. On iPhone, open **Settings → General → VPN & Device Management**.
2. Tap your Apple ID under **Developer App**, then tap **Trust**.
3. If iOS prompts about **Developer Mode**, open **Settings → Privacy & Security → Developer Mode**, turn it **On**, and restart your iPhone.

---

## Step 3 — Enable Sideloadly Wi-Fi Auto-Refresh (7-Day Automatic Renewal)

Free Apple ID signatures expire every 7 days. Because your Windows PC stays on at home, Sideloadly can renew Zeus automatically over Wi-Fi without touching Tailscale:

1. With your iPhone still connected via USB once, open **iTunes** (or **Apple Devices**), select your iPhone, and enable **Sync with this iPhone over Wi-Fi** (click **Apply**).
2. In **Sideloadly**, make sure the **Sideloadly Daemon** is running in your Windows system tray (it starts automatically on login by default).
3. Verify your iPhone appears in Sideloadly with the **Wi-Fi** badge after unplugging USB.
4. Check the **Automatic Refresh** option for Zeus in the Sideloadly Daemon tray menu.

From now on, whenever your iPhone is on your home Wi-Fi and your PC is awake, Sideloadly re-signs Zeus automatically before the 7-day window expires.

---

## Step 4 — First Launch & Pairing

1. Make sure **Tailscale** is connected on your iPhone.
2. Open the **Zeus** app on your Home Screen.
3. Either:
   - **Paste** your Zeus Tailscale HTTPS address (for example, `https://your-host.your-tailnet.ts.net`), or
   - Tap **Scan Pairing QR Code** and scan the QR code shown by `npm run pair` or Zeus Settings (this signs you in automatically and saves only the clean server origin in Keychain).
4. When prompted for notification/badge permission, tap **Allow** so Zeus can show unread counts on its Home Screen icon.

> **Tip:** To change your saved server URL later, tap **Change Server URL** on the offline recovery screen or open `zeus://setup` from Safari.

---

## Step 5 — Clean Home Screen Setup with Bark

If you use Zeus's built-in Bark push alerts:

1. Keep **Zeus** as your single icon on the Home Screen.
2. Long-press the **Bark** app icon → **Remove App → Remove from Home Screen** (this hides Bark neatly in the App Library while keeping notifications active).
3. Open **iPhone Settings → Notifications → Bark** and turn **Badges OFF** (leave Alerts and Sounds ON). That way, unread counts appear only on the Zeus icon.
4. Tap your first Bark notification — iOS will ask once whether to allow Bark to open **Zeus** (`zeus://`). Tap **Open**. After that first confirmation, future taps jump straight into the exact question, session, or chat in Zeus.

---

## Optional Fallback: SideStore (For Extended Travel >7 Days Away From Home)

If you travel away from your home PC for more than 7 days and want on-device refreshing over any Wi-Fi, you can sideload the same **`Zeus-unsigned.ipa`** with **SideStore** (uses 1 extra free app slot, leaving 2 of 3 slots).

> **Important Tailscale note:** iOS only allows **one active Device VPN** at a time. Tailscale uses that slot, so SideStore's loopback VPN cannot run at the exact same moment as Tailscale.

To automate SideStore refresh cleanly alongside Tailscale, create a 5-step **iOS Shortcuts Personal Automation** (scheduled overnight, e.g., 3:30 AM, set to **Run Immediately**):

1. **Disconnect Tailscale** *(Tailscale Shortcut action)*
2. **Connect WireGuard** *(your SideStore tunnel profile)*
3. **Wait** `4` seconds
4. **Refresh All Apps** *(SideStore Shortcut action)*
5. **Connect Tailscale** *(reclaims the active VPN slot)*

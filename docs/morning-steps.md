# Good morning — what happened overnight and what's left (2026-12-19)

## Done ✅
- **Fixes, built by subagents** (BUILD RULE: fix → review → fix → review → fix, wave check, 3-reviewer full review). 50 agents, about 4.4M tokens.
  - **Lint:** 166 problems (131 errors) → **0 errors, 0 warnings** (React Compiler rules, all sections).
  - **Bark proxy guard removed**, as you asked. The server now sends to api.day.app directly, and the app no longer shows the "needs a proxy" text.
    The first server attempt missed it; the reviewer flagged that as critical (plus 7 major), and the next fix round removed it properly.
  - **Fixed the error from your iPhone after pairing** ("POP_TO_TOP not handled"), plus 2 navigation warnings (isFocused during render, link redirectTo).
  - **Full review:** 11 findings, all fixed; 1 optional idea rejected with a reason.
  - **I re-checked it myself:**
    - iPhone app: **1,079 / 1,079 tests**, typecheck clean, lint 0/0.
    - Server: **1,201 / 1,201 tests**, typecheck clean. That's one test fewer than before, because the old "proxy required" tests were rewritten.
- **The server now starts on its own when you sign in to Windows** (scheduled task "PC Remote"; it restarts itself if it crashes).
- **Firewall:** rule "PC Remote (Tailscale only)" lets only Tailscale devices reach ports 7420 and 8081.
- **iPhone app BUILT and downloaded: `Downloads\PCRemote.ipa`** (14.9 MB, unsigned, for Sideloadly; checked: iOS SDK 27.1 device build,
  JS bundled inside so no laptop loader is needed, Face ID + Tailscale HTTP allowed, `pcremote://` links work). Built on Expo's cloud Mac in about 5 min. Build `bcfa3513-05b3-4886-9d9d-5dc1e6e2daeb`:
  https://expo.dev/accounts/unknitin/projects/pc-remote/builds/bcfa3513-05b3-4886-9d9d-5dc1e6e2daeb
  (project @unknitin/pc-remote, free plan: 15 iOS builds a month). GitHub is **not needed**, so you can close the GitHub sign-in window.
- **Installed:** GitHub CLI and iTunes (iTunes gives Windows the iPhone USB driver).

## Not done ❌
- **Phone ↔ terminal sync feature:** the internet / Claude's safety check was down from about 01:10 to 02:35, so it couldn't be built before the
  shutdown deadline. The plan is ready in `docs/sync-feature-plan.md` (about 2 h with subagents). Say "build the sync feature".
  Until then, for live sync: start terminal sessions with `claude --remote-control` (or type `/remote-control` in one) and use the official Claude iPhone app.
- **Sideloadly is not installed.** Its official installer isn't digitally signed, and installing it needs your "Yes" click.

## Your steps (about 15 min)
1. **Turn on the laptop and sign in.** Tailscale and PC Remote start by themselves.
2. **The app file is ready:** `Downloads\PCRemote.ipa`.
3. **Install Sideloadly:** run `Downloads\sideloadly-setup\SideloadlySetup64.exe`. Windows SmartScreen will warn → **More info → Run anyway**.
4. **Connect the iPhone with a USB-C cable**, unlock it, and tap **Trust**.
5. **In Sideloadly:** drag in `PCRemote.ipa`, type your **Apple ID**, and click **Start**. A free Apple ID works.
6. **On the iPhone:**
   - **Settings → General → VPN & Device Management** → your Apple ID → **Trust**.
   - **Settings → Privacy & Security → Developer Mode → On.** The phone restarts.
7. **Open PC Remote → Pair** with address `100.82.10.105` and ask me for a **code**. It needs pairing again because it's a new app; Expo Go's login doesn't carry over.
8. **Notifications:** install **Bark** from the App Store, copy its device key, and paste it into PC Remote **Settings → Delivery**.
9. **Tailscale:**
   - At login.tailscale.com → **Machines** → laptop and iPhone → **Disable key expiry**.
   - In the iPhone's Tailscale app → **VPN On Demand → On**.
10. **Every 7 days** (free Apple ID): re-sign the app in Sideloadly. It has an auto-refresh option that works while the laptop is on.

You can still use Expo Go: run `npx expo start --go` in `mobile/` with `REACT_NATIVE_PACKAGER_HOSTNAME=100.82.10.105` and scan the QR.

# Overnight plan (owner asleep, 2026-12-18 ~23:45) — "work on autopilot, shut the PC down when the whole app is done"

1. **Fixes** — workflow run `wf_eda49b95-71e` (lint cleanup, Bark proxy-guard removal, on-device navigation fixes).
   When done, verify: mobile `npx jest --ci`, `npx tsc --noEmit`, `npx expo lint` (0/0), web export + screenshots;
   server `npm test` + `npm run typecheck`. Restart the PC Remote server so the guard removal is live.
2. **Phone ↔ terminal sync feature** — per `docs/sync-feature-plan.md`, BUILD RULE process (Workflow tool), then verify
   and update `docs/api-reference.md`.
3. **iPhone app (.ipa)** — GitHub Actions (`.github/workflows/ios-ipa.yml`, private repo) if `gh auth status` is logged in;
   otherwise the EAS fallback if workable; otherwise leave for the morning.
4. **Autostart** — `npm run autostart:install` in `server/`.
5. **Morning report** — `docs/morning-steps.md` (results with numbers + the owner's remaining steps), delete
   `OneDrive/Pictures/PC-Remote-QR.png`, final report in chat, remove the check-in cron job, then shut down (`shutdown /s /t 120`).

**HARD DEADLINE (owner: "my PC should never be online the whole night"):** a safety `shutdown /s` is scheduled for **04:00**
(set 23:47). To shut down earlier: `shutdown /a` then `shutdown /s /t 120`. Order of work so a deadline never leaves broken code:
- after step 1 is verified: restart server, `autostart:install`, submit the IPA build if a route works (clean upload before step 2),
  snapshot `mobile/src` + `server/src` to `.snap/pre-sync/` before step 2;
- if step 2 is not finished and verified by **03:30**: stop it, restore `.snap/pre-sync/`, re-run tests, then step 5 and shut down.

Status log (newest last):
- 23:45 step 1 running; sync plan written; GitHub not signed in; EAS research agent running.
- 23:47 safety shutdown scheduled for 04:00.
- 23:51 EAS route confirmed (custom build YAML, free plan 15 iOS builds/month, 45-min limit). Wrote mobile/eas.json,
  mobile/.eas/build/unsigned-ipa.yml, mobile/.easignore. After step 1: add `ITSAppUsesNonExemptEncryption: false` to app.json
  ios.infoPlist, `npx eas-cli@latest init --non-interactive --force`, then
  `EAS_NO_VCS=1 npx eas-cli@latest build --platform ios --profile ios-unsigned --non-interactive --no-wait --json`;
  poll `build:view <id> --json` → `.artifacts.applicationArchiveUrl` → curl to Downloads/PCRemote.ipa (not build:download).
- 00:11 internet/DNS dropped briefly → core:fix1 + wave-check failed (ENOTFOUND). Net back; resumed the fix run (task wmaf6scjv, cached 25 agents).
- 01:10 fix run final check passed (app 1079, server 1201, lint 0/0). 01:12–02:36 internet / auto-mode classifier down → no progress.
- 02:37 verified myself (all green). Sync feature skipped (would miss 03:30 cutoff) → plan kept in docs/sync-feature-plan.md.
- 02:38 EAS iOS build submitted: bcfa3513-05b3-4886-9d9d-5dc1e6e2daeb. Stopped server + Expo. autostart:install done.
- 02:45 docs/morning-steps.md written; QR image deleted. Next: wait for the build (until ~03:20 max), then cron delete + shutdown.
- 02:43 EAS build FINISHED → Downloads/PCRemote.ipa (14.9 MB) verified. All planned steps done except the sync feature. Shutting down.

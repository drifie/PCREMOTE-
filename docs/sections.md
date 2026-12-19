# iPhone PC Remote — Sections & Parts

Personal iPhone app to control my Windows PC from anywhere.

## Totals: 6 sections · 25 parts

| # | Section | Parts |
|---|---------|-------|
| 0 | Core (background PC program) | 6 |
| 1 | Claude | 7 |
| 2 | Files | 3 |
| 3 | Media | 2 |
| 4 | PC | 4 |
| 5 | Settings | 3 |
|   | **Total** | **25** |

---

## 0. Core — 6 parts
Runs on the PC in the background. No screen of its own.
1. **Auto-start** — starts by itself when Windows boots
2. **Secure connection** — phone ↔ PC over Tailscale, no open ports
3. **Pairing** — only my phone can connect
4. **Auto-connect** — the app finds and connects to the PC by itself
5. **"PC is on" notification** — sent when the PC boots
6. **Notification sender** — sends all notifications via Bark straight to Apple

## 1. Claude — 7 parts
Screens: Sessions · Chat · New Session · Prompt Library
1. **Session list** — running / waiting for me / done, with folder + last message
2. **Live chat view** — watch output live, reply, stop a session
3. **Approve / deny** — answer Claude's permission requests
4. **New session** — pick any folder, type a prompt, start
5. **Prompt library** — saved prompts, one tap to run; add / edit / delete
6. **Attach from phone** — add photos / screenshots to a prompt
7. **Claude notifications** — "Claude finished", "Claude needs approval"

## 2. Files — 3 parts
Screens: File Browser
1. **File browser** — browse any folder on the PC
2. **Download** — PC → phone
3. **Upload** — files / photos / videos from phone → PC

## 3. Media — 2 parts
Screens: Gallery · Viewer
1. **Gallery** — photos & videos with thumbnails, sorted by date / folder
2. **Video playback** — smooth playback of PC videos on the phone

## 4. PC — 4 parts
Screens: PC Dashboard · Screen Peek
1. **PC status** — online/offline, CPU, GPU, RAM, disk
2. **Screen peek** — live screenshot of the PC screen
3. **Quick actions** — buttons that run my own scripts (lock, sleep, start a server…)
4. **Shared clipboard** — copy on phone, paste on PC and back

## 5. Settings — 3 parts
Screens: Settings
1. **Connected PC** — pair / re-pair, connection status
2. **Face ID lock** — app locks itself, opens with Face ID
3. **Notification settings** — choose which notifications I get

---

## Build order (backend first, then frontend)
Backend is built in 4 waves (A → D) — see [backend-checklist.md](backend-checklist.md).
Frontend (iPhone screens) comes after the backend.

## Decisions so far
- Phone app: React Native (Expo), native feel
- No paid Apple Developer account — build on a cloud Mac (GitHub Actions), install with Sideloadly + free Apple ID (re-sign every 7 days, can be automated)
- Notifications through the free Bark app, sent straight from the PC to Apple
- Remote access: Tailscale. No Cloudflare anywhere; Expo's cloud only through the proxy; the phone app never talks to Expo
- Dropped: remote "Power On PC" (possible later via smart plug + Instant Boot)

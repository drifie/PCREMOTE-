# Backend Checklist — PC Program

Everything the PC program has to do, grouped into **waves**.
All parts inside one wave are independent of each other, so they can be built **together at the same time**.
A wave starts only when the wave before it is done (it needs what that wave built).

## Totals: 6 sections · 24 backend parts · 4 waves — ✅ ALL BUILT (2026-12-18) · 1,202 tests passing

| Wave | Parts | What it is |
|------|-------|------------|
| A | 5 | Foundation — the base everything plugs into |
| B | 8 | Main features on top of the foundation |
| C | 9 | Features that need a Wave B part |
| D | 2 | Final features that need Wave C parts |
| **Total** | **24** | |

(Face ID lock is phone-only, so it's not in the backend list.)

---

## Wave A — Foundation (5 parts: 3 Core + 2 Claude)
- [x] **Core · Secure connection** — the PC server (API + live connection), reachable only over Tailscale
- [x] **Core · Pairing** — only my paired phone gets in; every request checked
- [x] **Core · Notification sender** — sends a notification to my iPhone via Bark → Apple
- [x] **Claude · Session list** — reads all saved Claude Code sessions on the PC (folder, last message, time)
- [x] **Claude · Prompt library** — save / edit / delete / list prompts

## Wave B — Main features (8 parts)
- [x] **Core · Auto-start** — PC program starts by itself when Windows boots — *needs: Secure connection*
- [x] **Core · Auto-connect** — fixed address + "I'm here" check so the app finds the PC by itself — *needs: Secure connection*
- [x] **Claude · New session** — start Claude in any folder with a prompt (Claude Agent SDK) — *needs: Secure connection*
- [x] **PC · PC status** — online, CPU, GPU (nvidia-smi), RAM, disk — *needs: Secure connection*
- [x] **PC · Screen peek** — take a screenshot of the PC screen on request — *needs: Secure connection*
- [x] **PC · Quick actions** — run my own saved scripts on a button press — *needs: Secure connection*
- [x] **PC · Shared clipboard** — read / write the PC clipboard — *needs: Secure connection*
- [x] **Files · File browser** — list any folder (name, size, date, type) — *needs: Secure connection*

## Wave C — Built on Wave B (9 parts)
- [x] **Core · "PC is on" notification** — on boot, notify "PC is online" — *needs: Auto-start, Notification sender*
- [x] **Claude · Live chat view** — stream Claude's output live, send replies, stop a session — *needs: New session*
- [x] **Claude · Approve / deny** — pause on Claude's permission requests, wait for my answer from the phone — *needs: New session*
- [x] **Claude · Attach from phone** — receive photos / screenshots and add them to a prompt — *needs: New session*
- [x] **Files · Download** — send any file PC → phone — *needs: File browser*
- [x] **Files · Upload** — receive files / photos / videos phone → PC — *needs: File browser*
- [x] **Media · Gallery** — find photos & videos, make thumbnails on the GPU — *needs: File browser*
- [x] **Settings · Connected PC** — list paired phones, re-pair, remove a phone — *needs: Pairing*
- [x] **Settings · Notification settings** — save which notifications I want — *needs: Notification sender*

## Wave D — Final (2 parts)
- [x] **Claude · Claude notifications** — "Claude finished" / "Claude needs approval" — *needs: Live chat view, Approve / deny, Notification settings*
- [x] **Media · Video playback** — stream videos smoothly; convert on the GPU (NVENC) if the iPhone can't play the format — *needs: Gallery, Download*

---

## Progress by section

| Section | Parts | Wave A | Wave B | Wave C | Wave D |
|---------|-------|--------|--------|--------|--------|
| Core | 6 | 3 | 2 | 1 | – |
| Claude | 7 | 2 | 1 | 3 | 1 |
| PC | 4 | – | 4 | – | – |
| Files | 3 | – | 1 | 2 | – |
| Media | 2 | – | – | 1 | 1 |
| Settings | 2 | – | – | 2 | – |
| **Total** | **24** | **5** | **8** | **9** | **2** |

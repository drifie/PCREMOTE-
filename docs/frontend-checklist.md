# Frontend Checklist — iPhone app (mobile/)

**✅ ALL BUILT (2026-12-18) · 1,074 tests passing · typecheck clean · web build OK**

Everything the iPhone app has to do, grouped into **waves**.
All parts inside one wave are independent of each other, so they are built **together at the same time** (one agent per section).
A wave starts only when the wave before it is done.
Design: `design/index.html` (approved v2). API: `docs/api-reference.md`. Rules: `docs/frontend-blueprint.md`.

## Totals: 6 sections · 25 parts · 4 waves

| Wave | Parts | What it is |
|------|-------|------------|
| A | 4 | Foundation — design system, API client, navigation, live connection |
| B | 10 | First screens of every section |
| C | 9 | Detail screens and flows on top of Wave B |
| D | 2 | Final Claude flows that need the chat |
| **Total** | **25** | |

---

## Wave A — Foundation (4 parts: Core)
- [x] **Core · Design system** — Glass, buttons, list rows, grouped rows, switch, chips, Live Tether pill, icons (SF Symbols + web fallback), screen scaffolds
- [x] **Core · API client & secure token** — implements `ApiClient` (fetch, auth header, errors, uploads, media URLs), token + PC address in SecureStore, mock mode
- [x] **Core · Navigation shell** — NativeTabs (Claude · Files · Media · PC + detached search/action button), web fallback, settings sheet, root providers
- [x] **Core · Live connection & Tether** — WebSocket `/ws`, auto-reconnect, `EventsContext` + `ConnectionContext`, the Live Tether pill

## Wave B — First screens (10 parts)
- [x] **Core · Welcome & pairing** — Welcome (Apple-style feature rows) → PC address → 6-digit code → paired
- [x] **Core · Face ID lock** — lock on launch / return from background, Face ID via expo-local-authentication
- [x] **Claude · Sessions list** — filters All / Active / Needs you, rows with status dots, live updates
- [x] **Claude · Saved prompts** — list, search, add / edit / delete
- [x] **Files · File browser** — roots, folders, sort, path title menu
- [x] **Media · Gallery** — edge-to-edge grid, All / Photos / Videos, date labels, thumbnails with auth headers
- [x] **PC · Dashboard & status** — screen preview hero, CPU / GPU / RAM / Disk grid, live refresh
- [x] **PC · Quick actions** — action pills, confirm when needed, run + result
- [x] **PC · Shared clipboard** — read PC clipboard, copy to phone, send phone clipboard to PC
- [x] **Settings · Settings sheet** — This PC, Face ID toggle, paired phones (list / remove / new code), version, unpair

## Wave C — Detail screens & flows (9 parts)
- [x] **Core · Notification deep links** — `pcremote://…` URLs from Bark open the right screen
- [x] **Claude · Chat view** — messages (history + live), collapsed tool rows, composer, send, stop
- [x] **Claude · New session** — sheet: folder + recent chips, Notes-style prompt, saved-prompt picker, Start
- [x] **Files · Download & preview** — open / share / save files from the PC
- [x] **Files · Upload** — pick photos/files, upload with progress capsule
- [x] **Media · Viewer & video player** — photo viewer, video with expo-video (direct or HLS), floating glass controls
- [x] **PC · Screen peek** — full-screen live screenshot, zoom, Live · 5s, refresh, save
- [x] **Settings · Notification settings** — master + per-category switches, send test
- [x] **Settings · Delivery (Bark) setup** — Bark server + device key, masked, test

## Wave D — Final Claude flows (2 parts)
- [x] **Claude · Approve / deny** — approval panel replaces the composer: Deny / Allow / Always allow
- [x] **Claude · Attach from phone** — photos/screenshots on new session + chat messages

---

## By section

| Section | Parts | Wave A | Wave B | Wave C | Wave D |
|---------|-------|--------|--------|--------|--------|
| Core | 7 | 4 | 2 | 1 | – |
| Claude | 6 | – | 2 | 2 | 2 |
| Files | 3 | – | 1 | 2 | – |
| Media | 2 | – | 1 | 1 | – |
| PC | 4 | – | 3 | 1 | – |
| Settings | 3 | – | 1 | 2 | – |
| **Total** | **25** | **4** | **10** | **9** | **2** |

# Frontend Blueprint — PC Remote iPhone app (for the build agents)

A personal iPhone app (owner only, sideloaded — no App Store, no paid Apple account) that controls the owner's Windows PC
through the backend in `server/` (already built, 1,202 tests). Read this whole file before writing code.
- Parts and waves: `docs/frontend-checklist.md` · API: `docs/api-reference.md` (+ the route files and their tests in `server/src`)
- **Approved design (match it closely):** `design/index.html` → images in `design/out/`:
  - `v2-00-first-run.jpg` Welcome · Pairing · Face ID lock
  - `v2-01-core-trio-b.jpg` **style reference** — Sessions · Chat with approval · PC dashboard
  - `v2-02-claude-flow-a.jpg` lock-screen notifications · New Session sheet · Saved Prompts
  - `v2-03-files-media.jpg` Files · Media gallery · Video player
  - `v2-04-pc-settings.jpg` Screen Peek · Settings sheet · Notification settings
  - Gemini's screen-by-screen direction: `design/reviews/gemini-review-01.md` §3–4 (light-first parts; ignore Live Activities / lock-screen buttons — not buildable without a paid account).

## Stack (read the versions in `mobile/package.json`; never trust memory)
- **Expo SDK 58**, React Native 0.88, React 19.3, TypeScript 6, **Expo Router 58** (routes in `mobile/src/app/`), path alias `@/` = `mobile/src/`.
- Follow `mobile/AGENTS.md`: before using any Expo/RN API, check the SDK 58 docs (`https://docs.expo.dev/versions/v58.0.0/`, `https://docs.expo.dev/llms.txt`) and the `.d.ts` in `node_modules` — that is the ground truth.
- Installed and allowed: `expo-router` (incl. `expo-router/native-tabs`, `expo-router/ui`), `expo-glass-effect` (iOS 26 Liquid Glass `GlassView`), `expo-blur`, `expo-symbols` (SF Symbols), `@expo/vector-icons` (via expo), `expo-image` (supports `source.headers`), `expo-video`, `expo-secure-store`, `expo-local-authentication`, `expo-image-picker`, `expo-document-picker`, `expo-file-system`, `expo-sharing`, `expo-clipboard`, `expo-haptics`, `expo-device`, `expo-linking`, `expo-constants`, `react-native-reanimated`, `react-native-gesture-handler`, `react-native-safe-area-context`, `react-native-screens`, `@tanstack/react-query`.
- **Never install packages** (`npm install` / `npx expo install`) — parallel installs corrupt `node_modules`, and the app must keep running in **Expo Go** (only Expo's bundled native modules). Never run `expo lint` (it installs ESLint config on first run).
- Tests: `jest-expo` + `@testing-library/react-native` **14 — `render` is async** (`await render(...)`, `await act(...)`). Files `*.test.ts(x)` next to the code.

## Commands (run in `mobile/`)
- Your tests: `npx jest --ci <your folders>` (e.g. `npx jest --ci src/features/claude src/app/session src/app/new`). All: `npm test`.
- Typecheck: `npx tsc --noEmit` — fix errors in YOUR files; others may be mid-edit in parallel.
- **See your screens** (mock mode, iPhone size 402×874 @3x): `node tools/export-web.mjs dist-<section>` then
  `node tools/shoot.mjs --dist=dist-<section> --out=screenshots/<section> claude=sessions session/s1=chat …` (leading `/` optional).
  Then **Read the PNGs and compare them with the design images.** Use your own `dist-<section>` / `screenshots/<section>` — never the shared `dist/`.

## Layout and ownership (edit ONLY what you own)
```
mobile/src/
  shared/      ORCHESTRATOR ONLY — tokens.ts, api.ts (ApiClient/useApi/ApiError), events.ts (useBusEvent/useConnection),
               mock.ts (createMockClient/createMockEvents), mock-registry.ts, prefs.ts (Face ID pref), testing.tsx (renderWithApp)
  core/        CORE — ui/ (design system), api/ (HTTP client, token store, mock wiring), connection/ (WebSocket, tether),
               lock/, pairing/, mocks.ts
  features/<section>/   each section's hooks, components, logic, mocks.ts (claude, files, media, pc, settings)
  app/                  Expo Router routes — owned per section:
    _layout.tsx, index.tsx, welcome.tsx, pair.tsx, +native-intent.tsx, (tabs)/_layout.tsx (+ .web.tsx)   CORE
    (tabs)/claude/**, session/[id].tsx (chat, full screen), new/** (New Session sheet stack)            CLAUDE
    (tabs)/files/**                                                                                       FILES
    (tabs)/media/**, media/[id].tsx (viewer, full screen dark)                                           MEDIA
    (tabs)/pc/**, pc-screen.tsx (Screen Peek, full screen dark)                                          PC
    settings/** (sheet stack)                                                                             SETTINGS
```
- Core also owns `mobile/app.json`, `mobile/tools/**`. Nobody else edits `package.json`, `app.json`, `tsconfig.json`, `shared/`, `mock-registry.ts`.
- You may **import** from Core (`@/core/ui`, `@/core/api`, …) and from other sections' exported modules, but never edit their files.
- Need a shared change? Work around it in your folder and list it under `sharedChangeRequests`.
- Placeholders exist for every route; replace your own.

## Contracts (`src/shared/`)
- `useApi()` → `ApiClient` (`get/post/put/del/upload/media`), throws `ApiError(status, code, message)`. Use **@tanstack/react-query** for all server data. Query keys: `[section, ...]`, e.g. `['claude','sessions']`.
- `useBusEvent(prefix, fn)` — live events from `/ws` (topics in `docs/api-reference.md`): patch or invalidate your queries. `useConnection()` → `{ state, pcName, detail }`.
- `api.media(path, query)` → `{ uri, headers }` for expo-image / expo-video / downloads (auth header included).
- **Mock mode** (`EXPO_PUBLIC_MOCK=1`, used by the web screenshots): Core's client answers from `allMocks`. Every section fills **its own** `mocks.ts` with handlers for its endpoints, using sample content **from the design images** (portfolio-site, invoice-tool, pc-remote, notes-app, scripts; LAPTOP; `npm test`; D:\Projects …). In mock mode `api.media()` returns web paths to bundled samples: `/mock/photos/p*.jpg` (picked by a stable hash of the path), `/mock/screen.jpg` for `/api/pc/screen`, `/mock/video-poster.jpg` for video posters.
- `renderWithApp(ui, { mocks, connection })` — test any screen with mock API + events + react-query, no Core needed.
- `prefs.ts` → `useLockEnabled()` / `getLockEnabled()` / `setLockEnabled()` (Face ID lock on/off, default on).

## iOS design rules (the approved v2 look — use `@/shared/tokens`)
- Light, calm, minimal, **iOS 26 Liquid Glass**. Canvas `#F6F5F1` (warm), white raised surfaces with **no borders**, fills `#ECEBE6`.
- **One accent `#0066FF`**: only the single primary action on a screen, selected tab, links, progress fill. Switches are native **green**. Status dots: green running/online, amber needs you, grey idle.
- **Glass only on floating chrome**: tab bar, circular nav buttons, Live Tether pill, floating capsules (upload progress, player controls, peek bar), approval panel. iOS 26: `GlassView` from expo-glass-effect when `isLiquidGlassAvailable()`, else `BlurView`; on web a CSS `backdrop-filter` equivalent. Over media/dark screens use dark glass.
- SF Pro (system font) via `type` tokens; Large Titles 34 bold; SF Symbols via expo-symbols (monochrome) with a web fallback; **no coloured icon squares** — icon tiles are `fill` coloured, glyphs `text`.
- Plain full-width lists with hairlines for Sessions / Files / Saved Prompts; inset-grouped (radius 22) only in Settings. Generous whitespace, 20pt side margins, content clears the floating tab bar (`layout.tabBarClearance`).
- Top row of tab roots: **Live Tether pill** on the left ("● LAPTOP · 1 running"), circular glass buttons on the right (gear → `/settings`, plus the screen's own action). The design's detached circle beside the tab pill is **not** used — put that action in the top row instead.
- Full-screen detail screens (chat, viewer, screen peek) hide the tab bar; sheets use iOS form sheets with a grabber.
- Real iOS behaviours: pull-to-refresh, swipe-to-delete where natural, haptics on primary actions (`expo-haptics`), skeleton/loading and empty/error states (with retry), keyboard avoidance, safe areas, Dynamic Type-friendly sizes, accessibility labels on icon buttons. Text contrast ≥ 4.5:1 (never lighter than `text3`).

## Safety rules (hard)
- **Never talk to the real PC or any real server** in tests or checks — the backend is not running; use mocks. No network calls except reading docs.
- **Never edit `server/`.** Never edit `ios/`/`android/` (they don't exist — Continuous Native Generation).
- Don't install packages, don't change git/system settings, don't start long-running processes you don't stop (the screenshot tool starts and stops its own server; if you start anything else, kill it by PID).
- Tests mock every side effect (SecureStore, LocalAuthentication, ImagePicker, FileSystem, Sharing, Clipboard, Haptics, WebSocket, timers).

---

# Sections and parts

## Core (`src/core/`, root routes)

### Core · Design system (Wave A)
`@/core/ui` exports: `Screen` (canvas, safe area, tab-bar clearance, optional large title), `TopBar` (Live Tether left, circle buttons right), `LargeTitle`, `Glass` (iOS 26 GlassView → BlurView → web CSS; light/dark), `CircleButton`, `PillButton` (primary/secondary/destructive), `Chip`, `FilterPills`, `SegmentedPill`, `ListRow` (title, subtitle, leading tile/thumb, trailing value/chevron, status dot), `GroupedSection` + `GroupedRow` (+ switch/value/chevron), `Switch` (green), `StatusDot`, `LiveTether`, `Icon` (SF Symbol name → expo-symbols on iOS, mapped @expo/vector-icons fallback on web/Android), `Sheet` helpers, `EmptyState`, `ErrorState` (retry), `SkeletonRows`, `Toast`. Match the design images exactly in spacing, sizes and colours. Tests for each component's props/states. A `ui-gallery` debug route is NOT needed.

### Core · API client & secure token (Wave A)
`src/core/api/`: `createHttpClient({ baseUrl, token })` implementing `ApiClient` — fetch + timeout (AbortController), JSON, `ApiError` from `{error:{code,message}}`, status 0 `network` on failure, 401 → emit "unpaired" so the app returns to pairing; `upload` via XMLHttpRequest + FormData (RN file objects) with progress; `media()` → absolute URL + `Authorization` header. `PcStore` in SecureStore (web: localStorage): `{ baseUrl, token, deviceId, pcName }` with load/save/clear. `ApiProvider` that picks the HTTP client, or in mock mode `createMockClient(allMocks, …)` with the bundled-sample `media()` mapping above. Fill `core/mocks.ts` (health, pair, core/info, core/me).

### Core · Navigation shell (Wave A)
Root `_layout.tsx`: providers (SafeArea, QueryClient, ApiProvider, Connection), splash handling, routing gate (not paired → `/welcome`; paired → tabs), Stack registering: `(tabs)`, `session/[id]` (push, full screen), `new` (formSheet, large detent, grabber), `settings` (formSheet), `media/[id]` and `pc-screen` (fullScreenModal, dark status bar), `welcome`, `pair`. `(tabs)/_layout.tsx`: **NativeTabs** with Claude (`bubble.left`), Files (`folder`), Media (`photo.on.rectangle`), PC (`desktopcomputer`) — iOS 26 gives the floating Liquid Glass pill. `(tabs)/_layout.web.tsx`: `expo-router/ui` Tabs styled as the glass pill from the design (so web screenshots match). `index.tsx` redirects.

### Core · Live connection & Tether (Wave A)
`src/core/connection/`: WebSocket to `/ws?token=` (`ws://` from baseUrl): hello / event / ping-pong, heartbeat, exponential reconnect (1 s → 30 s), reconnect on app foreground, invalidate react-query on reconnect. Provides `EventsContext` + `ConnectionContext` (`state`, `pcName` from `/api/core/info`, `detail`), plus `useSetTetherDetail(text)` for screens to put "1 running" / "up 3h 12m" in the pill. `LiveTether` component (in ui) reads it. Mock mode: online "LAPTOP", mock event source.

### Core · Welcome & pairing (Wave B)
`welcome.tsx` exactly like `v2-00-first-run.jpg` (dimensional app icon, "Your PC, in your pocket.", 3 feature rows, cobalt "Pair with your PC", caption). `pair.tsx`: step 1 PC address (Tailscale MagicDNS name or IP, port 7420 default) → `GET /api/health` → "Found LAPTOP on your Tailscale network"; step 2 six code cells over a hidden number-pad TextInput, auto-submit → `POST /api/pair { code, deviceName }` → save to PcStore → tabs. Errors: unreachable, `invalid_code`, `pairing_locked` (429 + Retry-After countdown), expired.

### Core · Face ID lock (Wave B)
`src/core/lock/`: when `getLockEnabled()` and biometrics are enrolled, lock on cold start and after > 60 s in background. Lock overlay per design: blurred app behind, app icon, "Locked", auto `authenticateAsync` (Face ID shows in the Dynamic Island), one glass "Unlock with Face ID" button; passcode fallback; no biometrics → no lock. Deep links wait until unlocked.

### Core · Notification deep links (Wave C)
Bark opens `pcremote://claude/session/<id>`, `pcremote://pc`, `pcremote://files?path=…` (`app.json` scheme `pcremote`). `+native-intent.tsx` maps them to routes (`/session/<id>`, `/pc`, `/files?path=`), rejects unknown/malicious input, and they wait for pairing/unlock. Tests for every mapping.

## Claude (`src/features/claude/`, `(tabs)/claude/**`, `session/**`, `new/**`)

### Claude · Sessions list (Wave B) — design: Sessions in `v2-01-core-trio-b.jpg`
`(tabs)/claude/index.tsx`: TopBar (Tether "● LAPTOP · N running", gear, "+" → `/new`), Large Title "Sessions", FilterPills All / Active / Needs you (count), plain list: bold project + time, status dot + one-line summary; tap → `/session/<id>`. `GET /api/claude/sessions` + `GET /api/claude/permissions`; live via `claude.session.*`, `claude.permission.*`; pull-to-refresh, pagination, empty state.

### Claude · Saved prompts (Wave B) — design: `v2-02-claude-flow-a.jpg` right
Saved-prompts list with search + add/edit/delete (`/api/claude/prompts`), reusable as a **picker** for New Session (Wave C). Routes: `(tabs)/claude/prompts.tsx` (manage) and the component exported for `new/prompts.tsx`.

### Claude · Chat view (Wave C) — design: Chat in `v2-01-core-trio-b.jpg`
`session/[id].tsx` full screen: glass back + title + status subtitle + glass stop; messages (history + live via `claude.message`), user = neutral bubble, Claude = plain text, tool rows collapsed ("Edited invoice.ts +12 −3 ›") and expandable; composer (field, photo button placeholder for Wave D, send); send `POST …/messages` (resumes old sessions); stop `POST …/stop`; keyboard avoiding; auto-scroll.

### Claude · New session (Wave C) — design: `v2-02-claude-flow-a.jpg` middle
`new/index.tsx` sheet: glass X, "New Session", cobalt round Start (the only start action); Folder row (`new/folder.tsx` picker over `/api/files/list`), recent-folder chips (from sessions), Notes-style prompt field, keyboard accessory bar: Saved prompts (`new/prompts.tsx` picker) · Photo (Wave D) · Folder. Start → `POST /api/claude/sessions` → `/session/<id>`.

### Claude · Approve / deny (Wave D) — design: approval panel in `v2-01-core-trio-b.jpg`
When the session has a pending permission (`/api/claude/permissions` + events), the composer becomes the glass approval panel: amber dot "Allow this command?", mono command, Deny / **Allow** (cobalt), "Always allow …" as a clear tertiary button. `POST /api/claude/permissions/:id`. Haptics. Amber "Needs you" in list/title.

### Claude · Attach from phone (Wave D)
Photo button in composer + New Session: expo-image-picker (multiple) → `POST /api/claude/attachments` with progress → removable thumbnails → `attachmentIds` on start/send.

## Files (`src/features/files/`, `(tabs)/files/**`)

### Files · File browser (Wave B) — design: Files in `v2-03-files-media.jpg`
`(tabs)/files/index.tsx` with optional `path` param: no path → "This PC" (`/api/files/roots`); with path → folder (`/api/files/list`). Large title = folder name with chevron-down menu of parent folders, mono path caption, rows with icon tiles / thumbnails, "…" menu (sort, show hidden, upload — Wave C), search filter, pull-to-refresh, pagination. Folders push the same route with a new `path`.

### Files · Download & preview (Wave C)
Tap a file → `(tabs)/files/file.tsx?path=`: image/video preview (expo-image / expo-video with auth headers), other types: download to cache via expo-file-system (with headers) then Share / open (expo-sharing). Size and date shown.

### Files · Upload (Wave C)
From the "…" menu: Upload photos (image picker, multiple) / Upload files (document picker) → `POST /api/files/upload?dir=&conflict=rename` with progress → floating glass progress capsule "Uploading 3 photos · 62%" above the tab bar (design) → list refresh, `files.uploaded` event.

## Media (`src/features/media/`, `(tabs)/media/**`, `media/[id].tsx`)

### Media · Gallery (Wave B) — design: Media in `v2-03-files-media.jpg`
Edge-to-edge 3-column grid (2pt gaps) below a translucent header: Large Title "Media", SegmentedPill All / Photos / Videos, glass date labels, frosted duration badges; thumbnails via `api.media('/api/media/items/<id>/thumb', { size: 256 })`; infinite scroll; folder filter menu (`/api/media/folders`); indexing progress (`media.index.*`). Tap → `/media/<id>`.

### Media · Viewer & video player (Wave C) — design: Video player in `v2-03-files-media.jpg`
`media/[id].tsx` full screen dark: photos zoomable (`/original`); videos with expo-video from `/play` (read the server route for direct vs HLS) and auth headers, blurred ambient backdrop, floating dark-glass controls (close, title capsule "name · LAPTOP · 4K HEVC", download/share, scrubber + transport pill), swipe between items.

## PC (`src/features/pc/`, `(tabs)/pc/**`, `pc-screen.tsx`)

### PC · Dashboard & status (Wave B) — design: PC in `v2-01-core-trio-b.jpg`
`(tabs)/pc/index.tsx`: TopBar (Tether "● LAPTOP · up 3h 12m", gear), Large Title "PC", 16:9 screen preview hero (`api.media('/api/pc/screen', { maxWidth: 800 })`, refreshed every ~10 s while focused) with "Live · 5s ago" glass chip → tap `/pc-screen`; 4-column grid CPU / GPU / RAM / Disk free from `GET /api/pc/status` (poll while focused + `pc.status`). Hosts the Quick actions and Clipboard sections below.

### PC · Quick actions (Wave B)
Horizontal row of glass pills that bleeds to the screen edges (clearly scrollable), from `GET /api/pc/actions`; `confirm` → native alert; `POST /api/pc/actions/:id/run` → result toast/sheet (exit code + output) or "Started" for background; `pc.action.*` events.

### PC · Shared clipboard (Wave B)
One white row: clipboard icon + mono PC clipboard text (`GET /api/pc/clipboard`, `pc.clipboard.changed`), buttons: copy to phone (expo-clipboard) and send phone clipboard to PC (`PUT /api/pc/clipboard`). Toasts.

### PC · Screen peek (Wave C) — design: Screen Peek in `v2-04-pc-settings.jpg`
`pc-screen.tsx` full screen dark: zoomable live screenshot (refresh every 5 s with cache-busting, pause when not focused), top dark-glass chips (back, "● Live · 5s ago", zoom "1.6×"), bottom dark-glass bar: Refresh · Live · 5s toggle pill · Save (download → share).

## Settings (`src/features/settings/`, `settings/**`)

### Settings · Settings sheet (Wave B) — design: Settings in `v2-04-pc-settings.jpg`
`settings/index.tsx` sheet: glass close; groups This PC (name, "● Online via Tailscale" → `settings/pc.tsx` details from `/api/core/info`), Security (Face ID Lock switch via `useLockEnabled()`, Paired phones → `settings/devices.tsx`: list with current marked, remove, "Pair another phone" → big one-time code from `POST /api/settings/pairing-code`), Notifications row (→ Wave C screen), Advanced "Connection & delivery" (→ Wave C), About Version, red "Unpair this phone" (confirm → `DELETE` own device + clear PcStore → `/welcome`).

### Settings · Notification settings (Wave C) — design: Notifications in `v2-04-pc-settings.jpg`
`settings/notifications.tsx`: Allow notifications, Send me (PC is on / Claude finished / Claude needs you — green switches), footer, Delivery row → delivery screen, "Send test notification" (cobalt text) → `POST /api/settings/notifications/test` → toast with result/reason. `GET/PUT /api/settings/notifications`.

### Settings · Delivery (Bark) setup (Wave C)
`settings/delivery.tsx`: Bark server URL + device key (masked when shown, secure entry), short help ("Install Bark, copy your key"), save `PUT /api/settings/bark`, test button.

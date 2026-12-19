# Backend Blueprint — PC Remote (for the build agents)

The PC program behind a personal iPhone app that controls the owner's Windows laptop from anywhere.
Read this whole file before writing code. The parts list and waves are in `docs/backend-checklist.md`.

## Machine facts
- Windows 11, Lenovo LOQ 15IRX9, NVIDIA RTX 4050 Laptop (6 GB), Node 24, npm 11, TypeScript 7.
- Home folder has a space: `C:\Users\Nitin Kumar` — quote every path, never build shell strings from paths.
- `ffmpeg` / `ffprobe` on PATH (8.1, has `-hwaccel cuda`, `h264_nvenc`, `hevc_nvenc`). `nvidia-smi` on PATH.
- Tailscale is installed but currently logged out (`tailscale ip -4` fails) — code must cope with that.

## Stack and how to run
- `server/` — Node 24 runs `.ts` files directly (type stripping). **Erasable TypeScript only**: no `enum`, no `namespace`, no constructor parameter properties. Relative imports end in `.ts`. ESM.
- HTTP + WebSocket: **Fastify 5**, `@fastify/websocket`, `@fastify/multipart`. Claude: `@anthropic-ai/claude-agent-sdk` (read its `.d.ts` in `node_modules` — that is the ground truth for its API).
- Tests: built-in `node:test` + `node:assert/strict`, files named `*.test.ts` next to the code. HTTP tests use `app.inject()` (no real port). If you truly need a listener use `127.0.0.1` port `0`.
- Commands (run in `server/`):
  - `npm test` — every test. Your own folder only: `node --test "src/modules/<section>/**/*.test.ts"` (Core: `"src/core/**/*.test.ts"`).
  - `npm run typecheck` — `tsc --noEmit` over everything. Other agents may be mid-edit in parallel: fix errors in **your** files; ignore errors in folders you don't own.
- Installed packages are all you get. **Never run `npm install`** (parallel installs corrupt `node_modules`) — use Node built-ins.

## Layout and ownership
```
server/src/
  main.ts                 Core — boots everything
  core/                   Core — server, auth/pairing, notifier, websocket, autostart, Tailscale
  shared/                 ORCHESTRATOR ONLY — contracts every section uses (read, never edit)
    types.ts              SectionModule, ModuleContext, Notifier, DeviceRegistry, NotificationPrefs, BarkSettings, STORES
    config.ts             AppConfig, QuickAction, loadConfig()
    store.ts              JsonStore — atomic JSON file per collection, serialized update()
    bus.ts                EventBus — publish(topic, data) / subscribe(prefix, fn)
    testing.ts            makeTestContext(), makeTestApp(module) — fake ctx, recording notifier, temp data dir
  modules/
    registry.ts           ORCHESTRATOR ONLY — lists all 5 section modules
    claude/ pc/ files/ media/ settings/   one folder per section; index.ts default-exports a SectionModule
```
- **Edit only what your section owns.** Core owns `src/core/**` and `src/main.ts`, and may add `"scripts"` entries to `server/package.json` (nothing else in it). Every other section owns only `src/modules/<section>/**`.
- You may **import** exported functions from another section (e.g. media using files' range-streaming helper) but never edit their files.
- If a change to `shared/` seems necessary: work around it inside your folder and list it under `sharedChangeRequests` in your result.

## The module contract (`shared/types.ts`)
- Each section default-exports `{ name, register(app, ctx), stop?() }`. Core mounts it with `app.register(scope => mod.register(scope, ctx), { prefix: '/api/<name>' })`, behind auth. Define routes relative: `app.get('/sessions', …)` → `GET /api/claude/sessions`.
- `ctx.config` (AppConfig), `ctx.bus` (EventBus), `ctx.notifier`, `ctx.devices`, `ctx.store(name, fallback)`, `ctx.log`.
- Store names are section-prefixed: `claude.prompts`, `core.devices`, `media.index`. Cross-section stores are in `STORES`.
- `request.device` = the paired phone (set by Core's auth hook).
- `stop()` must kill every child process / watcher / timer the section started.
- Test a section without Core: `const t = await makeTestApp(myModule, { ...configOverrides })` → `t.app.inject(...)`, `t.sent` (notifications), `t.events` (bus), `t.cleanup()`.

## API conventions (the iPhone app is built against these)
- JSON in/out, camelCase, ISO-8601 UTC timestamps, ids from `crypto.randomUUID()` unless noted.
- Errors: proper HTTP status + `{ "error": { "code": "not_found", "message": "Session not found" } }`. Codes are snake_case. Never leak stack traces.
- Validate bodies/params with Fastify JSON schemas. Lists: `?limit=&cursor=` → `{ "items": [...], "nextCursor": string | null }`.
- Auth: `Authorization: Bearer <token>` on everything except `GET /api/health` and `POST /api/pair`. WebSocket: `GET /ws?token=<token>`.
- Live updates: sections `ctx.bus.publish('<section>.<thing>', data)`; Core forwards **every** bus event to connected phones as `{ "type": "event", "topic", "data", "at" }`.
- Notification tap URLs use the scheme `pcremote://` — `pcremote://claude/session/<id>`, `pcremote://pc`, `pcremote://files?path=…`.

## Safety rules for every agent (hard)
- **No system changes.** Don't register startup tasks, change power/network/Tailscale/registry settings, lock/sleep/shut down the PC, or install anything. Code that does these things is written and tested with the real call **mocked** — never executed.
- **No real side effects in tests:** no real notifications (mock `fetch`), no real Claude sessions (inject a fake SDK `query`), no writes to the real clipboard (mock the backend), no touching real user files (temp dirs only). Reading is fine: `~/.claude/projects` transcripts may be read, never written.
- Child processes: `spawn`/`execFile` with an args array, **no shell**, `windowsHide: true`. PowerShell: `powershell.exe -NoProfile -NonInteractive -Command …` with data passed via stdin or env, not string-interpolated. Always time out and kill.
- Anything you start in a manual check (server, ffmpeg…), you stop by its PID before you finish.
- **GPU first** for heavy media work: ffmpeg decode `-hwaccel cuda`, encode `h264_nvenc`/`hevc_nvenc`. Detect failure and fall back to CPU, and report which device was used in the API response or logs.
- Network: only `127.0.0.1` and the Tailscale IP. Never `0.0.0.0`.

---

# Sections and parts

## Core (`src/core/`, `src/main.ts`)

### Core · Secure connection (Wave A)
- `src/core/app.ts`: `buildApp(deps)` → Fastify instance with: auth hook, `/api/health`, `/api/pair`, `/ws`, every module from `modules/registry.ts` mounted under `/api/<name>`. Injectable deps (config, modules list, notifier, clock) so tests can build it with fake modules.
- `src/main.ts`: `loadConfig()` → buildApp → listen on `127.0.0.1:<port>` **and** the Tailscale IPv4 (`tailscale ip -4`, read-only; if it fails, localhost only + a clear warning). Never `0.0.0.0`. Graceful shutdown on SIGINT/SIGTERM: stop modules, close sockets.
- `/ws`: authenticated by `?token=`; on connect send `{ type: 'hello', serverVersion }`; forward every bus event; answer `{type:'ping'}` with `{type:'pong'}`; drop dead sockets (heartbeat).
- `GET /api/health` (public): `{ app: 'pc-remote', version, hostname, startedAt }` — nothing secret.
- Plain HTTP is fine: Tailscale (WireGuard) encrypts the link.

### Core · Pairing (Wave A)
- One-time 6-digit code, valid 5 minutes, created by `npm run pair` (CLI prints it) and by `DeviceRegistry.createPairingCode()`. Codes live in store `core.pairing` so the CLI process and the server share them.
- `POST /api/pair { code, deviceName }` → `{ token, device }`. Token = 32 random bytes base64url; store **only its SHA-256 hash** in `core.devices`. Compare in constant time.
- Brute-force guard: max 5 wrong codes per 15 minutes, then pairing locked until it expires.
- Auth hook on everything else: valid token → `request.device`; `lastSeenAt` updated at most once a minute. Revoked token → 401 immediately.
- Implements `DeviceRegistry` (list / revoke / createPairingCode) for `ctx.devices`.

### Core · Notification sender (Wave A)
- Implements `Notifier` with **Bark**: `POST {server}/push` JSON `{ device_key, title, body, url, group }` (approval requests: `level: "timeSensitive"`). Server/key from store `settings.bark` (`BarkSettings`) if non-empty, else `config.barkServer` / `config.barkDeviceKey`; none → `{ sent:false, reason:'not_configured' }`.
- Respects `NotificationPrefs` in store `settings.notifications` (default `DEFAULT_NOTIFICATION_PREFS`): master switch + per-category.
- 10 s timeout, one retry on network error, **never throws**. `fetch` injectable for tests.

### Core · Auto-start (Wave B)
- Start the PC program automatically at Windows logon, hidden (no console window), restart on crash. Windows Task Scheduler task for the current user (at logon, highest privileges NOT needed).
- `npm run autostart:install` / `autostart:uninstall` / `autostart:status` scripts. **Write and unit-test the generated task definition/command — do NOT run install.** The owner runs it later.
- Log to a rotating file in the data dir (the hidden process has no console).

### Core · Auto-connect (Wave B)
- The phone remembers the PC's Tailscale name/IP and reconnects by itself; the backend makes that reliable:
- `GET /api/health` adds `{ tailscale: { ip, dnsName } | null }` (from `tailscale status --json`, read-only).
- If Tailscale was down at startup, re-check every 30 s and start listening on its IP when it appears (and publish `core.network.changed`).
- `GET /api/core/info` (auth): addresses, port, version, uptime — what the phone stores for reconnecting.

### Core · "PC is on" notification (Wave C)
- After the server is listening, send `{ category: 'pc_online', title: 'PC is on', body: '<hostname> is online', url: 'pcremote://pc' }` — **once per Windows boot**, not on every server restart: compare the OS boot time (now − `os.uptime()`) with the last notified boot stored in `core.state`. Also publish `core.pc_online`.

## Claude (`src/modules/claude/`)

### Claude · Session list (Wave A)
- Reads Claude Code's saved sessions under `ctx.config.claudeProjectsDir`: `<encoded-folder>/<sessionId>.jsonl`, one JSON object per line (types include `user`, `assistant`, `summary`, `system`; fields like `cwd`, `sessionId`, `timestamp`, `message`, `isSidechain`). Inspect real files to learn the format — **read-only**, they can be many MB: stream lines, cache per file by mtime+size.
- `GET /sessions?limit&cursor&q` → items `{ id, cwd, project (folder name), title (first real user prompt, ≤120 chars), lastMessage (≤200 chars), updatedAt, status }`, newest first. `status` is `'idle'` for history; live sessions (Wave B+) overlay `running | waiting_approval | idle | done | error | stopped`.
- `GET /sessions/:id/messages?limit&before` → normalized messages `{ id, role: 'user'|'assistant'|'tool'|'system', text, toolName?, toolInput? (short summary), at }`, oldest→newest, paginated from the end. Skip sidechain/meta noise.
- Structure it as a `SessionIndex` that the live manager (Wave B) can overlay.

### Claude · Prompt library (Wave A)
- Store `claude.prompts`: `{ id, title, text, cwd?, createdAt, updatedAt, lastUsedAt? }`.
- `GET /prompts`, `POST /prompts`, `PUT /prompts/:id`, `DELETE /prompts/:id`. Title 1–120 chars, text 1–50 000 chars. Sorted by lastUsedAt/updatedAt.

### Claude · New session (Wave B)
- `SessionManager` running the Agent SDK `query()` in **streaming-input mode** (an async queue of user messages) so later replies and images can be pushed into the same session.
- Options: `cwd`, `settingSources: ['user','project','local']` and the `claude_code` system-prompt preset so it behaves like the owner's normal Claude Code (CLAUDE.md, permissions). `canUseTool` delegates to a pluggable `PermissionBroker` (Wave B default: deny with "approval from phone not ready yet"; Wave C replaces it).
- `POST /sessions { cwd, prompt, promptId? }` → validates `cwd` is an existing directory, starts, returns the **SDK session id** (from the init message) so it matches the history list. Marks the prompt's `lastUsedAt` when `promptId` given. Max 5 live sessions.
- Publishes `claude.session.started`, `claude.session.status {id,status}`, `claude.message {sessionId, message}` (same normalized shape as history), `claude.session.finished {id, result, durationMs, costUsd?}`.
- Inject the SDK `query` function — tests use a fake; **never start a real Claude session**.

### Claude · Live chat view (Wave C)
- `GET /sessions/:id/messages` merges history + live messages.
- `POST /sessions/:id/messages { text, attachmentIds? }` → pushes into a live session; if the session isn't live (old/terminal session) → resume it with the SDK `resume` option in its original `cwd`.
- `POST /sessions/:id/stop` → interrupt; status `stopped`.

### Claude · Approve / deny (Wave C)
- `PermissionBroker` used by `canUseTool`: creates a pending request `{ id, sessionId, toolName, summary, input (trimmed), createdAt }`, publishes `claude.permission.requested`, sets status `waiting_approval`, waits for the phone.
- `GET /permissions` (pending), `POST /permissions/:id { decision: 'allow'|'deny', message?, always? }` (`always` → return the SDK's suggested permission updates). Abort signal / session stop → resolve as deny and clean up. Publishes `claude.permission.resolved`.

### Claude · Attach from phone (Wave C)
- `POST /attachments` (multipart image) → `{ id }`; stored under the data dir, deleted after 24 h. iPhone photos are often HEIC → convert to JPEG with ffmpeg; downscale to ≤2000 px; ≤5 MB.
- `attachmentIds` on new-session and message requests become image content blocks for the SDK.

### Claude · Claude notifications (Wave D)
- Subscribe to the bus: `claude.permission.requested` → `claude_approval` ("Claude needs approval", "<tool> in <project>"); `claude.session.finished` → `claude_finished` ("Claude finished", short result). URL `pcremote://claude/session/<id>`, group = session id. No duplicates for the same request/session.

## PC (`src/modules/pc/`) — all Wave B

### PC · PC status
- `GET /status` → `{ hostname, os, uptimeSec, cpu: { model, cores, usagePercent }, memory: { totalBytes, usedBytes }, disks: [{ mount, totalBytes, freeBytes }], gpu: { name, utilPercent, memUsedMB, memTotalMB, tempC } | null, battery: { percent, charging } | null }`. CPU % from `os.cpus()` deltas; GPU from `nvidia-smi --query-gpu=… --format=csv,noheader,nounits`; disks via `fs.statfs` on existing drive letters. Each probe fails soft (null), cached ~2 s.

### PC · Screen peek
- `GET /screen?maxWidth=1600&quality=70` → `image/jpeg` of the whole desktop at real resolution (DPI-aware). One capture at a time; locked/asleep screen → `409 screen_unavailable`.

### PC · Quick actions
- From `ctx.config.quickActions` only (defined on the PC in `config.json` — the phone can run them, never create them) plus one built-in: `lock` (lock the PC).
- `GET /actions` (no commands/args exposed beyond name, id, confirm, background), `POST /actions/:id/run` → `{ exitCode, stdout, stderr, durationMs }` (output capped 64 KB, `timeoutSec` default 60) or `{ started: true, pid }` for `background`. Publish `pc.action.finished`. Tests mock the spawner — **never actually lock the PC**.

### PC · Shared clipboard
- `GET /clipboard` → `{ text }`; `PUT /clipboard { text }` (≤1 MB). PowerShell `Get-Clipboard -Raw` / `Set-Clipboard`, text via stdin, UTF-8. Backend injectable; tests never touch the real clipboard.

## Files (`src/modules/files/`)

### Files · File browser (Wave B)
- `GET /roots` → existing drives + Desktop/Documents/Downloads/Pictures/Videos shortcuts. `GET /list?path&sort=name|date|size&order&showHidden&cursor&limit` → `{ path, parent, items: [{ name, path, type: 'dir'|'file', size, modifiedAt, ext }], nextCursor }`. `GET /stat?path`.
- Absolute Windows paths only, normalized; reject `\\?\`, `\\.\`, UNC and relative paths. Unreadable entries are skipped, not fatal. Export the path-validation helper for Download/Upload/Media.

### Files · Download (Wave C)
- `GET /download?path` with HTTP Range (206/416), correct Content-Type, `Content-Disposition` with RFC 5987 filename, streaming. Export a reusable `sendFileWithRange(reply, path)` for Media.

### Files · Upload (Wave C)
- `POST /upload?dir&conflict=rename|overwrite|fail` multipart, streamed to a temp file in the target folder then renamed. Sanitize names (Windows-invalid chars, reserved names like `CON`). Publishes `files.uploaded`.

## Media (`src/modules/media/`)

### Media · Gallery (Wave C)
- Scan `ctx.config.mediaFolders` recursively for photos (jpg jpeg png heic webp gif) and videos (mp4 mov m4v mkv avi webm); id = stable hash of the path; date = capture date via `ffprobe` tags when present, else mtime. Index in store `media.index`, refresh on demand + periodically.
- `GET /items?type=all|photo|video&folder&cursor&limit` (newest first), `GET /folders`, `GET /items/:id/thumb?size=256|512` → JPEG made by ffmpeg — **videos decoded with `-hwaccel cuda`**, CPU fallback logged — cached in the data dir, max 2 ffmpeg at once. `GET /items/:id/original` streams the file (reuse files' Range helper).

### Media · Video playback (Wave D)
- `GET /items/:id/play` → iPhone-native files (mp4/mov/m4v with H.264/HEVC + AAC) stream as-is with Range; anything else → HLS made on the fly by ffmpeg (`-hwaccel cuda`, `h264_nvenc`, AAC), playlist + segments under `/items/:id/hls/…`, cached, ffmpeg killed when idle. Report GPU/CPU in the response.

## Settings (`src/modules/settings/`) — all Wave C

### Settings · Connected PC
- `GET /devices` (marks `current: true` for `request.device`), `DELETE /devices/:id`, `POST /pairing-code` → `ctx.devices.createPairingCode()`.

### Settings · Notification settings
- `GET` / `PUT /notifications` → `NotificationPrefs` in store `STORES.notificationPrefs`. `GET` / `PUT /bark` → `BarkSettings` in `STORES.bark` (deviceKey masked on GET). `POST /notifications/test { category }` → `ctx.notifier.notify(...)` result.

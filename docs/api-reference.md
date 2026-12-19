# PC Remote — API reference (for the iPhone app)

Generated from the real server (`server/scripts/print-routes.ts`) on 2026-12-18. Exact request/response shapes:
read the route file and its `*.test.ts` next to it in `server/src/` — the tests show real payloads.

Base URL: `http://<PC Tailscale IP or MagicDNS name>:7420` (plain HTTP — Tailscale encrypts). Auth: `Authorization: Bearer <token>`
on everything except `GET /api/health` and `POST /api/pair`. Errors: `{ "error": { "code", "message" } }`. Lists: `?limit=&cursor=` → `{ items, nextCursor }`.

## Routes

| Method | Path | Server code |
|---|---|---|
| GET | `/api/health` (public) — app, version, hostname, startedAt, tailscale | `core/routes.ts` |
| POST | `/api/pair` (public) `{ code, deviceName }` → `{ token, device }` | `core/pairing*` |
| GET | `/api/core/me` — the calling device | `core/module.ts` |
| GET | `/api/core/info` — addresses, port, version, uptime (for reconnecting) | `core/module.ts` |
| GET | `/ws?token=` — live events: `{type:'hello'}`, `{type:'event',topic,data,at}`, ping/pong | `core/ws*` |
| GET / POST | `/api/claude/sessions` — list (history + live) / start `{ cwd, prompt, promptId?, attachmentIds? }` | `modules/claude/` |
| GET | `/api/claude/sessions/:id` | `modules/claude/` |
| GET / POST | `/api/claude/sessions/:id/messages` — history+live / send `{ text, attachmentIds? }` (resumes old sessions) | `modules/claude/` |
| POST | `/api/claude/sessions/:id/stop` | `modules/claude/` |
| GET | `/api/claude/permissions` — pending approvals | `modules/claude/` |
| POST | `/api/claude/permissions/:id` `{ decision: 'allow'\|'deny', message?, always? }` | `modules/claude/` |
| GET / POST | `/api/claude/prompts` · GET / PUT / DELETE `/api/claude/prompts/:id` | `modules/claude/` |
| POST | `/api/claude/attachments` (multipart image) → `{ id }` | `modules/claude/attachments/` |
| GET | `/api/files/roots` · `/api/files/list?path&sort&order&showHidden&cursor&limit` · `/api/files/stat?path` | `modules/files/` |
| GET | `/api/files/download?path` (Range) | `modules/files/` |
| POST | `/api/files/upload?dir&conflict=rename\|overwrite\|fail` (multipart) | `modules/files/` |
| GET | `/api/media/items?type&folder&cursor&limit` · `/api/media/items/:id` | `modules/media/` |
| GET | `/api/media/items/:id/thumb?size=256\|512` · `/original` · `/play` · `/hls/:version/index.m3u8` | `modules/media/` |
| GET | `/api/media/folders` · `/api/media/status` · POST `/api/media/refresh` | `modules/media/` |
| GET | `/api/pc/status` · `/api/pc/screen?maxWidth&quality` (JPEG) | `modules/pc/` |
| GET | `/api/pc/actions` · POST `/api/pc/actions/:id/run` | `modules/pc/actions/` |
| GET / PUT | `/api/pc/clipboard` | `modules/pc/clipboard/` |
| GET | `/api/settings/devices` · DELETE `/api/settings/devices/:id` · POST `/api/settings/pairing-code` | `modules/settings/devices/` |
| GET / PUT | `/api/settings/notifications` · POST `/api/settings/notifications/test` | `modules/settings/notifications/` |
| GET / PUT | `/api/settings/bark` (device key masked on GET) | `modules/settings/notifications/` |

## Live event topics (over `/ws`)

| Topic | When |
|---|---|
| `claude.session.started` · `claude.session.status` · `claude.session.finished` | session lifecycle (`status`: running / waiting_approval / idle / done / error / stopped) |
| `claude.message` | new message in a live session |
| `claude.permission.requested` · `claude.permission.resolved` | approve/deny flow |
| `claude.prompts.changed` | saved prompts edited |
| `pc.status` · `pc.action.started` · `pc.action.finished` · `pc.clipboard.changed` | PC section |
| `files.uploaded` | an upload finished |
| `media.index.progress` · `media.index.updated` | gallery indexing |
| `settings.devices.changed` · `settings.notifications.changed` · `settings.bark.changed` · `settings.pairing_code.created` | settings |
| `core.device.paired` · `core.device.revoked` · `core.network.changed` · `core.pc_online` | core |

## Notification tap URLs (from Bark)
`pcremote://claude/session/<id>` · `pcremote://pc` · `pcremote://files?path=…` — the app must open the matching screen.

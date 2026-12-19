# Phone ↔ terminal sync — plan (autopilot, 2026-12-18)

> **UPDATE 2026-12-19 — owner's real requirement (build LATER, not now: "not today but later we will add this too"):**
> Full **live remote control of terminal Claude sessions** from the phone:
> 1. **Live into the terminal** — a message typed on the phone appears in the open terminal session and is answered there;
>    the terminal's replies show on the phone live.
> 2. **Approve / deny permission prompts** of terminal sessions from the phone.
> 3. **Answer Claude's questions** — pick among options (AskUserQuestion-style choices) from the phone.
> 4. **Run slash commands** from the phone (e.g. `/permissions`, …).
> Likely design: a PC Remote **terminal launcher** that runs `claude` inside a pseudo-terminal (ConPTY / node-pty) owned by
> the server — the owner sees the same session in the terminal window AND on the phone, and the phone can send keystrokes
> (text, option picks, approvals, slash commands). Alternatives to evaluate first: Claude Code hooks (permission + notification
> hooks routed to the phone), the local session message pipe (`messagingSocketPath` in `~/.claude/sessions/<pid>.json` —
> messages arrive as "another Claude session", not as the owner, so not enough for approvals), and official Remote Control.
> Start with a spike to pick the approach, then the BUILD RULE process. The section below is the older, smaller plan.

The owner asked: "as I sent a prompt it doesn't show up in my terminal chat but the response came in the app — I want both synced".
The owner went to sleep and said "work on autopilot, don't ask"; this is my recommended option ("both"):
**(1)** Claude Code's built-in Remote Control for *live* two-way sync (`claude --remote-control`, or `/remote-control` inside a session → shows in the official Claude iPhone app) and
**(2)** this feature in PC Remote, so the app knows which chats are open in a terminal, never silently writes into them, and can continue a chat on the PC.

Why live sync inside PC Remote isn't possible: the app's sessions run in a separate Claude process (Agent SDK). An open terminal
session is another process; neither sees the other's new messages live. Both write the same history file.

## How the PC knows a chat is open in a terminal
Claude Code keeps one file per running session: `%USERPROFILE%\.claude\sessions\<pid>.json`, e.g.
`{"pid":10496,"sessionId":"3bdf…","cwd":"C:\\Users\\…\\app","kind":"interactive","entrypoint":"cli","status":"busy","name":"…","updatedAt":…}`.
- `entrypoint: "cli"` = a terminal session. `entrypoint: "sdk-cli"` (or other `sdk-*`) = started by PC Remote's server → ignore.
- Only count it when the pid is alive (`process.kill(pid, 0)`); files of dead processes stay behind.
- `status` is `busy` / `idle`; `sessionId` changes when the user runs /resume or /clear in that terminal.

## Sections → parts (1 wave, 2 sections in parallel, 6 parts)

### Server · Claude module (`server/src/modules/claude/**`)
1. **Terminal detection** — watch/poll the registry (≈3 s), map sessionId → `{ pid, status, name }` for live `cli` entries.
   Add `openOnPc: { pid, status } | null` to every item of `GET /api/claude/sessions` and to `GET /api/claude/sessions/:id`.
   Emit `claude.session.terminal` `{ sessionId, openOnPc }` when it changes.
2. **Safe send** — `POST /api/claude/sessions/:id/messages` into a session that is open in a terminal (same sessionId) →
   `409 open_in_terminal` unless the body has `fork: true`; then resume with the SDK `forkSession: true` → a new session
   (response includes the new `sessionId`, so the app moves to it). Sessions not open in a terminal: unchanged.
3. **Continue on PC** — `POST /api/claude/sessions/:id/open-on-pc` `{ remoteControl?: boolean }` → opens a visible terminal on the PC
   in the session's folder running `claude --resume <id>` (Windows Terminal `wt.exe` if present, else a new `cmd` window;
   `--remote-control` added when asked and supported). `409 already_open` if a terminal has it, `409 running_here` if the
   server is running it right now, `404`/`409 cwd_unknown` as for resume. No shell injection: id must be a UUID, cwd must exist.

### App · Claude section (`mobile/src/features/claude/**`, its routes)
4. **"On PC" indicator** — sessions list rows and chat header show that a chat is open in a terminal on the PC (live via the event).
5. **Send as a copy** — in a chat that is open on the PC, the composer shows a short notice; Send asks
   "Open in a terminal on LAPTOP — send as a copy?" → `fork: true` → opens the new chat.
6. **Continue on PC** — chat menu action → `open-on-pc` → toast "Opened on LAPTOP"; explains why when not possible.
   Plus a one-line tip about Remote Control for live sync.

Contract above is fixed before the agents start. Mocks mirror it. Process: BUILD RULE (build → review → fix → review → fix,
wave check incl. lint, 3-lens full review, my own verification).

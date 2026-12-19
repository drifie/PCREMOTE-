/**
 * Claude section mocks — the sample content of the approved design (v2-01 Sessions + Chat, v2-02 New Session +
 * Saved Prompts). Times are relative to "now" so the list reads "now · 2m · 1h · Yesterday · Mon" like the design.
 * createClaudeMocks() gives fresh, independent stores (tests); claudeMocks is the app's mock-mode instance, which
 * also plays a short canned reply over the mock event bus after you send a message (so the chat feels alive).
 */
import { getMockEvents } from '@/core/connection/mock-events';
import { ApiError } from '@/shared/api';
import type { MockHandlers } from '@/shared/mock';
import { demoAttachments } from './attachments/demo';
import { MAX_ATTACHMENTS, photoText, type AttachmentInfo } from './attachments/model';
import type {
  PendingPermission,
  PermissionResolution,
  Prompt,
  PromptInput,
  SendResult,
  SessionMessage,
  SessionStatus,
  SessionSummary,
  StartedSession,
  StartSessionBody,
} from './types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function startOfToday(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

interface SampleSession {
  id: string;
  project: string;
  title: string;
  lastMessage: string;
  status: SessionStatus;
  /** Timestamp from "now" (ms since epoch). */
  at: (now: number) => number;
}

const SAMPLE_SESSIONS: SampleSession[] = [
  {
    id: 's1',
    project: 'portfolio-site',
    title: 'Add validation to the contact form',
    lastMessage: 'Updating the contact form validation',
    status: 'running',
    at: (n) => n - 20_000,
  },
  {
    id: 's2',
    project: 'invoice-tool',
    title: 'Add tax rounding and run the tests',
    lastMessage: 'I updated the rounding in invoice.ts and the build passes. One command needs your OK.',
    status: 'waiting_approval',
    at: (n) => n - 2 * MIN - 10_000,
  },
  { id: 's3', project: 'pc-remote', title: 'Run the full backend test suite', lastMessage: 'All 1,202 tests pass', status: 'done', at: (n) => n - 65 * MIN },
  { id: 's4', project: 'notes-app', title: 'Add a dark mode toggle', lastMessage: 'Added a dark mode toggle', status: 'idle', at: (n) => startOfToday(n) - 6 * HOUR },
  { id: 's5', project: 'scripts', title: 'Write a nightly backup script', lastMessage: 'Backup script finished', status: 'idle', at: (n) => startOfToday(n) - 4 * DAY + 10 * HOUR },
  { id: 's6', project: 'weather-widget', title: 'Cache the forecast for an hour', lastMessage: 'Forecast is cached for 60 minutes now', status: 'done', at: (n) => startOfToday(n) - 9 * DAY + 15 * HOUR },
  { id: 's7', project: 'blog', title: 'Fix the broken RSS feed', lastMessage: 'Stopped', status: 'stopped', at: (n) => startOfToday(n) - 14 * DAY + 11 * HOUR },
  { id: 's8', project: 'dotfiles', title: 'Sync my PowerShell profile', lastMessage: 'Profile synced to D:\\Projects\\dotfiles', status: 'idle', at: (n) => startOfToday(n) - 21 * DAY + 9 * HOUR },
  { id: 's9', project: 'resume-site', title: 'Deploy the resume site', lastMessage: 'Deploy failed: missing build folder', status: 'error', at: (n) => startOfToday(n) - 33 * DAY + 18 * HOUR },
];

/** The sample sessions as the server would return them, newest first. */
export function sampleSessions(now: number = Date.now()): SessionSummary[] {
  return SAMPLE_SESSIONS.map((s) => ({
    id: s.id,
    cwd: `D:\\Projects\\${s.project}`,
    project: s.project,
    title: s.title,
    lastMessage: s.lastMessage,
    updatedAt: new Date(s.at(now)).toISOString(),
    status: s.status,
  })).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

/** invoice-tool wants to run `npm test` (design: "Needs you – wants to run npm test"). */
export function samplePermissions(now: number = Date.now()): PendingPermission[] {
  return [
    {
      id: '6f1d1c52-9a4e-4a8e-9a63-1f0d3b7c2e11',
      sessionId: 's2',
      cwd: 'D:\\Projects\\invoice-tool',
      project: 'invoice-tool',
      toolName: 'Bash',
      summary: 'Claude wants to run npm test',
      toolInput: 'npm test',
      input: { command: 'npm test' },
      canAlways: true,
      createdAt: new Date(now - 2 * MIN).toISOString(),
    },
  ];
}

type SampleMessage = Omit<SessionMessage, 'id' | 'at'>;

const user = (text: string): SampleMessage => ({ role: 'user', text });
const claude = (text: string): SampleMessage => ({ role: 'assistant', text });
const note = (text: string): SampleMessage => ({ role: 'system', text });
/** A tool call as the server normalizes it: text = the call's description, else "Tool: input". */
function tool(toolName: string, toolInput: string, description?: string): SampleMessage {
  return { role: 'tool', toolName, toolInput, text: description ?? `${toolName}: ${toolInput}` };
}

const P = 'D:\\Projects';

/** Hand-written transcripts (oldest first). Sessions without one get "title → last message". */
const SAMPLE_TRANSCRIPTS: Record<string, SampleMessage[]> = {
  // Design v2-01, middle phone.
  s2: [
    user('Add tax rounding and run the tests'),
    claude('I updated the rounding in invoice.ts and the build passes. One command needs your OK.'),
    tool('Edit', `${P}\\invoice-tool\\src\\invoice.ts`),
    tool('Bash', 'npm run build', 'Ran the build · passed'),
  ],
  s1: [
    user('Add validation to the contact form'),
    tool('Read', `${P}\\portfolio-site\\src\\components\\ContactForm.tsx`),
    claude('The form posts without checking anything. I’ll add **required-field** and email checks and show the errors under each field.'),
    tool('Write', `${P}\\portfolio-site\\src\\lib\\validate.ts`),
    tool('Edit', `${P}\\portfolio-site\\src\\components\\ContactForm.tsx`),
    claude('Updating the contact form validation'),
  ],
  s3: [
    user('Run the full backend test suite'),
    tool('Bash', 'npm test', 'Run the backend tests'),
    claude('All 1,202 tests pass.\n\n```\nTest Files  96 passed (96)\n     Tests  1202 passed (1202)\n  Duration  38.4s\n```\n\nNothing to fix — the suite is green. Want me to run `npm run typecheck` too?'),
    user('No, that’s all'),
    note('Session ended'),
  ],
  s7: [user('Fix the broken RSS feed'), tool('Read', `${P}\\blog\\feed.xml`), note('Interrupted by user')],
  // A screenshot sent from the phone: the PC's transcript keeps "[Image]" for a photo-only message.
  s4: [
    user('Add a dark mode toggle'),
    claude('Added a toggle to the settings page. It follows the system setting until you flip it.'),
    user('[Image]'),
    user('The toggle overlaps the header on my phone — see the screenshot'),
    tool('Edit', `${P}\\notes-app\\src\\Settings.css`),
    claude('Added a dark mode toggle'),
  ],
};

/** A session's messages as GET …/messages returns them: oldest → newest, ids stable, times before updatedAt. */
export function sampleMessages(session: Pick<SessionSummary, 'id' | 'title' | 'lastMessage' | 'updatedAt'>): SessionMessage[] {
  const script = SAMPLE_TRANSCRIPTS[session.id] ?? [user(session.title), claude(session.lastMessage)];
  const end = Date.parse(session.updatedAt);
  return script.map((m, i) => ({ ...m, id: `${session.id}-m${i + 1}`, at: new Date(end - (script.length - 1 - i) * 40_000).toISOString() }));
}

/** What Claude "does" in the mock-mode demo after you answer its question (claudeMocks only). */
const AFTER_ALLOW = 'All 48 tests pass — the tax rounding change is done.';
const AFTER_DENY = 'OK, I won’t run it. The rounding change is in place; run `npm test` yourself when you’re ready.';

/** Canned reply of the mock-mode demo (claudeMocks only). */
const DEMO_REPLY = 'On it. I’ll make the change and run the tests, then tell you what I found.';

const SAMPLE_PROMPTS: (Pick<Prompt, 'title' | 'text'> & { cwd?: string })[] = [
  { title: 'Run tests and fix failures', text: 'Run the full suite and fix anything that fails' },
  { title: 'Review my last commit', text: 'Point out bugs and risky changes' },
  { title: 'Explain this error', text: 'Explain the attached error and the fix' },
  { title: 'Write a README', text: 'Short README for this folder' },
  { title: 'Make it faster', text: 'Find the slow parts and speed them up' },
  { title: 'Tidy up the code', text: 'Remove dead code and unused imports, keep behaviour the same' },
  { title: 'Nightly backup check', text: 'Check last night’s backup log and tell me if anything failed', cwd: 'D:\\Projects\\scripts' },
];

let seq = 0;
function mockUuid(): string {
  seq += 1;
  const hex = (Date.now() + seq).toString(16).padStart(12, '0').slice(-12);
  return `00000000-0000-4000-8000-${hex}`;
}

export function samplePrompts(now: number = Date.now()): Prompt[] {
  return SAMPLE_PROMPTS.map((p, i) => {
    const at = new Date(now - (i + 1) * DAY).toISOString();
    return { id: `00000000-0000-4000-8000-00000000000${i + 1}`, ...p, createdAt: at, updatedAt: at };
  });
}

function sortKey(p: Prompt): string {
  return p.lastUsedAt && p.lastUsedAt > p.updatedAt ? p.lastUsedAt : p.updatedAt;
}

const CWD_ERROR = 'Folder must be an absolute path like C:\\Users\\you\\project';

/**
 * Same folder rule as the server's normalizeCwd: an absolute drive path, `/` → `\`, repeated separators collapsed,
 * `.` / `..` resolved, no trailing `\` (except "C:\"), upper-case drive letter, no <>:"|?* or control characters.
 */
export function normalizeMockCwd(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_cwd', 'Folder must be text');
  const raw = value.trim();
  if (!raw) return null;
  if (raw.length > 1024 || /[\u0000-\u001f\u007f]/.test(raw) || !/^[A-Za-z]:[\\/]/.test(raw)) throw new ApiError(400, 'invalid_cwd', CWD_ERROR);
  const parts: string[] = [];
  for (const part of raw.slice(3).split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  const cwd = `${raw[0].toUpperCase()}:\\${parts.join('\\')}`;
  if (/[<>:"|?*]/.test(cwd.slice(2))) throw new ApiError(400, 'invalid_cwd', CWD_ERROR);
  return cwd;
}

function validate(body: unknown, partial: boolean): Partial<PromptInput> {
  const b = (body ?? {}) as Partial<PromptInput>;
  const out: Partial<PromptInput> = {};
  if (b.title !== undefined || !partial) {
    const title = typeof b.title === 'string' ? b.title.replace(/\s+/g, ' ').trim() : '';
    if (!title || title.length > 120) throw new ApiError(400, 'invalid_title', 'Title must be 1–120 characters');
    out.title = title;
  }
  if (b.text !== undefined || !partial) {
    if (typeof b.text !== 'string' || !b.text.trim()) throw new ApiError(400, 'invalid_text', 'Text must not be empty');
    out.text = b.text;
  }
  if (b.cwd !== undefined) out.cwd = normalizeMockCwd(b.cwd);
  return out;
}

/** Opaque base64url cursors like the server's (the app must never parse them). */
function encodeCursor(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeCursor(cursor: string): unknown {
  try {
    const b64 = cursor.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
  } catch {
    throw new ApiError(400, 'invalid_cursor', 'Invalid cursor');
  }
}

function pageLimit(query: Record<string, string>, defLimit: number): number {
  return Math.max(1, Number(query.limit) || defLimit);
}

/** Prompts: offset pages, cursor = base64url({ o }). */
function offsetPage<T>(all: T[], query: Record<string, string>, defLimit: number) {
  const limit = pageLimit(query, defLimit);
  let offset = 0;
  if (query.cursor) {
    const v = decodeCursor(query.cursor) as { o?: unknown } | null;
    if (!v || typeof v.o !== 'number' || !Number.isInteger(v.o) || v.o < 0) throw new ApiError(400, 'invalid_cursor', 'Invalid cursor');
    offset = v.o;
  }
  const items = all.slice(offset, offset + limit);
  return { items, nextCursor: offset + items.length < all.length ? encodeCursor({ o: offset + items.length }) : null };
}

/** Sessions: newest first (ties by id), keyset cursor = base64url([updatedAt, id]) of the last row. */
function compareSessions(a: Pick<SessionSummary, 'updatedAt' | 'id'>, b: Pick<SessionSummary, 'updatedAt' | 'id'>): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sessionPage(all: SessionSummary[], query: Record<string, string>) {
  const limit = pageLimit(query, 30);
  let rest = [...all].sort(compareSessions);
  if (query.cursor) {
    const v = decodeCursor(query.cursor);
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string') throw new ApiError(400, 'invalid_cursor', 'Invalid cursor');
    const after = { updatedAt: v[0], id: v[1] };
    rest = rest.filter((s) => compareSessions(s, after) > 0);
  }
  const items = rest.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: rest.length > items.length && last ? encodeCursor([last.updatedAt, last.id]) : null };
}

export interface ClaudeMockOptions {
  sessions?: SessionSummary[];
  permissions?: PendingPermission[];
  prompts?: Prompt[];
  /** Messages per session id (oldest first); default: sampleMessages(). */
  messages?: Record<string, SessionMessage[]>;
  /**
   * Mock-mode demo: publish what the PC's session manager would — claude.session.started on a start,
   * claude.message, claude.session.status, claude.session.finished at the end of every turn, claude.prompts.changed.
   */
  emit?: (topic: string, data: unknown) => void;
}

/** Message pages like the server's: newest `limit` first, `before` = an id → the ones just older; cursor = oldest id. */
function messagePage(all: SessionMessage[], query: Record<string, string>) {
  const limit = pageLimit(query, 100);
  let end = all.length;
  if (query.before) {
    end = all.findIndex((m) => m.id === query.before);
    if (end < 0) throw new ApiError(400, 'invalid_cursor', 'Unknown message id in "before"');
  }
  const start = Math.max(0, end - limit);
  const items = all.slice(start, end);
  return { items, nextCursor: start > 0 && items.length > 0 ? items[0].id : null };
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Fresh mock handlers with their own in-memory stores (sessions, messages, prompts). */
export function createClaudeMocks(opts: ClaudeMockOptions = {}): MockHandlers {
  let prompts: Prompt[] | null = opts.prompts ? [...opts.prompts] : null;
  const store = () => (prompts ??= samplePrompts());
  /** Sessions started through the mock (newest first), on top of the given / sample list. */
  const started: SessionSummary[] = [];
  /** Live status / preview changes made through the mock (send, stop). */
  const patched = new Map<string, Partial<SessionSummary>>();
  const transcripts = new Map<string, SessionMessage[]>(Object.entries(opts.messages ?? {}));
  let msgSeq = 0;
  /** Open questions; answering one removes it (like the server's broker). */
  let perms: PendingPermission[] | null = opts.permissions ? [...opts.permissions] : null;
  const permStore = () => (perms ??= samplePermissions());
  /** Attachment ids uploaded through the mock (POST /api/claude/attachments). */
  const uploaded = new Set<string>(demoAttachments().flatMap((a) => (a.id ? [a.id] : [])));
  const checkAttachments = (ids: unknown): string[] => {
    if (ids === undefined) return [];
    if (!Array.isArray(ids)) throw new ApiError(400, 'invalid_request', 'attachmentIds must be an array');
    if (ids.length > MAX_ATTACHMENTS) throw new ApiError(400, 'too_many_attachments', `At most ${MAX_ATTACHMENTS} images per message`);
    for (const id of ids) if (typeof id !== 'string' || !uploaded.has(id)) throw new ApiError(400, 'attachment_not_found', 'An attachment was not found or has expired');
    return ids as string[];
  };

  const allSessions = (): SessionSummary[] => {
    const base = opts.sessions ?? sampleSessions();
    const ids = new Set(started.map((s) => s.id));
    return [...started, ...base.filter((s) => !ids.has(s.id))].map((s) => ({ ...s, ...patched.get(s.id) }));
  };
  const findSession = (id: string): SessionSummary => {
    if (!SESSION_ID.test(id)) throw new ApiError(400, 'validation_failed', 'params/id must match pattern');
    const s = allSessions().find((x) => x.id === id);
    if (!s) throw new ApiError(404, 'not_found', 'Session not found');
    return s;
  };
  const messagesOf = (s: SessionSummary): SessionMessage[] => {
    let list = transcripts.get(s.id);
    if (!list) {
      list = sampleMessages(s);
      transcripts.set(s.id, list);
    }
    return list;
  };
  const patch = (id: string, p: Partial<SessionSummary>) => patched.set(id, { ...patched.get(id), ...p });

  /** End of a turn, like the server's session manager: status `done`, then claude.session.finished. */
  const finishTurn = (id: string, result: string, startedAt: number) => {
    const emit = opts.emit;
    if (!emit) return;
    emit('claude.session.status', { id, status: 'done' });
    msgSeq += 1;
    emit('claude.session.finished', { id, turnId: `turn-${id}-${msgSeq}`, result, durationMs: Date.now() - startedAt, isError: false });
  };

  /** The demo: Claude "answers" a moment later and the turn finishes (Done). */
  const playReply = (id: string) => {
    const startedAt = Date.now();
    const emit = opts.emit;
    if (!emit) return;
    setTimeout(() => {
      const s = allSessions().find((x) => x.id === id);
      if (!s) return;
      msgSeq += 1;
      const at = new Date().toISOString();
      const message: SessionMessage = { id: `${id}-r${msgSeq}`, role: 'assistant', text: DEMO_REPLY, at };
      messagesOf(s).push(message);
      patch(id, { status: 'done', lastMessage: DEMO_REPLY, updatedAt: at });
      emit('claude.message', { sessionId: id, message });
      finishTurn(id, DEMO_REPLY, startedAt);
    }, 1600);
  };

  /** The demo after an answer: Claude runs the command (or not), reports, and the turn finishes. */
  const playAfterAnswer = (p: PendingPermission, decision: 'allow' | 'deny') => {
    const emit = opts.emit;
    if (!emit) return;
    const startedAt = Date.now();
    setTimeout(() => {
      const s = allSessions().find((x) => x.id === p.sessionId);
      if (!s) return;
      const at = new Date().toISOString();
      const out: SessionMessage[] = [];
      if (decision === 'allow') {
        msgSeq += 1;
        out.push({ id: `${s.id}-r${msgSeq}`, role: 'tool', toolName: p.toolName, toolInput: p.toolInput, text: 'Ran the tests · 48 passed', at });
      }
      msgSeq += 1;
      const reply = decision === 'allow' ? AFTER_ALLOW : AFTER_DENY;
      out.push({ id: `${s.id}-r${msgSeq}`, role: 'assistant', text: reply, at });
      for (const m of out) {
        messagesOf(s).push(m);
        emit('claude.message', { sessionId: s.id, message: m });
      }
      patch(s.id, { status: 'done', lastMessage: reply, updatedAt: at });
      finishTurn(s.id, reply, startedAt);
    }, 1400);
  };

  return {
    'GET /api/claude/sessions/:id': ({ params }) => findSession(params.id),
    'GET /api/claude/sessions/:id/messages': ({ params, query }) => messagePage(messagesOf(findSession(params.id)), query),
    'POST /api/claude/sessions': ({ body }) => {
      const b = (body ?? {}) as Partial<StartSessionBody>;
      if (typeof b.cwd !== 'string' || !b.cwd.trim()) throw new ApiError(400, 'invalid_cwd', 'Folder is required');
      const cwd = normalizeMockCwd(b.cwd)!;
      if (/\\missing(\\|$)/i.test(cwd)) throw new ApiError(400, 'cwd_not_found', 'Folder does not exist');
      if (typeof b.prompt !== 'string' || !b.prompt.trim()) throw new ApiError(400, 'invalid_prompt', 'Prompt must not be empty');
      if (b.promptId && !store().some((p) => p.id === b.promptId)) throw new ApiError(404, 'prompt_not_found', 'Saved prompt not found');
      checkAttachments(b.attachmentIds);
      msgSeq += 1;
      const now = new Date().toISOString();
      const id = `00000000-0000-4000-9000-${String(Date.now() + msgSeq).slice(-12).padStart(12, '0')}`;
      const project = cwd.split('\\').filter(Boolean).pop() ?? cwd;
      // Kept as sent (the server's normalizeText does not trim); the title is a whitespace-collapsed preview.
      const prompt = b.prompt;
      const title = prompt.replace(/\s+/g, ' ').trim().slice(0, 120);
      const session: SessionSummary = { id, cwd, project, title, lastMessage: title, updatedAt: now, status: 'running' };
      started.unshift(session);
      transcripts.set(id, [{ id: `${id}-m1`, role: 'user', text: prompt, at: now }]);
      if (b.promptId) prompts = store().map((p) => (p.id === b.promptId ? { ...p, lastUsedAt: now } : p));
      const out: StartedSession = { ...session, startedAt: now, ...(b.promptId ? { promptId: b.promptId } : {}) };
      // As the server: started (the StartedSession payload), then its status; `used` for a saved prompt.
      opts.emit?.('claude.session.started', out);
      opts.emit?.('claude.session.status', { id, status: 'running' });
      if (b.promptId) opts.emit?.('claude.prompts.changed', { action: 'used', id: b.promptId });
      playReply(id);
      return out;
    },
    'POST /api/claude/sessions/:id/messages': ({ params, body }) => {
      const s = findSession(params.id);
      const b = (body ?? {}) as { text?: unknown; attachmentIds?: string[] };
      const images = checkAttachments(b.attachmentIds).length;
      const hasImages = images > 0;
      if ((typeof b.text !== 'string' || !b.text.trim()) && !hasImages) throw new ApiError(400, 'invalid_text', 'Text must not be empty');
      if (!s.cwd) throw new ApiError(409, 'cwd_unknown', 'The folder this session ran in is unknown, so it cannot be resumed');
      msgSeq += 1;
      const at = new Date().toISOString();
      // As the server: the text as sent; a photo-only message reads "[Image]" / "[N images]" in the transcript.
      const text = typeof b.text === 'string' && b.text.trim() ? b.text : photoText(images);
      const message: SessionMessage = { id: `${s.id}-u${msgSeq}`, role: 'user', text, at };
      messagesOf(s).push(message);
      const resumed = s.status !== 'running' && s.status !== 'waiting_approval';
      const preview = text.replace(/\s+/g, ' ').trim();
      patch(s.id, { status: 'running', ...(preview ? { lastMessage: preview } : {}), updatedAt: at });
      opts.emit?.('claude.message', { sessionId: s.id, message });
      opts.emit?.('claude.session.status', { id: s.id, status: 'running' });
      playReply(s.id);
      const out: SendResult = { sessionId: s.id, messageId: message.id, resumed, status: 'running' };
      return out;
    },
    'POST /api/claude/sessions/:id/stop': ({ params }) => {
      const s = findSession(params.id);
      if (s.status !== 'running' && s.status !== 'waiting_approval') throw new ApiError(409, 'not_running', 'This session is not running');
      patch(s.id, { status: 'stopped' });
      opts.emit?.('claude.session.status', { id: s.id, status: 'stopped' });
      msgSeq += 1;
      // The interrupted turn's end, as the server reports it (no error toast: `stopped`).
      opts.emit?.('claude.session.finished', { id: s.id, turnId: `turn-${s.id}-${msgSeq}`, result: 'Stopped', durationMs: 0, isError: false, stopped: true });
      return { id: s.id, status: 'stopped' as SessionStatus };
    },
    'GET /api/claude/sessions': ({ query }) => {
      let all = allSessions();
      const q = query.q?.trim().toLowerCase();
      if (q) all = all.filter((s) => [s.title, s.lastMessage, s.project, s.cwd ?? '', s.id].some((f) => f.toLowerCase().includes(q)));
      return sessionPage(all, query);
    },
    'GET /api/claude/permissions': ({ query }) => {
      const all = permStore();
      return { items: query.sessionId ? all.filter((p) => p.sessionId === query.sessionId) : all, nextCursor: null };
    },
    'POST /api/claude/permissions/:id': ({ params, body }) => {
      const b = (body ?? {}) as { decision?: unknown; message?: unknown; always?: unknown };
      if (b.decision !== 'allow' && b.decision !== 'deny') throw new ApiError(400, 'invalid_request', 'body/decision must be allow or deny');
      if (b.always !== undefined && typeof b.always !== 'boolean') throw new ApiError(400, 'invalid_request', 'body/always must be boolean');
      if (b.message !== undefined && (typeof b.message !== 'string' || b.message.length > 2000)) throw new ApiError(400, 'invalid_request', 'body/message is invalid');
      const p = permStore().find((x) => x.id === params.id);
      if (!p) throw new ApiError(404, 'permission_not_found', 'This approval request is no longer waiting (answered, stopped or expired)');
      perms = permStore().filter((x) => x.id !== p.id);
      const r: PermissionResolution = {
        id: p.id,
        sessionId: p.sessionId,
        toolName: p.toolName,
        decision: b.decision,
        always: b.decision === 'allow' && b.always === true && p.canAlways,
        by: 'phone',
        resolvedAt: new Date().toISOString(),
      };
      const waiting = permStore().some((x) => x.sessionId === p.sessionId);
      if (!waiting && allSessions().some((x) => x.id === p.sessionId)) patch(p.sessionId, { status: 'running' });
      opts.emit?.('claude.permission.resolved', r);
      if (!waiting) opts.emit?.('claude.session.status', { id: p.sessionId, status: 'running' });
      if (!waiting) playAfterAnswer(p, b.decision);
      return r;
    },
    'POST /api/claude/attachments': ({ body }) => {
      const files = ((body ?? {}) as { files?: { uri: string; name: string; type: string }[] }).files ?? [];
      if (files.length === 0) throw new ApiError(400, 'no_file', 'No image in the request');
      if (files.length > 1) throw new ApiError(413, 'payload_too_large', 'Send one image per request');
      if (!/^image\//i.test(files[0].type ?? '')) throw new ApiError(415, 'unsupported_media_type', 'Only JPEG, PNG, HEIC, AVIF, WebP and GIF images are supported');
      const id = mockUuid();
      uploaded.add(id);
      const info: AttachmentInfo = { id, bytes: 1_843_200, width: 1179, height: 2556, device: 'gpu', expiresAt: new Date(Date.now() + 60 * MIN).toISOString() };
      return info;
    },
    'GET /api/claude/prompts': ({ query }) => {
      const q = query.q?.trim().toLowerCase();
      let all = [...store()].sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
      if (q) all = all.filter((p) => p.title.toLowerCase().includes(q) || p.text.toLowerCase().includes(q));
      return offsetPage(all, query, 100);
    },
    'GET /api/claude/prompts/:id': ({ params }) => {
      const p = store().find((x) => x.id === params.id);
      if (!p) throw new ApiError(404, 'not_found', 'Prompt not found');
      return p;
    },
    'POST /api/claude/prompts': ({ body }) => {
      const v = validate(body, false);
      const now = new Date().toISOString();
      const p: Prompt = { id: mockUuid(), title: v.title!, text: v.text!, createdAt: now, updatedAt: now };
      if (v.cwd) p.cwd = v.cwd;
      prompts = [...store(), p];
      opts.emit?.('claude.prompts.changed', { action: 'created', id: p.id });
      return p;
    },
    'PUT /api/claude/prompts/:id': ({ params, body }) => {
      const current = store().find((x) => x.id === params.id);
      if (!current) throw new ApiError(404, 'not_found', 'Prompt not found');
      const v = validate(body, true);
      const next: Prompt = { ...current, updatedAt: new Date().toISOString() };
      if (v.title !== undefined) next.title = v.title;
      if (v.text !== undefined) next.text = v.text;
      if (v.cwd !== undefined) {
        if (v.cwd) next.cwd = v.cwd;
        else delete next.cwd;
      }
      prompts = store().map((x) => (x.id === next.id ? next : x));
      opts.emit?.('claude.prompts.changed', { action: 'updated', id: next.id });
      return next;
    },
    'DELETE /api/claude/prompts/:id': ({ params }) => {
      if (!store().some((x) => x.id === params.id)) throw new ApiError(404, 'not_found', 'Prompt not found');
      prompts = store().filter((x) => x.id !== params.id);
      opts.emit?.('claude.prompts.changed', { action: 'deleted', id: params.id });
      return undefined;
    },
  };
}

/** claude section — mock handlers for its /api/claude/* endpoints (mock mode), with the live demo reply. */
export const claudeMocks: MockHandlers = createClaudeMocks({ emit: (topic, data) => getMockEvents().emit(topic, data) });

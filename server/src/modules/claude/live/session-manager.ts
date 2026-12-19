import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { EventBus } from '../../../shared/bus.ts';
import { ApiError } from '../errors.ts';
import { projectName, SESSION_ID_RE } from '../sessions/session-index.ts';
import type { LiveSessionState, SessionMessage, SessionOverlay, SessionStatus } from '../sessions/types.ts';
import { preview } from '../text.ts';
import { AsyncQueue } from './async-queue.ts';
import { lastMessagePreview, liveMessages, promptMessages, resultErrorText, resultText } from './live-messages.ts';
import { DenyAllBroker, safeDecide } from './permission-broker.ts';
import {
  TOPICS,
  type ImageBlock,
  type PermissionBroker,
  type PermissionRequest,
  type PermissionResult,
  type QueryFn,
  type QueryHandle,
  type QueryOptions,
  type SDKMessage,
  type SDKUserMessage,
  type SessionFinishedEvent,
  type SessionStartedEvent,
  type UserInput,
} from './types.ts';

/**
 * Runs live Claude sessions with the Agent SDK in streaming-input mode: each session reads its
 * user messages from an AsyncQueue, so later replies can be pushed into the same session.
 * Publishes started / status / message / finished events and overlays its state onto the
 * history list (SessionOverlay), including the messages of the live run (Wave C · Live chat view).
 * Saved sessions that are not live are resumed with the SDK `resume` option; stop() of one
 * session interrupts its turn.
 */

export const DEFAULT_MAX_LIVE = 5;
export const DEFAULT_START_TIMEOUT_MS = 60_000;
export const DEFAULT_STOP_TIMEOUT_MS = 5_000;
/** Closed sessions remembered for the overlay (status of recently finished sessions). */
export const DEFAULT_MAX_TRACKED = 50;
/** Messages of a live run kept in memory until the transcript on disk has them. */
export const MAX_LIVE_MESSAGES = 500;
/** Messages kept for a closed session (its transcript on disk has them all). */
export const CLOSED_KEEP_MESSAGES = 50;
/**
 * Base64 image data sent into one session (since its last compaction). Claude Code resends every
 * earlier image of the conversation in each API request (32 MB limit), so past this budget a
 * message with images is refused (400 attachments_too_large) instead of breaking every later turn.
 * Counts what was sent from the phone through this program; a compaction drops the old images.
 */
export const SESSION_IMAGE_BUDGET_BYTES = 20 * 1024 * 1024;
const TITLE_MAX = 120;
const STOPPED_RESULT = 'Stopped';

/** Base64 bytes of the images of a message. */
export function imageBytes(images: readonly ImageBlock[] | undefined): number {
  let n = 0;
  for (const i of images ?? []) n += i.source.data.length;
  return n;
}

/** 400 attachments_too_large when `images` do not fit next to the `held` image bytes of a session. */
function checkImageBudget(held: number, images: readonly ImageBlock[] | undefined): void {
  const add = imageBytes(images);
  if (add > 0 && held + add > SESSION_IMAGE_BUDGET_BYTES) {
    throw new ApiError(
      400,
      'attachments_too_large',
      'This session already holds too many images for Claude; start a new session to send more',
    );
  }
}

/** Result of pushing a user message into a session (send or resume). */
export interface SendResult {
  sessionId: string;
  /** Id of the user message (same id as in the message list / transcript). */
  messageId: string;
  /** True when the session was not live and had to be resumed. */
  resumed: boolean;
  status: SessionStatus;
}

/** Same options as the owner's normal Claude Code: their settings, CLAUDE.md and permissions. */
export const SETTING_SOURCES = ['user', 'project', 'local'] as const;

export interface SessionManagerOptions {
  query: QueryFn;
  bus: EventBus;
  broker?: PermissionBroker;
  log?: Pick<FastifyBaseLogger, 'warn' | 'debug' | 'error'>;
  maxLive?: number;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  maxTracked?: number;
  now?: () => Date;
  /** Id for each queued user message (default randomUUID; OpenCode mode uses msg_ ids). */
  newMessageId?: () => string;
}

interface LiveSession {
  /** SDK session id; '' until the init message arrives. */
  id: string;
  cwd: string;
  title: string;
  lastMessage?: string;
  status: SessionStatus;
  startedAt: string;
  updatedAt: string;
  /** When the current turn began (start or the last send) — for the duration of a crashed turn. */
  turnStartedAt: string;
  promptId?: string;
  queue: AsyncQueue<SDKUserMessage>;
  abort: AbortController;
  handle: QueryHandle | null;
  handleClosed: boolean;
  /** The query is still running (holds one of the live slots). */
  open: boolean;
  /** We asked it to close (eviction or shutdown). */
  closing: boolean;
  pendingPermissions: number;
  /** This start holds an eviction reservation: on success it closes the oldest idle session. */
  evictOnStart: boolean;
  /** A newer run took over this session id: its remaining output must not reach the phone. */
  superseded: boolean;
  /** Messages produced before the init message (the first prompt), published once the id is known. */
  early: SessionMessage[];
  /** Messages of this run (and of the runs it took over), newest last, bounded. */
  messages: SessionMessage[];
  /** Id of the saved session this run resumes. */
  resumeOf?: string;
  /** The title came from the saved session (resume): keep it. */
  titleFromHistory: boolean;
  /** Stop was pressed: the next result ends the interrupted turn (status stays as it is). */
  interrupting: boolean;
  /** Stop was pressed while this resume was still starting: interrupt as soon as it is up. */
  stopRequested: boolean;
  /** Base64 image bytes in the conversation since the last compaction (SESSION_IMAGE_BUDGET_BYTES). */
  imageBytes: number;
  /** Settles once the SDK reported the session id (or the start failed). */
  ready: Deferred<void> | null;
  pump: Promise<void> | null;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(v: T): void;
  reject(err: unknown): void;
  settled: boolean;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (err: unknown) => void;
  const d: Deferred<T> = {
    promise: new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    }),
    resolve: (v) => {
      if (d.settled) return;
      d.settled = true;
      resolve(v);
    },
    reject: (err) => {
      if (d.settled) return;
      d.settled = true;
      reject(err);
    },
    settled: false,
  };
  d.promise.catch(() => undefined); // a late rejection nobody awaits must not crash the process
  return d;
}

const BUSY: ReadonlySet<SessionStatus> = new Set<SessionStatus>(['running', 'waiting_approval']);

/** Id of the turn a result message ends: its uuid (unique per result), or a fresh id if it has none. */
function turnIdOf(msg: { uuid?: unknown }): string {
  return typeof msg.uuid === 'string' && msg.uuid.length > 0 && msg.uuid.length <= 128 ? msg.uuid : randomUUID();
}

/** SDK user content: plain text, or the images (first, as recommended) followed by the text. */
export function userContent(text: string, images: readonly ImageBlock[] = []): SDKUserMessage['message']['content'] {
  if (images.length === 0) return text;
  const blocks: Exclude<SDKUserMessage['message']['content'], string> = images.map((i) => ({
    type: 'image' as const,
    source: { ...i.source },
  }));
  if (text) blocks.push({ type: 'text', text });
  return blocks;
}

export function userMessage(text: string, uuid: string, images: readonly ImageBlock[] = []): SDKUserMessage {
  return {
    type: 'user',
    message: { role: 'user', content: userContent(text, images) },
    parent_tool_use_id: null,
    uuid: uuid as SDKUserMessage['uuid'],
  };
}

/** Resolves true when `p` settles in time without throwing, false otherwise. */
async function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p.then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((r) => {
        timer = setTimeout(() => r(false), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class SessionManager implements SessionOverlay {
  #query: QueryFn;
  #bus: EventBus;
  #broker: PermissionBroker;
  #log: SessionManagerOptions['log'];
  #maxLive: number;
  #startTimeoutMs: number;
  #stopTimeoutMs: number;
  #maxTracked: number;
  #now: () => Date;
  #newMessageId: () => string;

  #sessions = new Map<string, LiveSession>();
  /** Sessions started but without an id yet (they hold a slot). */
  #starting = new Set<LiveSession>();
  /** Superseded sessions whose query is still winding down (no longer in #sessions). */
  #draining = new Set<LiveSession>();
  /** Resumes still waiting for their init message, by the id of the session they resume. */
  #resuming = new Map<string, LiveSession>();
  /** Pending starts that will close one idle session once they succeed. */
  #reservedEvictions = 0;
  #stopped = false;

  constructor(opts: SessionManagerOptions) {
    this.#query = opts.query;
    this.#bus = opts.bus;
    this.#broker = opts.broker ?? new DenyAllBroker();
    this.#log = opts.log;
    this.#maxLive = Math.max(1, opts.maxLive ?? DEFAULT_MAX_LIVE);
    this.#startTimeoutMs = opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    this.#stopTimeoutMs = opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.#maxTracked = Math.max(this.#maxLive, opts.maxTracked ?? DEFAULT_MAX_TRACKED);
    this.#now = opts.now ?? (() => new Date());
    this.#newMessageId = opts.newMessageId ?? randomUUID;
  }

  /** Replaces the permission broker (Wave C installs the phone-approval broker). */
  setBroker(broker: PermissionBroker): void {
    this.#broker = broker;
  }

  get maxLive(): number {
    return this.#maxLive;
  }

  /** Sessions whose query is running (including ones still starting). */
  get liveCount(): number {
    let n = this.#starting.size;
    for (const s of this.#sessions.values()) if (s.open && !s.closing) n++;
    return n;
  }

  // ---- SessionOverlay ----

  get(id: string): LiveSessionState | undefined {
    const s = this.#sessions.get(id);
    return s ? this.#state(s) : undefined;
  }

  list(): LiveSessionState[] {
    return [...this.#sessions.values()].map((s) => this.#state(s));
  }

  /** Whether the session's query is running and can take more messages. */
  isLive(id: string): boolean {
    const s = this.#sessions.get(id);
    return !!s && s.open && !s.closing;
  }

  /** Messages of the live run(s) of a session, oldest first (the history list merges them). */
  messages(id: string): readonly SessionMessage[] {
    return this.#sessions.get(id)?.messages ?? [];
  }

  // ---- start / send / stop ----

  /**
   * Starts a session in `cwd` (already validated) with `prompt`, and resolves once the SDK
   * reported the session id (init message). Throws ApiError: 409 too_many_sessions,
   * 409 session_already_live, 502 start_failed, 504 start_timeout, 503 shutting_down.
   * At the limit, the oldest idle session is closed only once the new one has started, so a
   * failed start never costs the owner a session.
   */
  async start(input: { cwd: string; prompt: string; promptId?: string; images?: ImageBlock[] }): Promise<SessionStartedEvent> {
    const { s } = await this.#launch({
      cwd: input.cwd,
      input: { text: input.prompt, ...(input.images ? { images: input.images } : {}) },
      ...(input.promptId ? { promptId: input.promptId } : {}),
    });
    return this.#startedEvent(s);
  }

  /**
   * Pushes a user message into a session: straight into its query when it is live, otherwise
   * the saved session is resumed (SDK `resume`) in `cwd` — its original, already validated
   * folder. A second message while a resume is still starting joins that resume instead of
   * starting another Claude process. Same errors as start().
   */
  async sendOrResume(input: { id: string; cwd: string; message: UserInput; title?: string }): Promise<SendResult> {
    const live = await this.sendMessage(input.id, input.message);
    if (live) return live;
    const { s, messageId } = await this.#launch({
      cwd: input.cwd,
      input: input.message,
      resume: input.id,
      ...(input.title ? { title: input.title } : {}),
    });
    return { sessionId: s.id, messageId, resumed: true, status: s.status };
  }

  /**
   * Pushes a user message (text and/or images) into a live session — or into a resume of it
   * that is still starting: then it resolves once that resume is up, and rejects with the
   * resume's error (502 / 504 / 409) when it fails, so the message is never silently dropped.
   * Returns null when the session is not live. 400 attachments_too_large past the image budget.
   */
  async sendMessage(id: string, input: UserInput): Promise<SendResult | null> {
    const live = this.#sendLive(id, input);
    if (live) return live;
    const pending = this.#resuming.get(id);
    if (!pending || !pending.open || pending.closing) return null;
    const messageId = this.#enqueue(pending, input);
    if (!messageId) return null;
    await (pending.ready as Deferred<void>).promise;
    return { sessionId: id, messageId, resumed: true, status: pending.status };
  }

  /** Pushes into a session whose query is running (has its id). Null when it is not live. */
  #sendLive(id: string, input: UserInput): SendResult | null {
    const s = this.#sessions.get(id);
    if (!s || !s.open || s.closing) return null;
    const messageId = this.#enqueue(s, input);
    return messageId ? { sessionId: s.id, messageId, resumed: false, status: s.status } : null;
  }

  /**
   * Pushes a follow-up text message into a live session (streaming input).
   * Returns false when the session is not live (sendOrResume resumes it instead).
   */
  send(id: string, text: string): boolean {
    return this.#sendLive(id, { text }) !== null;
  }

  /**
   * Stop button: interrupts the running turn (the session stays live for the next message) and
   * sets status `stopped`. Open permission questions are answered with a deny. A session whose
   * turn is already over (or that does not react to the interrupt in time) is closed instead,
   * which ends its Claude process. A resume still waiting for Claude to start is interrupted as
   * soon as it is up (its messages are kept, its turn does not run on). Returns null when the
   * session is not live.
   */
  async interrupt(id: string): Promise<SessionStatus | null> {
    const s = this.#sessions.get(id);
    if (!s || !s.open || s.closing || !s.handle) {
      const pending = this.#resuming.get(id);
      if (!pending || !pending.open || pending.closing) return null;
      pending.stopRequested = true;
      return 'stopped';
    }
    if (!BUSY.has(s.status)) {
      this.#setStatus(s, 'stopped');
      this.#close(s);
      return s.status;
    }
    s.interrupting = true;
    this.#setStatus(s, 'stopped');
    this.#cancelPermissions(s);
    const handle = s.handle;
    let call: Promise<unknown>;
    try {
      call = Promise.resolve(handle.interrupt());
    } catch (err) {
      call = Promise.reject(err);
    }
    if (!(await settlesWithin(call, this.#stopTimeoutMs)) && s.open && !s.closing) {
      this.#log?.warn({ id }, 'claude: interrupt failed or timed out, closing the session');
      this.#close(s);
    }
    return s.status;
  }

  /**
   * Starts a query (new session, or `resume` of a saved one) with a first user message and waits
   * for the init message. Returns the session and the id of that first message.
   */
  async #launch(opts: {
    cwd: string;
    input: UserInput;
    promptId?: string;
    resume?: string;
    title?: string;
  }): Promise<{ s: LiveSession; messageId: string }> {
    if (this.#stopped) throw new ApiError(503, 'shutting_down', 'The PC program is shutting down');
    // A resume continues the conversation: the images it already holds still count.
    const heldImages = opts.resume ? (this.#sessions.get(opts.resume)?.imageBytes ?? 0) : 0;
    checkImageBudget(heldImages, opts.input.images);
    const evict = this.#reserveRoom();

    const nowIso = this.#now().toISOString();
    const s: LiveSession = {
      id: '',
      cwd: opts.cwd,
      title: 'New session',
      status: 'running',
      startedAt: nowIso,
      updatedAt: nowIso,
      turnStartedAt: nowIso,
      queue: new AsyncQueue<SDKUserMessage>(),
      abort: new AbortController(),
      handle: null,
      handleClosed: false,
      open: true,
      closing: false,
      pendingPermissions: 0,
      evictOnStart: evict,
      superseded: false,
      early: [],
      messages: [],
      titleFromHistory: false,
      interrupting: false,
      stopRequested: false,
      imageBytes: heldImages,
      ready: deferred<void>(),
      pump: null,
    };
    if (opts.promptId) s.promptId = opts.promptId;
    if (opts.resume) s.resumeOf = opts.resume;
    const messageId = this.#enqueue(s, opts.input) as string; // a fresh queue always accepts
    const first = s.early[0];
    const derived = first ? preview(first.text, TITLE_MAX) : '';
    const historyTitle = opts.title ? preview(opts.title, TITLE_MAX) : '';
    s.title = historyTitle || derived || 'New session';
    s.titleFromHistory = !!historyTitle;
    this.#starting.add(s);
    if (opts.resume) this.#resuming.set(opts.resume, s);

    const ready = s.ready as Deferred<void>;
    let timer: NodeJS.Timeout | undefined;
    try {
      try {
        s.handle = await this.#query({ prompt: s.queue, options: this.#options(s) });
      } catch (err) {
        this.#log?.error({ err, cwd: s.cwd }, 'claude: could not start a session');
        throw new ApiError(502, 'start_failed', 'Claude could not be started');
      }
      if (this.#stopped) {
        this.#close(s);
        throw new ApiError(503, 'shutting_down', 'The PC program is shutting down');
      }
      s.pump = this.#pump(s, s.handle, ready);
      timer = setTimeout(
        () => ready.reject(new ApiError(504, 'start_timeout', 'Claude did not start in time')),
        this.#startTimeoutMs,
      );
      await ready.promise;
    } catch (err) {
      this.#releaseReservation(s);
      this.#starting.delete(s);
      s.open = false;
      this.#close(s);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (opts.resume && this.#resuming.get(opts.resume) === s) this.#resuming.delete(opts.resume);
    }
    return { s, messageId };
  }

  /**
   * Queues a user message and publishes it. Returns its id, or null when the input has ended.
   * Throws 400 attachments_too_large (nothing queued) when its images exceed the session budget.
   */
  #enqueue(s: LiveSession, input: UserInput): string | null {
    const uuid = this.#newMessageId();
    const images = input.images ?? [];
    checkImageBudget(s.imageBytes, images);
    if (!s.queue.push(userMessage(input.text, uuid, images))) return null;
    s.imageBytes += imageBytes(images);
    const at = this.#now().toISOString();
    s.turnStartedAt = at;
    for (const c of promptMessages(uuid, userContent(input.text, images), at)) this.#publishMessage(s, c.message);
    this.#setStatus(s, 'running');
    return uuid;
  }

  #cancelPermissions(s: LiveSession): void {
    if (!s.id || s.superseded) return;
    try {
      this.#broker.cancelSession?.(s.id);
    } catch (err) {
      this.#log?.warn({ err, id: s.id }, 'claude: cancelling permission questions failed');
    }
  }

  /** Closes every live session and waits (bounded) for their queries to end. */
  async stop(): Promise<void> {
    this.#stopped = true;
    const pumps: Promise<void>[] = [];
    for (const s of [...this.#starting, ...this.#sessions.values(), ...this.#draining]) {
      if (!s.open) continue;
      this.#close(s);
      if (s.pump) pumps.push(s.pump);
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(pumps),
      new Promise<void>((r) => {
        timer = setTimeout(r, this.#stopTimeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  // ---- internals ----

  #options(s: LiveSession): QueryOptions {
    return {
      cwd: s.cwd,
      ...(s.resumeOf ? { resume: s.resumeOf } : {}),
      abortController: s.abort,
      settingSources: [...SETTING_SOURCES],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      canUseTool: (toolName, input, o) =>
        this.#canUseTool(s, {
          sessionId: s.id,
          cwd: s.cwd,
          toolName,
          input,
          signal: o.signal,
          ...(o.suggestions ? { suggestions: o.suggestions } : {}),
          ...(o.toolUseID ? { toolUseID: o.toolUseID } : {}),
          ...(o.title ? { title: o.title } : {}),
          ...(o.decisionReason ? { decisionReason: o.decisionReason } : {}),
          ...(o.blockedPath ? { blockedPath: o.blockedPath } : {}),
        }),
    };
  }

  async #canUseTool(s: LiveSession, req: PermissionRequest): Promise<PermissionResult> {
    if (s.closing || !s.open) return { behavior: 'deny', message: 'Session stopped' };
    // Stop was pressed and no new message came since: the interrupted turn must not go on.
    if (s.interrupting && s.status === 'stopped') return { behavior: 'deny', message: 'Session stopped' };
    s.pendingPermissions++;
    if (s.pendingPermissions === 1) this.#setStatus(s, 'waiting_approval');
    try {
      return await safeDecide(this.#broker, req);
    } finally {
      s.pendingPermissions--;
      if (s.pendingPermissions === 0 && s.status === 'waiting_approval' && s.open && !s.closing) {
        this.#setStatus(s, 'running');
      }
    }
  }

  /** Open sessions whose turn is finished (done / error), oldest first. */
  #idleSessions(except?: LiveSession): LiveSession[] {
    return [...this.#sessions.values()]
      .filter((s) => s !== except && s.open && !s.closing && !BUSY.has(s.status))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
  }

  /**
   * Makes sure a new start fits in the limit. Below it: nothing to do (false). At the limit:
   * reserves one idle session for eviction (true) — it is closed only after the new session
   * started. 409 when no idle session is left that another pending start hasn't reserved.
   * A reservation only frees a slot while an idle session is still there to close: if its
   * victim ended or got busy meanwhile, it no longer counts (else a start would be admitted
   * that nothing makes room for).
   */
  #reserveRoom(): boolean {
    const idle = this.#idleSessions().length;
    if (this.liveCount - Math.min(this.#reservedEvictions, idle) < this.#maxLive) return false;
    if (idle <= this.#reservedEvictions) {
      throw new ApiError(409, 'too_many_sessions', `At most ${this.#maxLive} Claude sessions can run at once`);
    }
    this.#reservedEvictions++;
    return true;
  }

  #releaseReservation(s: LiveSession): void {
    if (!s.evictOnStart) return;
    s.evictOnStart = false;
    this.#reservedEvictions--;
  }

  /** The new session `s` started: close the oldest idle session it reserved room from. */
  #evictFor(s: LiveSession): void {
    if (!s.evictOnStart) return;
    this.#releaseReservation(s);
    // A session may have ended by itself meanwhile: then there is room and nobody is closed.
    // Other pending reservations only count while there are idle sessions for them to close.
    const idle = this.#idleSessions(s);
    if (this.liveCount - Math.min(this.#reservedEvictions, idle.length) <= this.#maxLive) return;
    const victim = idle[0];
    if (!victim) {
      // Every idle session got busy meanwhile (e.g. a reply was sent): never kill a running turn.
      this.#log?.warn({ id: s.id }, 'claude: no idle session left to close, one over the limit');
      return;
    }
    this.#log?.debug({ id: victim.id }, 'claude: closing an idle session to make room');
    this.#close(victim);
  }

  /** Ends the input, aborts and closes the query (kills the Claude process). Safe to call again. */
  #close(s: LiveSession): void {
    const first = !s.closing;
    s.closing = true;
    if (first) this.#cancelPermissions(s);
    s.queue.end();
    s.abort.abort();
    if (s.handle && !s.handleClosed) {
      s.handleClosed = true;
      try {
        s.handle.close();
      } catch (err) {
        this.#log?.debug({ err, id: s.id }, 'claude: close() threw');
      }
    }
  }

  async #pump(s: LiveSession, handle: QueryHandle, ready: Deferred<void>): Promise<void> {
    let failed: unknown = null;
    try {
      for await (const msg of handle) {
        if (s.superseded) continue;
        if (!s.id) {
          if (!this.#tryInit(s, msg, ready)) continue;
        } else {
          this.#handle(s, msg);
        }
      }
    } catch (err) {
      failed = err;
    }
    this.#finish(s, failed, ready);
  }

  /** Before the id is known: waits for system/init. Returns true once the session is registered. */
  #tryInit(s: LiveSession, msg: SDKMessage, ready: Deferred<void>): boolean {
    if (msg.type === 'result') {
      const why = resultErrorText(msg);
      ready.reject(new ApiError(502, 'start_failed', why ? `Claude could not start: ${preview(why, 300)}` : 'Claude could not be started'));
      return false;
    }
    if (msg.type !== 'system' || msg.subtype !== 'init') return false;
    if (ready.settled) return false; // timed out meanwhile
    const id = msg.session_id;
    if (typeof id !== 'string' || !SESSION_ID_RE.test(id)) {
      ready.reject(new ApiError(502, 'start_failed', 'Claude returned an invalid session id'));
      return false;
    }
    const prev = this.#sessions.get(id);
    if (prev && prev !== s && prev.open) {
      if (!prev.closing) {
        // Still running: replies go to it (send), a second process on the same id must not start.
        ready.reject(new ApiError(409, 'session_already_live', 'This session is already running'));
        return false;
      }
      // Being closed (e.g. stopped, then resumed): the new run takes over the id; the old run's
      // last output must not overwrite the new run's status on the phone.
      prev.superseded = true;
      this.#draining.add(prev);
    }
    if (prev && prev !== s) {
      // A resumed run continues the same conversation: keep what the phone already saw.
      s.messages = prev.messages.slice(-MAX_LIVE_MESSAGES);
      if (s.resumeOf === id && !s.titleFromHistory) s.title = prev.title;
    }
    s.id = id;
    this.#starting.delete(s);
    this.#sessions.delete(id);
    this.#sessions.set(id, s);
    this.#trim();
    const started = this.#startedEvent(s);
    this.#bus.publish(TOPICS.started, started);
    this.#bus.publish(TOPICS.status, { id, status: s.status });
    for (const m of s.early) this.#publishMessage(s, m);
    s.early = [];
    this.#evictFor(s);
    if (s.stopRequested) {
      // Stop was pressed while the resume was starting: stop its turn now (status `stopped`).
      s.stopRequested = false;
      this.interrupt(id).catch((err: unknown) => this.#log?.warn({ err, id }, 'claude: stopping a resumed session failed'));
    }
    ready.resolve();
    return true;
  }

  #handle(s: LiveSession, msg: SDKMessage): void {
    if (msg.type === 'system' && msg.subtype === 'init') {
      if (msg.session_id !== s.id) this.#log?.warn({ id: s.id, newId: msg.session_id }, 'claude: session id changed');
      return;
    }
    // A compaction replaces the conversation (and its images) with a summary.
    if (msg.type === 'system' && msg.subtype === 'compact_boundary') s.imageBytes = 0;
    const at = this.#now().toISOString();
    // The interrupted turn's error result is not an error the phone needs to see.
    if (!(msg.type === 'result' && s.interrupting)) {
      for (const m of liveMessages(msg, randomUUID(), at)) this.#publishMessage(s, m);
    }
    if (msg.type === 'assistant' && !msg.parent_tool_use_id && s.status !== 'waiting_approval' && !s.interrupting) {
      this.#setStatus(s, 'running');
    }
    if (msg.type === 'result' && s.interrupting) {
      // End of the turn the owner stopped: the status was set by interrupt() (or by a newer send).
      s.interrupting = false;
      const finished: SessionFinishedEvent = {
        id: s.id,
        turnId: turnIdOf(msg),
        result: STOPPED_RESULT,
        durationMs: typeof msg.duration_ms === 'number' ? msg.duration_ms : 0,
        isError: false,
        stopped: true,
      };
      if (typeof msg.total_cost_usd === 'number' && Number.isFinite(msg.total_cost_usd)) finished.costUsd = msg.total_cost_usd;
      this.#bus.publish(TOPICS.finished, finished);
      return;
    }
    if (msg.type === 'result') {
      const isError = !!resultErrorText(msg);
      if (!s.closing) this.#setStatus(s, isError ? 'error' : 'done');
      const finished: SessionFinishedEvent = {
        id: s.id,
        turnId: turnIdOf(msg),
        result: resultText(msg),
        durationMs: typeof msg.duration_ms === 'number' ? msg.duration_ms : 0,
        isError,
      };
      if (typeof msg.total_cost_usd === 'number' && Number.isFinite(msg.total_cost_usd)) finished.costUsd = msg.total_cost_usd;
      this.#bus.publish(TOPICS.finished, finished);
    }
  }

  /** The query ended (normally, by error, or because we closed it). */
  #finish(s: LiveSession, failed: unknown, ready: Deferred<void>): void {
    const wasOpen = s.open;
    const wasClosing = s.closing;
    s.open = false;
    this.#starting.delete(s);
    this.#draining.delete(s);
    // The transcript on disk has the conversation now; keep only a short tail for the merge.
    if (s.messages.length > CLOSED_KEEP_MESSAGES) s.messages = s.messages.slice(-CLOSED_KEEP_MESSAGES);
    // Every exit of the pump releases the Claude process — also when handling a message threw.
    this.#close(s);
    if (!s.id) {
      if (failed) this.#log?.error({ err: failed, cwd: s.cwd }, 'claude: session failed before it started');
      ready.reject(new ApiError(502, 'start_failed', 'Claude could not be started'));
      return;
    }
    if (!wasOpen || s.superseded) return;
    if (failed && !wasClosing) this.#log?.error({ err: failed, id: s.id }, 'claude: session ended with an error');
    if (!BUSY.has(s.status)) return; // turn already finished: keep done / error
    if (wasClosing) {
      this.#setStatus(s, 'stopped');
      return;
    }
    // Ended mid-turn without a result: tell the phone the turn is over.
    const text = 'Claude stopped unexpectedly';
    const at = this.#now().toISOString();
    this.#publishMessage(s, { id: randomUUID(), role: 'system', text, at });
    this.#setStatus(s, 'error');
    const durationMs = Math.max(0, Date.parse(at) - Date.parse(s.turnStartedAt)) || 0;
    const finished: SessionFinishedEvent = { id: s.id, turnId: randomUUID(), result: text, durationMs, isError: true };
    this.#bus.publish(TOPICS.finished, finished);
  }

  #publishMessage(s: LiveSession, message: SessionMessage): void {
    s.updatedAt = message.at > s.updatedAt ? message.at : s.updatedAt;
    const last = lastMessagePreview(message);
    if (last) s.lastMessage = last;
    if (!s.id) {
      s.early.push(message); // published once the init message names the session
      return;
    }
    s.messages.push(message);
    if (s.messages.length > MAX_LIVE_MESSAGES) s.messages.splice(0, s.messages.length - MAX_LIVE_MESSAGES);
    this.#bus.publish(TOPICS.message, { sessionId: s.id, message });
  }

  #setStatus(s: LiveSession, status: SessionStatus): void {
    if (s.status === status) return;
    s.status = status;
    s.updatedAt = this.#now().toISOString();
    if (s.id) this.#bus.publish(TOPICS.status, { id: s.id, status });
  }

  /** Forgets the oldest closed sessions beyond maxTracked. */
  #trim(): void {
    if (this.#sessions.size <= this.#maxTracked) return;
    const closed = [...this.#sessions.values()]
      .filter((s) => !s.open)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
    for (const s of closed) {
      if (this.#sessions.size <= this.#maxTracked) break;
      this.#sessions.delete(s.id);
    }
  }

  #state(s: LiveSession): LiveSessionState {
    const out: LiveSessionState = { id: s.id, cwd: s.cwd, status: s.status, updatedAt: s.updatedAt, title: s.title };
    if (s.lastMessage !== undefined) out.lastMessage = s.lastMessage;
    return out;
  }

  #startedEvent(s: LiveSession): SessionStartedEvent {
    const ev: SessionStartedEvent = {
      id: s.id,
      cwd: s.cwd,
      project: projectName(s.cwd) ?? s.cwd,
      title: s.title,
      lastMessage: s.lastMessage ?? '',
      updatedAt: s.updatedAt,
      status: s.status,
      startedAt: s.startedAt,
    };
    if (s.promptId) ev.promptId = s.promptId;
    return ev;
  }
}

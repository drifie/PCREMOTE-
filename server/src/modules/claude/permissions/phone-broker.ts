import { randomUUID } from 'node:crypto';
import type { EventBus } from '../../../shared/bus.ts';
import type { PermissionBroker, PermissionRequest, PermissionResult } from '../live/types.ts';
import { projectName } from '../sessions/session-index.ts';
import { MAX_TOOL_INPUT, summarizeToolInput } from '../sessions/normalize.ts';
import { preview, truncate } from '../text.ts';
import { trimInput } from './trim-input.ts';
import {
  PERMISSION_TOPICS,
  type PendingPermission,
  type PermissionAnswer,
  type PermissionResolution,
  type ResolvedBy,
} from './types.ts';

/**
 * PermissionBroker that asks the phone (Wave C · Approve / deny). Each canUseTool question becomes
 * a pending request (published as `claude.permission.requested`) and waits until the phone answers
 * via POST /permissions/:id, the SDK aborts it, the session is stopped, or the program shuts down —
 * those last three resolve it as a deny. Never allows anything the phone did not allow.
 */

/** Open questions at once; more are denied right away (a runaway session cannot pile them up). */
export const MAX_PENDING = 50;
export const DENY_MESSAGE_MAX = 2_000;
const SUMMARY_MAX = 300;
const DEFAULT_DENY_MESSAGE = 'The owner denied this from their phone';

export interface PhonePermissionBrokerOptions {
  bus: EventBus;
  now?: () => Date;
  maxPending?: number;
  log?: { warn(obj: object, msg: string): void };
}

interface Entry {
  pending: PendingPermission;
  request: PermissionRequest;
  /** Answers the SDK once; returns the published resolution (null when already settled). */
  settle(result: PermissionResult, resolution: Omit<PermissionResolution, 'resolvedAt'>): PermissionResolution | null;
}

export class PhonePermissionBroker implements PermissionBroker {
  #bus: EventBus;
  #now: () => Date;
  #maxPending: number;
  #log: PhonePermissionBrokerOptions['log'];
  #entries = new Map<string, Entry>();
  #stopped = false;

  constructor(opts: PhonePermissionBrokerOptions) {
    this.#bus = opts.bus;
    this.#now = opts.now ?? (() => new Date());
    this.#maxPending = Math.max(1, opts.maxPending ?? MAX_PENDING);
    this.#log = opts.log;
  }

  /** Pending questions, oldest first (optionally of one session). */
  list(sessionId?: string): PendingPermission[] {
    const out: PendingPermission[] = [];
    for (const e of this.#entries.values()) if (!sessionId || e.pending.sessionId === sessionId) out.push(e.pending);
    return out.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  get(id: string): PendingPermission | undefined {
    return this.#entries.get(id)?.pending;
  }

  get size(): number {
    return this.#entries.size;
  }

  decide(request: PermissionRequest): Promise<PermissionResult> {
    if (request.signal.aborted) return Promise.resolve({ behavior: 'deny', message: 'Session stopped' });
    if (this.#stopped) return Promise.resolve({ behavior: 'deny', message: 'The PC program is shutting down' });
    if (this.#entries.size >= this.#maxPending) {
      this.#log?.warn({ sessionId: request.sessionId, toolName: request.toolName }, 'claude: too many pending approvals, denying');
      return Promise.resolve({ behavior: 'deny', message: 'Too many approvals are waiting on the phone' });
    }

    const pending = this.#describe(request);
    return new Promise<PermissionResult>((resolve) => {
      let done = false;
      const onAbort = () =>
        settle(
          { behavior: 'deny', message: 'Session stopped' },
          this.#resolution(pending, 'deny', false, 'aborted'),
        );
      const settle: Entry['settle'] = (result, resolution) => {
        if (done) return null;
        done = true;
        request.signal.removeEventListener('abort', onAbort);
        this.#entries.delete(pending.id);
        const full: PermissionResolution = { ...resolution, resolvedAt: this.#now().toISOString() };
        this.#bus.publish(PERMISSION_TOPICS.resolved, full);
        resolve(result);
        return full;
      };
      this.#entries.set(pending.id, { pending, request, settle });
      request.signal.addEventListener('abort', onAbort, { once: true });
      this.#bus.publish(PERMISSION_TOPICS.requested, pending);
    });
  }

  /**
   * The phone's answer. Returns null when the question is unknown or already answered.
   * `always` applies Claude Code's own suggested permission rules (never rules from the phone);
   * without suggestions it is a plain allow and the resolution says `always: false`.
   */
  answer(id: string, answer: PermissionAnswer): PermissionResolution | null {
    const e = this.#entries.get(id);
    if (!e) return null;
    let result: PermissionResult;
    let always = false;
    if (answer.decision === 'allow') {
      const suggestions = e.request.suggestions ?? [];
      always = answer.always === true && suggestions.length > 0;
      result = {
        behavior: 'allow',
        decisionClassification: always ? 'user_permanent' : 'user_temporary',
        ...(always ? { updatedPermissions: suggestions } : {}),
        ...(e.request.toolUseID ? { toolUseID: e.request.toolUseID } : {}),
      };
    } else {
      const text = typeof answer.message === 'string' ? answer.message.trim() : '';
      result = {
        behavior: 'deny',
        message: text ? truncate(text, DENY_MESSAGE_MAX) : DEFAULT_DENY_MESSAGE,
        decisionClassification: 'user_reject',
        ...(e.request.toolUseID ? { toolUseID: e.request.toolUseID } : {}),
      };
    }
    return e.settle(result, this.#resolution(e.pending, answer.decision, always, 'phone'));
  }

  /** Denies every open question of a session (it was stopped or closed). */
  cancelSession(sessionId: string): void {
    this.#denyWhere((e) => e.pending.sessionId === sessionId, 'session_stopped', 'Session stopped');
  }

  /** Denies everything still open and refuses new questions (shutdown). */
  stop(): void {
    this.#stopped = true;
    this.#denyWhere(() => true, 'shutdown', 'The PC program is shutting down');
  }

  #denyWhere(match: (e: Entry) => boolean, by: ResolvedBy, message: string): void {
    for (const e of [...this.#entries.values()]) {
      if (match(e)) e.settle({ behavior: 'deny', message }, this.#resolution(e.pending, 'deny', false, by));
    }
  }

  #resolution(
    p: PendingPermission,
    decision: PermissionResolution['decision'],
    always: boolean,
    by: ResolvedBy,
  ): Omit<PermissionResolution, 'resolvedAt'> {
    return { id: p.id, sessionId: p.sessionId, toolName: p.toolName, decision, always, by };
  }

  #describe(r: PermissionRequest): PendingPermission {
    const toolName = truncate(String(r.toolName ?? ''), 200) || 'Tool';
    const toolInput = summarizeToolInput(toolName, r.input);
    const title = typeof r.title === 'string' ? preview(r.title, SUMMARY_MAX) : '';
    const p: PendingPermission = {
      id: randomUUID(),
      sessionId: r.sessionId,
      cwd: r.cwd,
      project: projectName(r.cwd) ?? r.cwd,
      toolName,
      summary: title || (toolInput ? preview(`${toolName}: ${toolInput}`, SUMMARY_MAX) : toolName),
      toolInput: preview(toolInput, MAX_TOOL_INPUT),
      input: trimInput(r.input),
      canAlways: Array.isArray(r.suggestions) && r.suggestions.length > 0,
      createdAt: this.#now().toISOString(),
    };
    if (typeof r.decisionReason === 'string' && r.decisionReason.trim()) p.reason = preview(r.decisionReason, SUMMARY_MAX);
    if (typeof r.blockedPath === 'string' && r.blockedPath) p.blockedPath = truncate(r.blockedPath, 1_000);
    return p;
  }
}

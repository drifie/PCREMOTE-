/** Shapes of the approve / deny flow (Wave C · Approve / deny). */

export const PERMISSION_TOPICS = {
  requested: 'claude.permission.requested',
  resolved: 'claude.permission.resolved',
} as const;

/** A tool-permission question waiting for the phone. Published as `claude.permission.requested`. */
export interface PendingPermission {
  id: string;
  sessionId: string;
  /** Working folder of the session and its short project name (for "<tool> in <project>"). */
  cwd: string;
  project: string;
  toolName: string;
  /** One line for the phone, e.g. "Claude wants to run npm test" or "Bash: npm test". */
  summary: string;
  /** One-line summary of the tool input (command, file path…). */
  toolInput: string;
  /** The tool input, trimmed to a bounded size (long strings cut, deep objects elided). */
  input: unknown;
  /** Why Claude Code asks (e.g. a path outside the allowed folders), when it says. */
  reason?: string;
  blockedPath?: string;
  /** Whether "always allow" is possible (Claude Code suggested permission rules). */
  canAlways: boolean;
  /** ISO-8601 UTC. */
  createdAt: string;
}

export type PermissionDecision = 'allow' | 'deny';

/** Body of POST /permissions/:id. */
export interface PermissionAnswer {
  decision: PermissionDecision;
  /** Shown to Claude on deny ("use the staging DB instead"). */
  message?: string;
  /** Allow and apply Claude Code's suggested permission rules, so it is not asked again. */
  always?: boolean;
}

/** Why a question was resolved. */
export type ResolvedBy = 'phone' | 'session_stopped' | 'aborted' | 'shutdown' | 'overflow';

/** Payload of `claude.permission.resolved` and the response of POST /permissions/:id. */
export interface PermissionResolution {
  id: string;
  sessionId: string;
  toolName: string;
  decision: PermissionDecision;
  /** True when Claude Code's suggested rules were applied (allow always). */
  always: boolean;
  by: ResolvedBy;
  /** ISO-8601 UTC. */
  resolvedAt: string;
}
